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
import { calculatePartialCommissionReversal } from "@/lib/partial-refund-commission";
import { db } from "@/lib/prisma";
import {
  type ConfirmedProviderRefund,
  readConfirmedProviderRefunds,
} from "@/lib/provider-refunds";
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

const preservedRefundOrderStatuses: OrderStatus[] = [
  OrderStatus.FINISHED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.CANCELED,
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
  payment: PaymentWithOrder,
  now: Date,
) {
  const { orderId, id: paymentId, order } = payment;

  const commission = await tx.commission.findUnique({
    where: { orderId },
    include: { adjustments: true },
  });

  if (
    (order.commissionExpected === true && !commission) ||
    (order.commissionExpected === false && commission)
  ) {
    throw new OrderRefundError(
      "Comissão incompatível com a configuração original do pedido.",
    );
  }

  if (!commission) return;

  if (
    commission.currency !== "BRL" ||
    commission.paymentMethod !== payment.method ||
    commission.orderTotalInCents !== payment.amountInCents ||
    !Number.isSafeInteger(commission.amountInCents) ||
    commission.amountInCents < 0 ||
    commission.amountInCents > payment.amountInCents
  ) {
    throw new OrderRefundError(
      "Divergência financeira na comissão do pedido.",
    );
  }

  if (
    order.commissionExpected === true &&
    (
      commission.status !== CommissionStatus.RECOGNIZED ||
      !commission.recognizedAt ||
      commission.canceledAt
    )
  ) {
    throw new OrderRefundError(
      "Comissão obrigatória não reconhecida corretamente.",
    );
  }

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

/**
 * Concilia estornos integrais confirmados por consulta autenticada.
 * Aceita estornos solicitados localmente e externamente.
 * Nunca solicita um novo reembolso.
 */
export async function finalizeRequestedRefund(
  provider: MercadoPagoOrderResponse,
) {
  const providerOrderId = provider.id;

  if (
    !fullyRefunded(provider) ||
    !providerOrderId
  ) {
    return false;
  }

  const result = await serializable(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { providerOrderId },
      include: { order: true },
    });

    if (!payment) return null;

    const entry = validatedProviderPayment(
      payment,
      provider,
    );

    const { order } = payment;

    // Uma notificação repetida não realiza novo ajuste.

    if (payment.status === PaymentStatus.REFUNDED) {
      if (
        !payment.refundedAt ||
        !preservedRefundOrderStatuses.includes(order.status)
      ) {
        throw new OrderRefundError(
          "Histórico de estorno inconsistente.",
        );
      }

      return {
        notificationId: null,
        preservedStatus: null,
        needsRetry: false,
      };
    }

    if (
      (
        payment.status !== PaymentStatus.APPROVED &&
        payment.status !== PaymentStatus.PARTIALLY_REFUNDED
      ) ||
      !payment.submissionStartedAt
    ) {
      throw new OrderRefundError(
        "Estorno exige conciliação financeira.",
      );
    }

    const paymentCount = await tx.payment.count({
      where: { orderId: order.id },
    });

    if (paymentCount !== 1) {
      throw new OrderRefundError(
        "Histórico de pagamentos exige revisão financeira.",
      );
    }

    const hasKey = Boolean(payment.refundIdempotencyKey);
    const hasRequest = Boolean(payment.refundRequestedAt);
    const localRequest = hasKey && hasRequest;

    if (
      hasKey !== hasRequest ||
      localRequest !== (
        order.status === OrderStatus.REFUND_PENDING
      ) ||
      (localRequest && !order.cancelReason)
    ) {
      throw new OrderRefundError(
        "Reserva de estorno inconsistente.",
      );
    }

    const shouldCancel =
      order.status === OrderStatus.REFUND_PENDING ||
      refundableStatuses.includes(order.status);

    if (
      !shouldCancel &&
      !preservedRefundOrderStatuses.includes(order.status)
    ) {
      throw new OrderRefundError(
        "Estado operacional exige revisão financeira.",
      );
    }

    const now = new Date();

    const providerPaymentId = entry.id;

    if (!providerPaymentId) {
      throw new OrderRefundError(
        "Identificador externo ausente.",
      );
    }

    const refundCount = await tx.paymentRefund.count({
      where: { paymentId: payment.id },
    });

    const requiresRefundHistory =
      payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
      payment.refundReviewRequired ||
      refundCount > 0 ||
      entry.refunded_amount !== undefined ||
      provider.transactions?.refunds !== undefined;

    const confirmedRefunds = readConfirmedProviderRefunds(
      provider,
      providerPaymentId,
      payment.amountInCents,
      "full",
    );

    // Registra a pendência antes de solicitar nova notificação.
    // Nenhum ajuste financeiro é aplicado nesta situação.

    async function holdRefund(reason: string) {
      const updated = await tx.payment.updateMany({
        where: {
          id: payment!.id,
          status: payment!.status,
          providerOrderId,
          providerPaymentId,
        },
        data: {
          refundReviewRequired: true,
          refundReviewReason: reason,
          providerStatus: entry.status,
          providerStatusDetail: entry.status_detail,
          providerResponseAt: now,
        },
      });

      if (updated.count !== 1) {
        throw new OrderRefundError(
          "Conflito financeiro no estorno.",
        );
      }

      return {
        notificationId: null,
        preservedStatus: null,
        needsRetry: true,
      };
    }

    if (requiresRefundHistory && !confirmedRefunds) {
      return holdRefund(
        "Histórico do estorno integral incompleto ou divergente.",
      );
    }

    if (confirmedRefunds) {
      const records = await storeConfirmedRefunds(
        tx,
        payment.id,
        providerPaymentId,
        confirmedRefunds.items,
      );

      if (!records) {
        return holdRefund(
          "Identificadores dos reembolsos divergentes.",
        );
      }

      // Preserva classificações anteriores.
      // As demais são resolvidas pelo estorno integral.

      await tx.paymentRefund.updateMany({
        where: {
          paymentId: payment.id,
          classificationStatus: "PENDING_REVIEW",
        },
        data: {
          classificationStatus: "RESOLVED_BY_FULL_REFUND",
          classificationReason:
            "Reembolso resolvido pelo estorno integral confirmado.",
          classifiedAt: now,
        },
      });
    }


    // Somente cancela automaticamente etapas elegíveis.
    // Preserva entregas e pedidos já finalizados.

    if (shouldCancel) {
      const updated = await tx.order.updateMany({
        where: {
          id: order.id,
          status: order.status,
        },
        data: {
          status: OrderStatus.CANCELED,
          canceledAt: now,
          cancelReason: localRequest
            ? order.cancelReason
            : "Estorno integral externo confirmado pelo Mercado Pago.",
        },
      });

      if (updated.count !== 1) {
        throw new OrderRefundError(
          "Conflito na confirmação do estorno.",
        );
      }
    }

    const updatedPayment = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: payment.status,
        refundedAt: null,
        providerOrderId,
        providerPaymentId: payment.providerPaymentId,
      },
      data: {
        status: PaymentStatus.REFUNDED,
        refundReviewRequired: false,
        refundReviewReason: null,
        refundedAt: now,
        providerStatus: entry.status,
        providerStatusDetail: entry.status_detail,
        providerResponseAt: now,
        pixQrCode: null,
        pixQrCodeBase64: null,
        pixTicketUrl: null,
      },
    });

    if (updatedPayment.count !== 1) {
      throw new OrderRefundError(
        "Conflito na atualização financeira.",
      );
    }

    // Pedido, pagamento e comissão na mesma transação.

    await reverseCommission(tx, payment, now);

    const notificationId = shouldCancel
      ? await enqueueWhatsappNotification(
          tx,
          order.id,
          OrderStatus.CANCELED,
        )
      : null;

    return {
      notificationId,
      needsRetry: false,
      preservedStatus: shouldCancel
        ? null
        : order.status,
    };
  });

  if (result?.needsRetry) {
    throw new OrderRefundError(
      "Estorno confirmado com histórico pendente de conciliação.",
      503,
    );
  }

  if (result?.preservedStatus) {
    console.warn(
      "Estorno confirmado com histórico operacional preservado:",
      providerOrderId,
      result.preservedStatus,
    );
  }

  if (result?.notificationId) {
    try {
      await processWhatsappNotification(
        result.notificationId,
      );
    } catch {
      console.error(
        "Notificação de cancelamento pendente.",
      );
    }
  }

  return result !== null;
}


