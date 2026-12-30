import "server-only";

import { createHash } from "node:crypto";

import {
  CommissionStatus,
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  PaymentStatus,
  Prisma,
} from "@prisma/client";

import { cancelPendingOrderCommission } from "@/lib/commission-recognition";
import {
  cancelMercadoPagoTransparentOrder,
  getMercadoPagoTransparentOrder,
  type MercadoPagoOrderResponse,
} from "@/lib/mercado-pago-transparent";
import { reconcileTransparentPayment } from "@/lib/payment-reconciliation";
import { db } from "@/lib/prisma";
import {
  enqueueWhatsappNotification,
  processWhatsappNotification,
} from "@/lib/whatsapp-notifications";

export class PixCancellationError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
    this.name = "PixCancellationError";
  }
}

type Input = {
  orderId: number;
  restaurantId: string;
  reason: string;
};

type PaymentWithOrder = Prisma.PaymentGetPayload<{
  include: { order: true };
}>;

const unpaidOrderStatuses: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.PAYMENT_FAILED,
];

const unpaidPaymentStatuses: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
  PaymentStatus.UNKNOWN,
  PaymentStatus.CANCELED,
  PaymentStatus.EXPIRED,
  PaymentStatus.REJECTED,
];

function requireEnabled() {
  if (process.env.MP_PIX_CANCEL_ENABLED !== "true") {
    throw new PixCancellationError("Cancelamento de Pix desativado.", 503);
  }

  if (process.env.NODE_ENV === "development") {
    try {
      const database = new URL(process.env.DATABASE_URL ?? "");
      const direct = new URL(process.env.DIRECT_URL ?? "");
      if (
        database.hostname !== "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech" ||
        direct.hostname !== "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech" ||
        database.pathname !== "/neondb" ||
        direct.pathname !== "/neondb" ||
        process.env.MP_ACCESS_TOKEN !== "disabled-for-sandbox"
      ) {
        throw new Error("Ambiente não isolado.");
      }
    } catch {
      throw new PixCancellationError(
        "Cancelamento permitido somente na homologação isolada.",
        503,
      );
    }
  }
}

async function serializable<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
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
  throw new PixCancellationError("Conflito financeiro. Atualize o pedido.");
}

function validatePayment(payment: PaymentWithOrder) {
  const { order } = payment;
  if (
    order.paymentIntegration !== PaymentIntegration.CHECKOUT_TRANSPARENT ||
    order.paymentMethod !== OrderPaymentMethod.PIX ||
    payment.method !== OrderPaymentMethod.PIX ||
    payment.currency !== "BRL" ||
    !Number.isSafeInteger(payment.amountInCents) ||
    payment.amountInCents <= 0 ||
    payment.amountInCents !== Math.round(order.total * 100) ||
    order.mercadoPagoPreferenceId ||
    order.mercadoPagoPaymentId
  ) {
    throw new PixCancellationError("Divergência financeira no pedido.");
  }

  if (payment.approvedAt || !unpaidPaymentStatuses.includes(payment.status)) {
    throw new PixCancellationError(
      "Este pagamento não pode ser cancelado como Pix pendente. Consulte o pedido.",
    );
  }
}

