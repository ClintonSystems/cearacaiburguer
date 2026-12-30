import "server-only";

import {
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  PaymentStatus,
  Prisma,
} from "@prisma/client";

import { isValidCardInstallments } from "@/lib/card-installments";
import {
  cancelPendingOrderCommission,
  recognizeTransparentOrderCommission,
} from "@/lib/commission-recognition";
import {
  findMercadoPagoOrderByReference,
  getMercadoPagoTransparentOrder,
  type MercadoPagoOrderResponse,
} from "@/lib/mercado-pago-transparent";
import {
  finalizeRequestedRefund,
  reconcileConfirmedPartialRefund,
} from "@/lib/order-refund";
import { db } from "@/lib/prisma";

function matchesPaymentMethod(
  method: OrderPaymentMethod,
  payload: unknown,
  providerMethod: unknown,
) {
  if (
    !providerMethod ||
    typeof providerMethod !== "object"
  ) {
    return false;
  }

  const received = providerMethod as {
    id?: unknown;
    type?: unknown;
  };

  if (method === OrderPaymentMethod.PIX) {
    return (
      received.id === "pix" &&
      received.type === "bank_transfer"
    );
  }

  if (method !== OrderPaymentMethod.CARD) {
    return false;
  }

  const stored = payload as {
    transactions?: {
      payments?: Array<{
        payment_method?: {
          id?: unknown;
          type?: unknown;
          installments?: unknown;
        };
      }>;
    };
  } | null;

  const expected =
    stored?.transactions?.payments?.[0]?.payment_method;

  return Boolean(
    expected &&
    typeof expected.id === "string" &&
    (
      expected.type === "credit_card" ||
      expected.type === "debit_card"
    ) &&
    isValidCardInstallments(expected.type, expected.installments) &&
    (
      "installments" in received
        ? received.installments === expected.installments
        : expected.installments === 1
    ) &&
    received.id === expected.id &&
    received.type === expected.type
  );
}

function parseAmount(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d+(\.\d{1,2})?$/.test(value)
  ) {
    return null;
  }

  const [whole, fraction = ""] = value.split(".");

  const cents =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, "0"));

  return Number.isSafeInteger(cents)
    ? cents
    : null;
}


// Os valores originais já foram conferidos antes desta validação.
// No crédito parcelado, o comprador pode pagar acréscimos.
function matchesApprovedPaidAmounts(
  method: OrderPaymentMethod,
  amountInCents: number,
  providerMethod: unknown,
  totalPaidAmount: unknown,
  paidAmount: unknown,
): boolean {
  const orderPaid = parseAmount(totalPaidAmount);
  const transactionPaid = parseAmount(paidAmount);

  if (
    orderPaid === null ||
    transactionPaid === null ||
    amountInCents <= 0
  ) {
    return false;
  }

  // Pix, débito e crédito à vista continuam exigindo
  // igualdade exata.
  if (
    orderPaid === amountInCents &&
    transactionPaid === amountInCents
  ) {
    return true;
  }

  if (
    method !== OrderPaymentMethod.CARD ||
    !providerMethod ||
    typeof providerMethod !== "object"
  ) {
    return false;
  }

  const card = providerMethod as {
    type?: unknown;
    installments?: unknown;
  };

  if (
    card.type !== "credit_card" ||
    !isValidCardInstallments(
      card.type,
      card.installments,
    ) ||
    card.installments <= 1
  ) {
    return false;
  }

  // Nunca aceitar pagamento inferior ao principal.
  // Tolerância restrita à diferença observada entre
  // os dois totais pagos retornados pelo provedor.
  return (
    orderPaid >= amountInCents &&
    transactionPaid >= amountInCents &&
    Math.abs(orderPaid - transactionPaid) <= 1
  );
}

const reconcilableStatuses: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
  PaymentStatus.UNKNOWN,
];