// Registra somente reembolsos confirmados pelo provedor.
// Nunca altera o valor de um reembolso anteriormente registrado.

async function storeConfirmedRefunds(
  tx: Prisma.TransactionClient,
  paymentId: string,
  providerPaymentId: string,
  items: ConfirmedProviderRefund[],
) {
  const incoming = new Map(
    items.map(item => [item.id, item]),
  );

  const records = await tx.paymentRefund.findMany({
    where: {
      OR: [
        { paymentId },
        {
          providerRefundId: {
            in: items.map(item => item.id),
          },
        },
      ],
    },
  });

  for (const record of records) {
    const item = incoming.get(record.providerRefundId);

    if (
      record.paymentId !== paymentId ||
      record.providerPaymentId !== providerPaymentId ||
      !item ||
      item.amountInCents !== record.amountInCents
    ) {
      return null;
    }
  }

  const existingIds = new Set(
    records.map(record => record.providerRefundId),
  );

  for (const item of items) {
    if (existingIds.has(item.id)) continue;

    const created = await tx.paymentRefund.create({
      data: {
        paymentId,
        providerPaymentId,
        providerRefundId: item.id,
        amountInCents: item.amountInCents,
        classificationReason:
          "Reembolso confirmado. Aguardando classificação.",
      },
    });

    records.push(created);
  }

  return records.sort((a, b) =>
    a.providerRefundId.localeCompare(b.providerRefundId)
  );
}

