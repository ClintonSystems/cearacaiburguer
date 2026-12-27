import "server-only";

import { randomUUID } from "node:crypto";

import {
  CommissionAdjustmentType,
  CommissionStatus,
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  PaymentStatus,
  Prisma,
} from "@prisma/client";

import { cancelPendingOrderCommission } from "@/lib/commission-recognition";
import {
  getMercadoPagoTransparentOrder,
  type MercadoPagoOrderResponse,
  refundMercadoPagoTransparentOrder,
} from "@/lib/mercado-pago-transparent";
import { db } from "@/lib/prisma";
import {
  enqueueWhatsappNotification,
  processWhatsappNotification,
} from "@/lib/whatsapp-notifications";

export class OrderRefundError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
    this.name = "OrderRefundError";
  }
}

const refundableStatuses: OrderStatus[] = [
  OrderStatus.PAYMENT_CONFIRMED,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PREPARATION,
];

type PaymentWithOrder = Prisma.PaymentGetPayload<{
  include: { order: true };
}>;

async function serializable<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 10000,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2034", "P2002"].includes(error.code) &&
        attempt < 2
      ) {
        continue;
      }
      throw error;
    }
  }
  throw new OrderRefundError("Conflito financeiro. Consulte novamente.");
}

function validLocalPayment(payment: PaymentWithOrder) {
  const { order } = payment;
  return (
    order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT &&
    !order.mercadoPagoPreferenceId &&
    !order.mercadoPagoPaymentId &&
    (payment.method === OrderPaymentMethod.PIX ||
      payment.method === OrderPaymentMethod.CARD) &&
    order.paymentMethod === payment.method &&
    payment.currency === "BRL" &&
    Number.isSafeInteger(payment.amountInCents) &&
    payment.amountInCents > 0 &&
    Math.round(order.total * 100) === payment.amountInCents &&
    Boolean(payment.providerOrderId && payment.providerPaymentId && payment.approvedAt)
  );
}