function getTerminalStatus(
  orderStatus: string | undefined,
  orderDetail: string | undefined,
  paymentStatus: string | undefined,
  paymentDetail: string | undefined,
): PaymentStatus | null {
  if (
    (orderStatus === "canceled" || orderStatus === "failed" || orderStatus === "expired") &&
    (orderDetail === "expired" || orderStatus === "expired") &&
    (paymentStatus === "expired" ||
      (paymentStatus === "canceled" && paymentDetail === "expired"))
  ) {
    return PaymentStatus.EXPIRED;
  }
  if (
    orderStatus === "canceled" && orderDetail === "canceled" &&
    paymentStatus === "canceled"
  ) {
    return PaymentStatus.CANCELED;
  }
  if (
    orderStatus === "failed" && orderDetail === "failed" &&
    paymentStatus === "failed"
  ) {
    return PaymentStatus.REJECTED;
  }
  return null;
}

// Entrada usada somente por respostas autenticadas da Orders API.
// Nunca encaminhar diretamente o JSON de um webhook ou do navegador.
async function applyProviderOrder(
  providerOrder: MercadoPagoOrderResponse,
  observedAt: Date,
  expectedProviderOrderId?: string,
  expectedPaymentId?: string,
) {
  const providerOrderId = providerOrder.id;
  if (
    typeof providerOrderId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(providerOrderId) ||
    (expectedProviderOrderId && providerOrderId !== expectedProviderOrderId) ||
    providerOrder.type !== "online" ||
    (providerOrder.country_code !== undefined && providerOrder.country_code !== "BRA")
  ) {
    throw new Error("Order externa inválida.");
  }

  const reference = providerOrder.external_reference;
  if (expectedPaymentId && reference !== expectedPaymentId) {
    throw new Error("Referência financeira divergente.");
  }

  if (
    typeof reference !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference)
  ) {
    return { recognized: false, ignored: true };
  }

  const transactions = providerOrder.transactions?.payments;
  const providerPayment =
    Array.isArray(transactions) && transactions.length === 1
      ? transactions[0]
      : null;

  if (
    !providerPayment ||
    typeof providerPayment.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(providerPayment.id)
  ) {
    throw new Error("Transação externa ainda indisponível.");
  }

  const providerPaymentId = providerPayment.id;
  const approved =
    providerOrder.status === "processed" &&
    providerOrder.status_detail === "accredited" &&
    providerPayment.status === "processed" &&
    providerPayment.status_detail === "accredited";

  const terminalStatus = getTerminalStatus(
    providerOrder.status,
    providerOrder.status_detail,
    providerPayment.status,
    providerPayment.status_detail,
  );

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          const payment = await tx.payment.findUnique({
            where: { id: reference },
            include: { order: true },
          });

          if (!payment) {
            if (expectedPaymentId) throw new Error("Reserva financeira inexistente.");
            return { recognized: false, ignored: true };
          }

          if (
            !payment.submissionStartedAt ||
            (payment.method !== OrderPaymentMethod.PIX &&
              payment.method !== OrderPaymentMethod.CARD) ||
            payment.currency !== "BRL" ||
            payment.order.paymentMethod !== payment.method ||
            payment.order.paymentIntegration !== PaymentIntegration.CHECKOUT_TRANSPARENT ||
            payment.order.mercadoPagoPreferenceId ||
            payment.order.mercadoPagoPaymentId ||
            !matchesPaymentMethod(
              payment.method,
              payment.providerRequestPayload,
              providerPayment.payment_method,
            ) ||
            parseAmount(providerOrder.total_amount) !== payment.amountInCents ||
            parseAmount(providerPayment.amount) !== payment.amountInCents ||
            Math.round(payment.order.total * 100) !== payment.amountInCents
          ) {
            throw new Error("Divergência financeira na conciliação.");
          }

          if (
            (payment.providerOrderId && payment.providerOrderId !== providerOrderId) ||
            (payment.providerPaymentId && payment.providerPaymentId !== providerPaymentId)
          ) {
            throw new Error("Identificadores financeiros divergentes.");
          }

          // providerResponseAt marca o início da consulta/envio que originou
          // a resposta aplicada. Uma resposta atrasada não substitui a mais nova.
          if (
            payment.providerResponseAt &&
            payment.providerResponseAt.getTime() > observedAt.getTime()
          ) {
            return { recognized: false, ignored: true };
          }

          const providerData = {
            providerOrderId,
            providerPaymentId,
            providerStatus: providerPayment.status,
            providerStatusDetail: providerPayment.status_detail,
            providerResponseAt: observedAt,
          };

          const paidAmountsMatch = matchesApprovedPaidAmounts(
            payment.method,
            payment.amountInCents,
            providerPayment.payment_method,
            providerOrder.total_paid_amount,
            providerPayment.paid_amount,
          );

          // Uma aprovação já contabilizada não volta para pendente.
          // Estornos e contestações ficam sinalizados para conciliação manual.
          if (payment.status === PaymentStatus.APPROVED) {
            const reconciliationRequired =
              !approved ||
              !paidAmountsMatch;
            if (reconciliationRequired) {
              await tx.payment.update({
                where: { id: payment.id },
                data: providerData,
              });
              console.warn("Pagamento aprovado com alteração externa:", payment.id);
            }
            return { recognized: false, alreadyApproved: true, reconciliationRequired };
          }

          if (!reconcilableStatuses.includes(payment.status)) {
            return {
              recognized: false,
              reconciliationRequired: payment.status !== terminalStatus,
            };
          }

          const now = new Date();

          if (approved) {
            // Sem descontos/gorjetas nesta integração. Confirma o valor
            // efetivamente pago, além do valor solicitado.
            if (
              !paidAmountsMatch ||
              payment.order.status !== OrderStatus.PENDING
            ) {
              await tx.payment.update({
                where: { id: payment.id },
                data: {
                  ...providerData,
                  status: PaymentStatus.UNKNOWN,
                  pixQrCode: null,
                  pixQrCodeBase64: null,
                },
              });
              console.warn("Aprovação externa exige revisão financeira:", payment.id);
              return { recognized: false, reconciliationRequired: true };
            }

            const updatedOrder = await tx.order.updateMany({
              where: {
                id: payment.orderId,
                status: OrderStatus.PENDING,
                paymentMethod: payment.method,
                paymentIntegration: PaymentIntegration.CHECKOUT_TRANSPARENT,
                mercadoPagoPreferenceId: null,
                mercadoPagoPaymentId: null,
              },
              data: { status: OrderStatus.PAYMENT_CONFIRMED },
            });

            if (updatedOrder.count !== 1) {
              throw new Error("Conflito na confirmação do pedido.");
            }

            await tx.payment.update({
              where: { id: payment.id },
              data: {
                ...providerData,
                status: PaymentStatus.APPROVED,
                approvedAt: now,
                pixQrCode: null,
                pixQrCodeBase64: null,
              },
            });
            await recognizeTransparentOrderCommission(
              tx,
              payment.orderId,
              now,
              payment.method,
              payment.amountInCents,
            );

            return { recognized: true, orderId: payment.orderId };
          }

          if (terminalStatus) {
            const invalidTerminalPaidAmounts =
              (
                providerOrder.total_paid_amount != null &&
                parseAmount(providerOrder.total_paid_amount) !== 0
              ) ||
              (
                providerPayment.paid_amount != null &&
                parseAmount(providerPayment.paid_amount) !== 0
              );

            const missingRequiredPaidTotal =
              terminalStatus === PaymentStatus.REJECTED &&
              payment.method === OrderPaymentMethod.CARD &&
              providerOrder.total_paid_amount == null;

            if (
              invalidTerminalPaidAmounts ||
              missingRequiredPaidTotal
            ) {
              throw new Error(
                "Encerramento com valores pagos inconsistentes."
              );
            }

            const updatedOrder = await tx.order.updateMany({
              where: {
                id: payment.orderId,
                status: OrderStatus.PENDING,
                paymentMethod: payment.method,
                paymentIntegration: PaymentIntegration.CHECKOUT_TRANSPARENT,
                mercadoPagoPreferenceId: null,
                mercadoPagoPaymentId: null,
              },
              data: { status: OrderStatus.PAYMENT_FAILED },
            });

            await tx.payment.update({
              where: { id: payment.id },
              data: {
                ...providerData,
                status: terminalStatus,
                ...(terminalStatus === PaymentStatus.CANCELED ? { canceledAt: now } : {}),
                pixQrCode: null,
                pixQrCodeBase64: null,
              },
            });
            if (updatedOrder.count === 1) {
              await cancelPendingOrderCommission(tx, payment.orderId, now);
            }
            return {
              recognized: false,
              reconciliationRequired: updatedOrder.count !== 1,
            };
          }

          const waitingPix =
            payment.method === OrderPaymentMethod.PIX &&
            payment.order.status === OrderStatus.PENDING &&
            providerOrder.status === "action_required" &&
            providerOrder.status_detail === "waiting_transfer" &&
            providerPayment.status === "action_required" &&
            providerPayment.status_detail === "waiting_transfer";

          if (waitingPix) {
            const qr = providerPayment.payment_method?.qr_code;
            const base64 = providerPayment.payment_method?.qr_code_base64;
            const validQr =
              typeof qr === "string" && qr.length > 0 && qr.length <= 8192
                ? qr
                : payment.pixQrCode;
            const validBase64 =
              typeof base64 === "string" &&
              base64.length <= 500000 &&
              /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
                ? base64
                : payment.pixQrCode === validQr ? payment.pixQrCodeBase64 : null;

            // O pedido de criação do Pix fixa PT30M.
            // Sem vencimento explícito na resposta, não estender esse prazo
            // em uma consulta posterior nem afirmar que a cobrança expirou.
            const explicitExpiry = providerPayment.date_of_expiration;
            const localDeadline = payment.submissionStartedAt.getTime() + 30 * 60 * 1000;
            const providerDeadline =
              typeof explicitExpiry === "string" ? Date.parse(explicitExpiry) : NaN;
            const deadline = Math.min(
              localDeadline,
              Number.isFinite(providerDeadline) ? providerDeadline : localDeadline,
              payment.expiresAt?.getTime() ?? localDeadline,
            );

            if (validQr && deadline > now.getTime()) {
              await tx.payment.update({
                where: { id: payment.id },
                data: {
                  ...providerData,
                  status: PaymentStatus.PENDING,
                  pixQrCode: validQr,
                  pixQrCodeBase64: validBase64,
                  expiresAt: new Date(deadline),
                },
              });
              return { recognized: false, reconciliationRequired: false };
            }
          }

          // Estados intermediários/atípicos nunca liberam o pedido.
          const intermediate =
            ["created", "processing", "in_review", "action_required"].includes(
              providerOrder.status ?? "",
            ) &&
            ["created", "processing", "in_review", "action_required"].includes(
              providerPayment.status ?? "",
            );

          await tx.payment.update({
            where: { id: payment.id },
            data: {
              ...providerData,
              status: intermediate ? PaymentStatus.PROCESSING : PaymentStatus.UNKNOWN,
              pixQrCode: null,
              pixQrCodeBase64: null,
            },
          });
          return { recognized: false, reconciliationRequired: true };
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034" &&
        attempt < 2
      ) {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Conflito na conciliação financeira.");
}