function amount(value: unknown) {
  if (typeof value !== "string" || !/^\d+(\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Valida a identidade, a referência, o meio e o principal da cobrança. */
function validateExternal(
  local: PaymentWithOrder,
  provider: MercadoPagoOrderResponse,
) {
  validatePayment(local);
  const list = provider.transactions?.payments;
  const item = Array.isArray(list) && list.length === 1 ? list[0] : null;

  if (
    !local.providerOrderId ||
    !local.providerPaymentId ||
    !local.submissionStartedAt ||
    provider.id !== local.providerOrderId ||
    provider.external_reference !== local.id ||
    provider.type !== "online" ||
    (provider.country_code !== undefined && provider.country_code !== "BRA") ||
    !item ||
    item.id !== local.providerPaymentId ||
    item.payment_method?.id !== "pix" ||
    item.payment_method?.type !== "bank_transfer" ||
    amount(provider.total_amount) !== local.amountInCents ||
    amount(item.amount) !== local.amountInCents
  ) {
    throw new PixCancellationError("Divergência com a cobrança do Mercado Pago.");
  }

  return item;
}

function noPaidAmount(
  provider: MercadoPagoOrderResponse,
  item: ReturnType<typeof validateExternal>,
) {
  return (
    ((provider.total_paid_amount === undefined || provider.total_paid_amount === null) || amount(provider.total_paid_amount) === 0) &&
    ((item.paid_amount === undefined || item.paid_amount === null) || amount(item.paid_amount) === 0)
  );
}

/** Estados terminais sem captura. Mesmas combinações da conciliação existente. */
function terminalStatus(
  provider: MercadoPagoOrderResponse,
  item: ReturnType<typeof validateExternal>,
): PaymentStatus | null {
  if (!noPaidAmount(provider, item)) return null;

  if (
    (provider.status === "canceled" || provider.status === "failed" || provider.status === "expired") &&
    (provider.status_detail === "expired" || provider.status === "expired") &&
    (item.status === "expired" ||
      (item.status === "canceled" && item.status_detail === "expired"))
  ) {
    return PaymentStatus.EXPIRED;
  }

  if (
    provider.status === "canceled" &&
    provider.status_detail === "canceled" &&
    item.status === "canceled"
  ) {
    return PaymentStatus.CANCELED;
  }

  if (
    provider.status === "failed" &&
    provider.status_detail === "failed" &&
    item.status === "failed"
  ) {
    return PaymentStatus.REJECTED;
  }

  return null;
}

/** Chave específica de cancelamento, estável e diferente da chave da cobrança. */
function cancellationKey(paymentId: string) {
  const hex = createHash("sha256")
    .update("ceara-pix-cancel-v1:")
    .update(paymentId)
    .digest("hex")
    .slice(0, 32);

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "4" + hex.slice(13, 16),
    "8" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}

async function cancelOrderInTransaction(
  tx: Prisma.TransactionClient,
  input: Input,
  now: Date,
) {
  const commission = await tx.commission.findFirst({
    where: { orderId: input.orderId, status: CommissionStatus.RECOGNIZED },
    select: { status: true },
  });

  if (commission?.status === CommissionStatus.RECOGNIZED) {
    throw new PixCancellationError(
      "A comissão já foi reconhecida. O pedido exige revisão financeira.",
    );
  }

  const updated = await tx.order.updateMany({
    where: {
      id: input.orderId,
      restaurantId: input.restaurantId,
      paymentMethod: OrderPaymentMethod.PIX,
      paymentIntegration: PaymentIntegration.CHECKOUT_TRANSPARENT,
      mercadoPagoPreferenceId: null,
      mercadoPagoPaymentId: null,
      status: { in: unpaidOrderStatuses },
    },
    data: {
      status: OrderStatus.CANCELED,
      canceledAt: now,
      cancelReason: input.reason,
    },
  });

  if (updated.count !== 1) {
    throw new PixCancellationError("O pedido foi alterado. Atualize o painel.");
  }

  await cancelPendingOrderCommission(tx, input.orderId, now);
  return enqueueWhatsappNotification(tx, input.orderId, OrderStatus.CANCELED);
}

async function notify(notificationId: string | null | undefined) {
  if (notificationId) {
    try {
      await processWhatsappNotification(notificationId);
    } catch {
      console.error("Notificação de cancelamento pendente.");
    }
  }
}

/**
 * Só cancela localmente se não houve envio ao provedor, ou após GET
 * autenticado confirmar que o Pix está em estado terminal sem pagamento.
 * Nunca transforma uma aprovação em cancelamento. Sem novo status/migração.
 */
export async function cancelUnpaidTransparentPix(input: Input) {
  requireEnabled();

  const initial = await serializable(async (tx) => {
    const order = await tx.order.findFirst({
      where: {
        id: input.orderId,
        restaurantId: input.restaurantId,
        paymentMethod: OrderPaymentMethod.PIX,
        paymentIntegration: PaymentIntegration.CHECKOUT_TRANSPARENT,
        mercadoPagoPreferenceId: null,
        mercadoPagoPaymentId: null,
      },
      select: { id: true, status: true },
    });

    if (!order) {
      throw new PixCancellationError("Pedido Pix não encontrado.", 404);
    }

    if (order.status === OrderStatus.CANCELED) {
      return { canceled: true as const, notificationId: null };
    }

    if (!unpaidOrderStatuses.includes(order.status)) {
      throw new PixCancellationError(
        "Este pedido não está pendente de pagamento. Se pago, utilize o estorno.",
      );
    }

    const payments = await tx.payment.findMany({
      where: { orderId: order.id },
      include: { order: true },
      take: 2,
    });

    if (payments.length > 1) {
      throw new PixCancellationError("Histórico de pagamentos exige revisão.");
    }

    const payment = payments[0];
    const now = new Date();

    if (!payment) {
      // A reserva concorrente também usa isolamento Serializable.
      const notificationId = await cancelOrderInTransaction(tx, input, now);
      return { canceled: true as const, notificationId };
    }

    validatePayment(payment);

    if (
      !payment.submissionStartedAt &&
      !payment.providerOrderId &&
      !payment.providerPaymentId
    ) {
      // Uma requisição que já reservou o direito de enviar não pode ser cancelada
      // localmente por engano. O update é condicional e disputa a mesma linha.
      const claimed = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: { in: unpaidPaymentStatuses },
          approvedAt: null,
          submissionStartedAt: null,
          providerOrderId: null,
          providerPaymentId: null,
        },
        data: {
          status: PaymentStatus.CANCELED,
          canceledAt: now,
          pixQrCode: null,
          pixQrCodeBase64: null,
          pixTicketUrl: null,
        },
      });

      if (claimed.count !== 1) {
        throw new PixCancellationError("Envio em andamento. Consulte novamente.");
      }

      const notificationId = await cancelOrderInTransaction(tx, input, now);
      return { canceled: true as const, notificationId };
    }

    if (!payment.providerOrderId || !payment.providerPaymentId ||
        !payment.submissionStartedAt) {
      throw new PixCancellationError(
        "Envio financeiro ainda não conciliado. Aguarde a consulta ao Mercado Pago.",
      );
    }

    return { canceled: false as const, payment };
  });

  if (initial.canceled) {
    await notify(initial.notificationId);
    return { canceled: true };
  }

  const { payment } = initial;
  const providerId = payment.providerOrderId;

  if (!providerId) {
    throw new PixCancellationError("Identificador externo ausente.");
  }

  // Nenhuma operação externa é feita dentro da transação.
  let provider: MercadoPagoOrderResponse;
  try {
    provider = await getMercadoPagoTransparentOrder(providerId);
  } catch {
    return { canceled: false };
  }

  let item = validateExternal(payment, provider);
  let terminal = terminalStatus(provider, item);

  if (!terminal) {
    const cancelable =
      noPaidAmount(provider, item) &&
      (
        (provider.status === "action_required" &&
          provider.status_detail === "waiting_transfer" &&
          item.status === "action_required" &&
          item.status_detail === "waiting_transfer") ||
        (provider.status === "created" &&
          provider.status_detail === "created" &&
          item.status === "created")
      );

    if (cancelable) {
      try {
        await cancelMercadoPagoTransparentOrder(
          providerId,
          cancellationKey(payment.id),
        );
      } catch {
        // A resposta do POST pode ter sido perdida. GET é a confirmação.
        console.warn("Cancelamento Pix ainda não confirmado.");
      }

      try {
        provider = await getMercadoPagoTransparentOrder(providerId);
      } catch {
        return { canceled: false };
      }

      item = validateExternal(payment, provider);
      terminal = terminalStatus(provider, item);
    }
  }

  if (!terminal) {
    if (
      provider.status === "processed" &&
      provider.status_detail === "accredited" &&
      item.status === "processed" &&
      item.status_detail === "accredited"
    ) {
      // O cliente pode ter pago enquanto o cancelamento era solicitado.
      // Reconcilia o pagamento legítimo; não cancela nem estorna automaticamente.
      try {
        await reconcileTransparentPayment(providerId, payment.id);
      } catch {
        console.warn("Aprovação Pix exige conciliação complementar.");
      }
      throw new PixCancellationError(
        "O Mercado Pago informou que o Pix foi pago. Atualize o pedido e utilize o estorno, se necessário.",
      );
    }

    return { canceled: false };
  }

  const confirmedStatus = terminal;
  const confirmedProvider = provider;
  const result = await serializable(async (tx) => {
    const current = await tx.payment.findUnique({
      where: { id: payment.id },
      include: { order: true },
    });

    if (!current ||
        current.orderId !== input.orderId ||
        current.order.restaurantId !== input.restaurantId) {
      throw new PixCancellationError("Vínculo do pagamento alterado.");
    }

    const currentItem = validateExternal(current, confirmedProvider);
    if (terminalStatus(confirmedProvider, currentItem) !== confirmedStatus) {
      throw new PixCancellationError("Cancelamento exige nova consulta.");
    }

    if (current.order.status === OrderStatus.CANCELED &&
        current.status === confirmedStatus) {
      return { notificationId: null };
    }

    if (!unpaidOrderStatuses.includes(current.order.status)) {
      throw new PixCancellationError("O pedido mudou de situação. Atualize o painel.");
    }

    const now = new Date();

    const updated = await tx.payment.updateMany({
      where: {
        id: current.id,
        status: { in: unpaidPaymentStatuses },
        approvedAt: null,
        providerOrderId: current.providerOrderId,
        providerPaymentId: current.providerPaymentId,
      },
      data: {
        status: confirmedStatus,
        providerStatus: currentItem.status,
        providerStatusDetail: currentItem.status_detail,
        providerResponseAt: now,
        ...(confirmedStatus === PaymentStatus.CANCELED
          ? { canceledAt: current.canceledAt ?? now }
          : {}),
        pixQrCode: null,
        pixQrCodeBase64: null,
        pixTicketUrl: null,
      },
    });

    if (updated.count !== 1) {
      throw new PixCancellationError("Conflito financeiro. Consulte novamente.");
    }

    // Também funciona se o webhook já marcou PAYMENT_FAILED e cancelou a comissão.
    const notificationId = await cancelOrderInTransaction(tx, input, now);
    return { notificationId };
  });

  await notify(result.notificationId);
  return { canceled: true };
}