function amount(value: unknown) {
  if (typeof value !== "string" || !/^\d+(\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Apenas informações obtidas por GET autenticado no provedor. */
function validatedProviderPayment(
  payment: PaymentWithOrder,
  provider: MercadoPagoOrderResponse,
) {
  const list = provider.transactions?.payments;
  const entry = Array.isArray(list) && list.length === 1 ? list[0] : null;

  if (
    !validLocalPayment(payment) ||
    provider.id !== payment.providerOrderId ||
    provider.external_reference !== payment.id ||
    provider.type !== "online" ||
    (provider.country_code !== undefined && provider.country_code !== "BRA") ||
    !entry ||
    entry.id !== payment.providerPaymentId ||
    amount(provider.total_amount) !== payment.amountInCents ||
    amount(entry.amount) !== payment.amountInCents
  ) {
    throw new OrderRefundError(
      "Divergência financeira. Informe o responsável pelo sistema.",
    );
  }

  if (
    payment.method === OrderPaymentMethod.PIX
      ? entry.payment_method?.id !== "pix" ||
        entry.payment_method?.type !== "bank_transfer"
      : !["credit_card", "debit_card"].includes(entry.payment_method?.type ?? "")
  ) {
    throw new OrderRefundError("Meio de pagamento divergente.");
  }

  return entry;
}

function fullyRefunded(provider: MercadoPagoOrderResponse) {
  const payments = provider.transactions?.payments;
  return (
    provider.status === "refunded" &&
    provider.status_detail === "refunded" &&
    Array.isArray(payments) &&
    payments.length === 1 &&
    payments[0].status === "refunded" &&
    payments[0].status_detail === "refunded"
  );
}

async function reverseCommission(
  tx: Prisma.TransactionClient,
  orderId: number,
  paymentId: string,
  now: Date,
) {
  const commission = await tx.commission.findUnique({
    where: { orderId },
    include: { adjustments: true },
  });

  if (!commission) return;

  if (commission.status === CommissionStatus.PENDING) {
    await cancelPendingOrderCommission(tx, orderId, now);
    return;
  }

  if (commission.status !== CommissionStatus.RECOGNIZED) return;

  const key = `refund-commission:${paymentId}`;
  if (commission.adjustments.some((item) => item.idempotencyKey === key)) {
    return;
  }

  // Preserva o histórico e o valor recebido em repasses anteriores.
  // Ajustes de reversão de repasse pertencem ao outro lado do razão.
  const remaining = commission.amountInCents + commission.adjustments
    .filter((item) => item.type !== CommissionAdjustmentType.SETTLEMENT_REVERSAL)
    .reduce((sum, item) => sum + item.amountInCents, 0);

  if (remaining <= 0) return;

  await tx.commissionAdjustment.create({
    data: {
      commissionId: commission.id,
      type: CommissionAdjustmentType.REFUND,
      amountInCents: -remaining,
      reason: "Estorno integral confirmado pelo Mercado Pago.",
      externalReference: paymentId,
      idempotencyKey: key,
    },
  });
}

/** Idempotente. Pode ser chamado pela ação administrativa ou pelo webhook. */
export async function finalizeRequestedRefund(
  provider: MercadoPagoOrderResponse,
) {
  const providerOrderId = provider.id;
  if (!fullyRefunded(provider) || !providerOrderId) return false;

  const result = await serializable(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { providerOrderId },
      include: { order: true },
    });

    if (!payment || !payment.refundIdempotencyKey || !payment.refundRequestedAt) {
      return null;
    }

    const entry = validatedProviderPayment(payment, provider);
    const { order } = payment;

    if (
      payment.status === PaymentStatus.REFUNDED &&
      order.status === OrderStatus.CANCELED
    ) {
      return { notificationId: null };
    }

    if (
      payment.status !== PaymentStatus.APPROVED ||
      order.status !== OrderStatus.REFUND_PENDING ||
      !order.cancelReason
    ) {
      throw new OrderRefundError("Estorno exige conciliação financeira.");
    }

    const now = new Date();
    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        status: OrderStatus.REFUND_PENDING,
      },
      data: {
        status: OrderStatus.CANCELED,
        canceledAt: now,
      },
    });

    if (updated.count !== 1) {
      throw new OrderRefundError("Conflito na confirmação do estorno.");
    }

    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: PaymentStatus.REFUNDED,
        refundedAt: now,
        providerStatus: entry.status,
        providerStatusDetail: entry.status_detail,
        providerResponseAt: now,
        pixQrCode: null,
        pixQrCodeBase64: null,
        pixTicketUrl: null,
      },
    });

    await reverseCommission(tx, order.id, payment.id, now);
    const notificationId = await enqueueWhatsappNotification(
      tx, order.id, OrderStatus.CANCELED,
    );

    return { notificationId };
  });

  if (result?.notificationId) {
    try {
      await processWhatsappNotification(result.notificationId);
    } catch {
      console.error("Notificação de cancelamento pendente.");
    }
  }
  return result !== null;
}