export async function reconcileCreatedTransparentPayment(
  paymentId: string,
  providerOrder: MercadoPagoOrderResponse,
  submissionStartedAt: Date,
) {
  // Esta função recebe a resposta do POST feito no servidor.
  const result = await applyProviderOrder(
    providerOrder,
    submissionStartedAt,
    undefined,
    paymentId,
  );

  // Se outra consulta venceu a corrida, ou uma aprovação veio sem
  // valores pagos suficientes, tentar uma única consulta de leitura.
  // Nunca emitir outro POST de cobrança.
  if (
    typeof providerOrder.id === "string" &&
    (("ignored" in result && result.ignored) ||
      ("reconciliationRequired" in result &&
        result.reconciliationRequired &&
        providerOrder.status === "processed" &&
        providerOrder.status_detail === "accredited"))
  ) {
    try {
      return await reconcileTransparentPayment(providerOrder.id, paymentId);
    } catch {
      console.warn("Consulta financeira complementar indisponível:", paymentId);
    }
  }

  return result;
}

export async function reconcileTransparentPayment(
  providerOrderId: string,
  expectedPaymentId?: string,
) {
  // O webhook fornece o ID, mas os dados vêm da consulta autenticada.
  const observedAt = new Date();
  const providerOrder = await getMercadoPagoTransparentOrder(providerOrderId);
  if (
    providerOrder.id === providerOrderId &&
    (
      expectedPaymentId === undefined ||
      providerOrder.external_reference === expectedPaymentId
    )
  ) {
    if (await finalizeRequestedRefund(providerOrder)) {
      return { recognized: false, alreadyRefunded: true };
    }

    const partial = await reconcileConfirmedPartialRefund(
      providerOrder,
      observedAt,
    );

    if (partial !== null) {
      return partial;
    }
  }
  return applyProviderOrder(
    providerOrder,
    observedAt,
    providerOrderId,
    expectedPaymentId,
  );
}