/**
 * Conciliação de reembolsos parciais obtidos via GET autenticado.
 * Não solicita devoluções e não altera o estado operacional do pedido.
 */
export async function reconcileConfirmedPartialRefund(
  provider: MercadoPagoOrderResponse,
  observedAt: Date,
) {
  const providerOrderId = provider.id;
  const entries = provider.transactions?.payments;

  const partialEvidence =
    provider.status_detail === "partially_refunded" ||
    (
      Array.isArray(entries) &&
      entries.some(entry =>
        entry?.status_detail === "partially_refunded"
      )
    );

  if (!partialEvidence || !providerOrderId) {
    return null;
  }

  return serializable(async tx => {
    const payment = await tx.payment.findUnique({
      where: { providerOrderId },
      include: { order: true },
    });

    if (!payment) {
      return { recognized: false, ignored: true };
    }

    const entry = validatedProviderPayment(
      payment,
      provider,
    );

    const { order } = payment;
    const providerPaymentId = entry.id;

    if (
      !providerPaymentId ||
      !payment.submissionStartedAt ||
      !(
        payment.status === PaymentStatus.APPROVED ||
        payment.status === PaymentStatus.PARTIALLY_REFUNDED ||
        payment.status === PaymentStatus.REFUNDED
      )
    ) {
      throw new OrderRefundError(
        "Reembolso parcial exige conciliação financeira.",
      );
    }

    if (
      payment.providerResponseAt &&
      payment.providerResponseAt.getTime() > observedAt.getTime()
    ) {
      return { recognized: false, ignored: true };
    }

    const partialConfirmed =
      provider.status === "processed" &&
      provider.status_detail === "partially_refunded" &&
      entry.status === "processed" &&
      entry.status_detail === "partially_refunded";

    async function saveResult(
      reason: string | null,
      retry: boolean,
    ) {
      const updated = await tx.payment.updateMany({
        where: {
          id: payment!.id,
          status: payment!.status,
          providerOrderId,
          providerPaymentId,
        },
        data: {
          status:
            payment!.status === PaymentStatus.REFUNDED
              ? PaymentStatus.REFUNDED
              : partialConfirmed
                ? PaymentStatus.PARTIALLY_REFUNDED
                : payment!.status,

          ...(payment!.status === PaymentStatus.REFUNDED
            ? {}
            : {
                providerStatus: entry.status,
                providerStatusDetail: entry.status_detail,
              }),

          providerResponseAt: observedAt,
          refundReviewRequired: Boolean(reason),
          refundReviewReason: reason,
          pixQrCode: null,
          pixQrCodeBase64: null,
          pixTicketUrl: null,
        },
      });

      if (updated.count !== 1) {
        throw new OrderRefundError(
          "Conflito ao conciliar reembolso parcial.",
        );
      }

      return {
        recognized: false,
        partiallyRefunded:
          payment!.status !== PaymentStatus.REFUNDED &&
          partialConfirmed,
        refundReviewRequired: Boolean(reason),
        reconciliationRequired: retry,
      };
    }

    if (payment.status === PaymentStatus.REFUNDED) {
      return saveResult(
        "Provedor retornou estorno parcial após estorno integral.",
        true,
      );
    }

    const confirmed = readConfirmedProviderRefunds(
      provider,
      providerPaymentId,
      payment.amountInCents,
      "partial",
    );

    if (!confirmed) {
      return saveResult(
        "Dados dos reembolsos ainda incompletos ou inconsistentes.",
        true,
      );
    }

    const paymentCount = await tx.payment.count({
      where: { orderId: order.id },
    });

    if (paymentCount !== 1) {
      return saveResult(
        "Histórico de pagamentos exige revisão.",
        true,
      );
    }

    const records = await storeConfirmedRefunds(
      tx,
      payment.id,
      providerPaymentId,
      confirmed.items,
    );

    if (!records) {
      return saveResult(
        "Histórico de reembolsos externos divergente.",
        true,
      );
    }

    const commission = await tx.commission.findUnique({
      where: { orderId: order.id },
      include: { adjustments: true },
    });

    const deliveryFeeInCents = Math.round(
      order.deliveryFee * 100,
    );

    const classified = records.filter(
      record => record.classificationStatus === "CLASSIFIED",
    );

    const pending = records.filter(
      record => record.classificationStatus === "PENDING_REVIEW",
    );

    let reviewReason: string | null = null;

    if (
      payment.refundRequestedAt ||
      payment.refundIdempotencyKey ||
      order.status === OrderStatus.REFUND_PENDING
    ) {
      reviewReason = "Existe uma solicitação local de estorno.";
    } else if (
      !refundableStatuses.includes(order.status) &&
      ![
        OrderStatus.FINISHED,
        OrderStatus.OUT_FOR_DELIVERY,
        OrderStatus.READY_FOR_PICKUP,
      ].some(status => status === order.status)
    ) {
      reviewReason = "Estado operacional exige revisão.";
    } else if (
      !Number.isSafeInteger(deliveryFeeInCents) ||
      deliveryFeeInCents !== 0 ||
      !confirmed.exactPrincipal
    ) {
      reviewReason =
        "Identificar valores de produtos, frete ou acréscimos.";
    } else if (
      (order.commissionExpected === true && !commission) ||
      (order.commissionExpected === false && commission)
    ) {
      reviewReason =
        "Comissão divergente da configuração original.";
    } else if (
      commission &&
      (
        commission.status !== CommissionStatus.RECOGNIZED ||
        !commission.recognizedAt ||
        commission.canceledAt ||
        commission.currency !== "BRL" ||
        commission.paymentMethod !== payment.method ||
        commission.orderTotalInCents !== payment.amountInCents ||
        commission.deliveryFeeInCents !== 0 ||
        commission.subtotalInCents !== payment.amountInCents ||
        !Number.isSafeInteger(commission.amountInCents) ||
        commission.amountInCents < 0 ||
        commission.amountInCents > commission.subtotalInCents ||
        (
          commission.baseSubtotalInCents !== null &&
          commission.baseSubtotalInCents +
            commission.amountInCents !== commission.subtotalInCents
        )
      )
    ) {
      reviewReason = "Comissão original exige revisão financeira.";
    } else if (
      classified.length + pending.length !== records.length ||
      classified.some(record =>
        record.productAmountInCents !== record.amountInCents ||
        record.deliveryAmountInCents !== 0 ||
        record.otherAmountInCents !== 0
      )
    ) {
      reviewReason = "Classificações anteriores divergentes.";
    }

    let previousProducts = classified.reduce(
      (sum, record) => sum + (record.productAmountInCents ?? 0),
      0,
    );

    if (!reviewReason && commission) {
      const previousCalculation =
        calculatePartialCommissionReversal({
          originalCommissionInCents: commission.amountInCents,
          originalProductTotalInCents: payment.amountInCents,
          previousRefundedProductsInCents: 0,
          newRefundedProductsInCents: previousProducts,
        });

      const financialAdjustments = commission.adjustments.filter(
        adjustment =>
          adjustment.type !== CommissionAdjustmentType.SETTLEMENT_REVERSAL,
      );

      const classifiedKeys = new Set(
        classified.map(record => `partial-refund:${record.id}`),
      );

      if (
        financialAdjustments.some(adjustment =>
          adjustment.type !== CommissionAdjustmentType.PARTIAL_REFUND ||
          adjustment.amountInCents >= 0 ||
          !classifiedKeys.has(adjustment.idempotencyKey)
        ) ||
        financialAdjustments.reduce(
          (sum, adjustment) => sum + adjustment.amountInCents,
          0,
        ) !== -previousCalculation.cumulativeReversalInCents
      ) {
        reviewReason = "Histórico de ajustes exige revisão.";
      }
    }

    // Reembolso confirmado, mas sem informação suficiente
    // para decidir automaticamente a composição financeira.

    if (reviewReason) {
      await tx.paymentRefund.updateMany({
        where: {
          paymentId: payment.id,
          classificationStatus: "PENDING_REVIEW",
        },
        data: {
          classificationReason: reviewReason,
        },
      });

      // A revisão está registrada de forma persistente.
      // Não é necessário exigir repetição do webhook.
      return saveResult(reviewReason, false);
    }

    // Sem frete e sem acréscimos: reembolso integralmente
    // atribuível aos produtos.

    for (const record of pending) {
      const calculation =
        calculatePartialCommissionReversal({
          originalCommissionInCents:
            commission?.amountInCents ?? 0,
          originalProductTotalInCents: payment.amountInCents,
          previousRefundedProductsInCents: previousProducts,
          newRefundedProductsInCents: record.amountInCents,
        });

      const classifiedRecord =
        await tx.paymentRefund.updateMany({
          where: {
            id: record.id,
            paymentId: payment.id,
            classificationStatus: "PENDING_REVIEW",
          },
          data: {
            classificationStatus: "CLASSIFIED",
            classificationReason:
              "Classificação automática: produtos sem frete ou acréscimos.",
            classifiedAt: new Date(),
            productAmountInCents: record.amountInCents,
            deliveryAmountInCents: 0,
            otherAmountInCents: 0,
          },
        });

      if (classifiedRecord.count !== 1) {
        throw new OrderRefundError(
          "Conflito na classificação do reembolso.",
        );
      }

      if (
        commission &&
        calculation.adjustmentInCents < 0
      ) {
        await tx.commissionAdjustment.create({
          data: {
            commissionId: commission.id,
            type: CommissionAdjustmentType.PARTIAL_REFUND,
            amountInCents: calculation.adjustmentInCents,
            reason:
              "Reversão proporcional por reembolso parcial confirmado.",
            externalReference: record.providerRefundId,
            idempotencyKey: `partial-refund:${record.id}`,
          },
        });
      }

      previousProducts =
        calculation.cumulativeRefundedProductsInCents;
    }

    return saveResult(null, false);
  });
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
        database.hostname !== "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech" ||
        direct.hostname !== "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech" ||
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
      payment.refundedAt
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