export async function requestOrderRefund(
  orderId: number,
  restaurantId: string,
  reason: string,
) {
  if (process.env.MP_REFUNDS_ENABLED !== "true") {
    throw new OrderRefundError("Estornos online estão desativados.", 503);
  }

  if (process.env.NODE_ENV === "development") {
    try {
      const database = new URL(process.env.DATABASE_URL ?? "");
      const direct = new URL(process.env.DIRECT_URL ?? "");
      if (
        database.hostname !== "ep-soft-leaf-acsnan7l-pooler.sa-east-1.aws.neon.tech" ||
        direct.hostname !== "ep-soft-leaf-acsnan7l.sa-east-1.aws.neon.tech" ||
        database.pathname !== "/neondb" ||
        direct.pathname !== "/neondb" ||
        process.env.MP_ACCESS_TOKEN !== "disabled-for-sandbox"
      ) {
        throw new Error("Ambiente não isolado.");
      }
    } catch {
      throw new OrderRefundError("Estorno permitido somente na homologação isolada.", 503);
    }
  }

  const reservation = await serializable(async (tx) => {
    const payments = await tx.payment.findMany({
      where: { orderId, order: { restaurantId } },
      include: { order: true },
      take: 2,
    });

    if (payments.length !== 1 || !validLocalPayment(payments[0])) {
      throw new OrderRefundError(
        "Não existe um único pagamento aprovado e conciliado para este pedido.",
      );
    }

    const payment = payments[0];
    const { order } = payment;

    if (
      payment.status === PaymentStatus.REFUNDED &&
      order.status === OrderStatus.CANCELED &&
      payment.refundIdempotencyKey
    ) {
      return { payment, alreadyRefunded: true, firstRequest: false };
    }

    if (payment.status !== PaymentStatus.APPROVED) {
      throw new OrderRefundError("O pagamento não está aprovado para estorno.");
    }

    if (order.status === OrderStatus.REFUND_PENDING) {
      if (!payment.refundIdempotencyKey || !payment.refundRequestedAt) {
        throw new OrderRefundError("Reserva de estorno inconsistente.");
      }
      return { payment, alreadyRefunded: false, firstRequest: false };
    }

    if (!refundableStatuses.includes(order.status) ||
        payment.refundIdempotencyKey || payment.refundRequestedAt) {
      throw new OrderRefundError("Este pedido não pode ser estornado nesta etapa.");
    }

    const claimed = await tx.order.updateMany({
      where: {
        id: orderId, restaurantId, status: order.status,
      },
      data: {
        status: OrderStatus.REFUND_PENDING,
        cancelReason: reason,
      },
    });
    if (claimed.count !== 1) {
      throw new OrderRefundError("O pedido foi alterado. Atualize a página.");
    }

    const reserved = await tx.payment.update({
      where: { id: payment.id },
      data: {
        refundIdempotencyKey: randomUUID(),
        refundRequestedAt: new Date(),
      },
      include: { order: true },
    });
    return { payment: reserved, alreadyRefunded: false, firstRequest: true };
  });

  if (reservation.alreadyRefunded) return { refunded: true };

  const { payment } = reservation;
  const providerId = payment.providerOrderId;
  const key = payment.refundIdempotencyKey;

  if (!providerId || !key || !payment.refundRequestedAt) {
    throw new OrderRefundError("Reserva de estorno inconsistente.");
  }

  // Nenhuma chamada de rede dentro da transação do banco.
  // Primeiro consultar, inclusive quando a tentativa anterior expirou.
  let provider: MercadoPagoOrderResponse;
  try {
    provider = await getMercadoPagoTransparentOrder(providerId);
  } catch {
    return { refunded: false, pending: true };
  }

  const entry = validatedProviderPayment(payment, provider);
  if (fullyRefunded(provider)) {
    return { refunded: await finalizeRequestedRefund(provider) };
  }

  if (
    provider.status !== "processed" ||
    provider.status_detail !== "accredited" ||
    entry.status !== "processed" ||
    entry.status_detail !== "accredited"
  ) {
    return { refunded: false, pending: true };
  }

  // Não reemitir imediatamente após outro operador ter iniciado a solicitação.
  // Depois de 24h, exigir verificação pelo responsável em vez de confiar em
  // uma janela de retenção de chave de idempotência não confirmada.
  const age = Date.now() - payment.refundRequestedAt.getTime();
  if (!reservation.firstRequest && (age < 30000 || age > 86400000)) {
    return { refunded: false, pending: true };
  }

  try {
    await refundMercadoPagoTransparentOrder(providerId, key);
  } catch {
    // Uma resposta perdida não comprova falha. Consultar antes de concluir.
    console.warn("Solicitação de estorno ainda não confirmada:", payment.id);
  }

  try {
    provider = await getMercadoPagoTransparentOrder(providerId);
  } catch {
    return { refunded: false, pending: true };
  }

  validatedProviderPayment(payment, provider);

  if (!fullyRefunded(provider)) {
    return { refunded: false, pending: true };
  }

  return { refunded: await finalizeRequestedRefund(provider) };
}