const REFRESH_INTERVAL_MS = 15_000;

const recentRefreshes = new Map<string, number>();
const activeRefreshes = new Set<string>();

// Deve ser chamada somente após validar o acesso ao pedido.
// Consulta uma cobrança existente. Nunca cria outra cobrança.
export async function refreshPendingTransparentPayment(
  orderId: number,
  method: OrderPaymentMethod,
): Promise<boolean> {
  const payment = await db.payment.findFirst({
    where: {
      orderId,
      method,
      status: {
        in: reconcilableStatuses,
      },
      OR: [
        {
          providerOrderId: {
            not: null,
          },
        },
        {
          method: OrderPaymentMethod.CARD,
          status: PaymentStatus.UNKNOWN,
          providerOrderId: null,
          providerPaymentId: null,
        },
      ],
      submissionStartedAt: {
        not: null,
      },
      order: {
        status: OrderStatus.PENDING,
        paymentIntegration:
          PaymentIntegration.CHECKOUT_TRANSPARENT,
      },
    },
    orderBy: {
      createdAt: "desc",
    },
    select: {
      id: true,
      providerOrderId: true,
      providerResponseAt: true,
      submissionStartedAt: true,
    },
  });

  if (!payment?.submissionStartedAt) {
    return false;
  }

  const now = Date.now();

  if (
    payment.providerResponseAt &&
    now - payment.providerResponseAt.getTime() <
      REFRESH_INTERVAL_MS
  ) {
    return false;
  }

  for (const [key, timestamp] of recentRefreshes) {
    if (now - timestamp >= REFRESH_INTERVAL_MS) {
      recentRefreshes.delete(key);
    }
  }

  if (
    activeRefreshes.has(payment.id) ||
    recentRefreshes.has(payment.id) ||
    activeRefreshes.size >= 10 ||
    recentRefreshes.size >= 1000
  ) {
    return false;
  }

  recentRefreshes.set(payment.id, now);
  activeRefreshes.add(payment.id);

  try {
    const providerOrderId =
      payment.providerOrderId ??
      await findMercadoPagoOrderByReference(
        payment.id,
        payment.submissionStartedAt,
      );

    if (!providerOrderId) {
      return false;
    }

    await reconcileTransparentPayment(
      providerOrderId,
      payment.id,
    );

    return true;
  } catch {
    console.warn(
      "Consulta externa temporariamente indisponível.",
    );

    return false;
  } finally {
    activeRefreshes.delete(payment.id);
  }
}
