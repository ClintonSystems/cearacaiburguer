import "server-only";

import { Prisma } from "@prisma/client";

import { isValidCardInstallments } from "@/lib/card-installments";
import {
  cancelPendingOrderCommission,
  recognizeTransparentOrderCommission,
} from "@/lib/commission-recognition";
import { matchesProviderEnvironment } from "@/lib/mercado-pago-oauth-environment";
import { getSplitRuntimeConfig } from "@/lib/mercado-pago-split-runtime";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import { decideSplitPayment } from "@/lib/mercado-pago-split-decision";
import { reconcileObservedSplitFullRefund } from "@/lib/mercado-pago-split-refund";
import {
  cents,
  record,
  validateSplitFee,
  validateSplitPaidAmount,
} from "@/lib/mercado-pago-split-validation";
import { readSplitWebhookReference } from "@/lib/mercado-pago-split-webhook";
import { db } from "@/lib/prisma";

export function readSplitProviderId(value: unknown): string {
  const id = record(value).id;

  if (
    typeof id !== "string" &&
    !(typeof id === "number" && Number.isSafeInteger(id))
  ) {
    throw new Error("Identificador Split invalido.");
  }

  const result = String(id);

  if (!/^[1-9]\d{0,31}$/.test(result)) {
    throw new Error("Identificador Split invalido.");
  }

  return result;
}

type SellerCredential = Awaited<ReturnType<typeof getSplitSellerCredential>>;

function loadSplitReservation(paymentId: string) {
  return db.payment.findUnique({
    where: { id: paymentId },
    include: { order: true },
  });
}

type SplitReservation = NonNullable<
  Awaited<ReturnType<typeof loadSplitReservation>>
>;

function assertSplitReservation(
  reserved: SplitReservation,
  credential: SellerCredential,
  providerId?: string,
) {
  if (
    reserved.order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT" ||
    reserved.order.restaurantId !== credential.restaurantId ||
    reserved.splitEnvironment !== credential.environment ||
    reserved.splitConnectionId !== credential.connectionId ||
    reserved.splitApplicationId !== credential.applicationId ||
    reserved.splitSellerUserId !== credential.sellerUserId ||
    !reserved.submissionStartedAt ||
    reserved.providerOrderId ||
    reserved.splitFeeInCents === null ||
    (reserved.providerPaymentId &&
      providerId &&
      reserved.providerPaymentId !== providerId)
  ) {
    throw new Error("Reserva Split invalida.");
  }
}

async function readSplitProvider(
  url: URL,
  credential: SellerCredential,
  timeoutMs = 15000,
): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${credential.accessToken}`,
      Accept: "application/json",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Consulta Split HTTP ${response.status}.`);
  }

  return response.json();
}

function assertProviderId(id: string) {
  if (!/^[1-9]\d{0,31}$/.test(id)) {
    throw new Error("Identificador externo invalido.");
  }
}

async function readProviderPayment(
  providerId: string,
  credential: SellerCredential,
  timeoutMs = 15000,
) {
  assertProviderId(providerId);
  return record(
    await readSplitProvider(
      new URL(`https://api.mercadopago.com/v1/payments/${providerId}`),
      credential,
      timeoutMs,
    ),
  );
}

// Chamado pela criacao do pagamento e pela consulta do cliente.
export async function reconcileSplitPayment(
  paymentId: string,
  candidateProviderId?: string,
) {
  const observedAt = new Date();
  const reserved = await loadSplitReservation(paymentId);
  if (!reserved) throw new Error("Reserva Split invalida.");

  const credential = await getSplitSellerCredential(
    reserved.order.restaurantId,
    reserved.splitEnvironment,
  );
  assertSplitReservation(reserved, credential, candidateProviderId);

  let providerId = reserved.providerPaymentId ?? candidateProviderId;

  // Recuperacao de envio incerto: consultar, nunca repetir o POST.
  if (!providerId) {
    const url = new URL("https://api.mercadopago.com/v1/payments/search");
    url.search = new URLSearchParams({
      external_reference: paymentId,
      sort: "date_created",
      criteria: "desc",
      limit: "2",
    }).toString();

    const search = record(await readSplitProvider(url, credential));
    if (!Array.isArray(search.results)) {
      throw new Error("Busca Split invalida.");
    }
    if (search.results.length === 0) {
      return { recognized: false, found: false };
    }
    if (
      search.results.length !== 1 ||
      record(search.paging).total !== 1 ||
      record(search.results[0]).external_reference !== paymentId
    ) {
      throw new Error("Busca Split ambigua.");
    }
    providerId = readSplitProviderId(search.results[0]);
  }

  const provider = await readProviderPayment(providerId, credential);
  return applySplitProviderPayment(
    reserved,
    credential,
    providerId,
    provider,
    observedAt,
  );
}

// Chamado exclusivamente depois de validar a assinatura do webhook.
// A identidade do vendedor e do ambiente vem da configuracao, nunca do corpo.
export async function reconcileSplitWebhook(providerId: string) {
  assertProviderId(providerId);
  if (process.env.MP_SPLIT_WEBHOOK_ENABLED !== "true") {
    throw new Error("Webhook Split desativado.");
  }
  const config = getSplitRuntimeConfig();
  const observedAt = new Date();
  const restaurant = await db.restaurant.findUniqueOrThrow({
    where: { slug: config.restaurantSlug },
    select: { id: true },
  });
  const credential = await getSplitSellerCredential(restaurant.id, config.environment);

  // Uma unica consulta autenticada; nenhum campo financeiro do webhook.
  const provider = await readProviderPayment(providerId, credential, 10000);

  const reference = readSplitWebhookReference(
    provider,
    providerId,
    credential.sellerUserId,
    credential.environment,
  );

  const linked = await db.payment.findUnique({
    where: { providerPaymentId: providerId },
    select: { id: true, order: { select: { paymentIntegration: true } } },
  });

  if (
    linked?.order.paymentIntegration === "CHECKOUT_TRANSPARENT_SPLIT" &&
    linked.id !== reference
  ) {
    throw new Error("Referencia Split divergente.");
  }
  if (!reference) {
    return { recognized: false, ignored: true };
  }

  const reserved = await loadSplitReservation(reference);
  if (
    !reserved ||
    reserved.order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT"
  ) {
    return { recognized: false, ignored: true };
  }
  if (linked && linked.id !== reserved.id) {
    throw new Error("Identificador Split ja vinculado a outro pagamento.");
  }

  assertSplitReservation(reserved, credential, providerId);
  return applySplitProviderPayment(
    reserved,
    credential,
    providerId,
    provider,
    observedAt,
  );
}

// Privado: aceita somente respostas obtidas pelos GETs deste modulo.
async function applySplitProviderPayment(
  reserved: SplitReservation,
  credential: SellerCredential,
  providerId: string,
  provider: Record<string, unknown>,
  observedAt: Date,
) {
  const paymentId = reserved.id;
  assertSplitReservation(reserved, credential, providerId);
  if (reserved.splitFeeInCents === null) {
    throw new Error("Reserva Split invalida.");
  }

  if (credential.environment === "TEST") console.info("[Split TEST] Diagnostico financeiro:", {
    status: provider.status,
    statusDetail: provider.status_detail,
    liveMode: provider.live_mode,
    currency: provider.currency_id,

    transactionAmount: provider.transaction_amount,
    expectedAmount: reserved.amountInCents / 100,

    applicationFee: provider.application_fee ?? null,
    expectedFee: (reserved.splitFeeInCents ?? 0) / 100,

    sellerMatches: String(provider.collector_id) === credential.sellerUserId,

    referenceMatches: provider.external_reference === paymentId,

    feeDetails: Array.isArray(provider.fee_details)
      ? provider.fee_details.map((item) => {
          const fee = record(item);

          return {
            type: fee.type,
            amount: fee.amount,
            feePayer: fee.fee_payer,
          };
        })
      : null,

    chargesDetails: Array.isArray(provider.charges_details)
      ? provider.charges_details.map((item) => {
          const charge = record(item);
          const amounts = record(charge.amounts);
          const accounts = record(charge.accounts);

          return {
            name: charge.name,
            type: charge.type,
            original: amounts.original,
            refunded: amounts.refunded,
            from: accounts.from,
            to: accounts.to,
          };
        })
      : null,

    netReceivedAmount: record(provider.transaction_details).net_received_amount,
  });

  if (
    readSplitProviderId(provider) !== providerId ||
    provider.external_reference !== paymentId ||
    String(provider.collector_id) !== credential.sellerUserId ||
    !matchesProviderEnvironment(provider.live_mode, credential.environment) ||
    provider.currency_id !== "BRL" ||
    cents(provider.transaction_amount) !== reserved.amountInCents ||
    typeof provider.status !== "string" ||
    !/^[a-z_]{1,64}$/.test(provider.status)
  ) {
    throw new Error("Divergencia financeira Split.");
  }

  // Concilia estornos integrais solicitados localmente.
  if (
    credential.environment === "TEST" &&
    provider.status === "refunded" &&
    reserved.refundRequestedAt &&
    reserved.refundIdempotencyKey
  ) {
    return reconcileObservedSplitFullRefund(
      paymentId,
      providerId,
      credential,
      provider,
      observedAt,
    );
  }

  const status = provider.status;
  const detail =
    typeof provider.status_detail === "string" &&
    /^[a-z0-9_]{1,128}$/.test(provider.status_detail)
      ? provider.status_detail
      : null;

  const { feeReported, reportedFee, feeInvalid, feeMismatch, feeConfirmed } =
    validateSplitFee(provider, reserved.splitFeeInCents);

  const approved = status === "approved" && detail === "accredited";

  const details = record(provider.transaction_details);
  const paid = cents(details.total_paid_amount);
  const refunded = cents(provider.transaction_amount_refunded);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          const payment = await tx.payment.findUniqueOrThrow({
            where: { id: paymentId },
            include: {
              order: {
                include: { commission: true },
              },
            },
          });

          const stored = record(payment.providerRequestPayload);

          const methodMatches =
            payment.method === "PIX"
              ? provider.payment_method_id === "pix" &&
                provider.payment_type_id === "bank_transfer"
              : payment.method === "CARD" &&
                (stored.payment_type_id === "credit_card" ||
                  stored.payment_type_id === "debit_card") &&
                provider.payment_type_id === stored.payment_type_id &&
                provider.payment_method_id === stored.payment_method_id &&
                provider.installments === stored.installments &&
                isValidCardInstallments(
                  stored.payment_type_id,
                  stored.installments,
                );

          if (
            payment.order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT" ||
            payment.order.restaurantId !== credential.restaurantId ||
            payment.splitConnectionId !== credential.connectionId ||
            payment.splitApplicationId !== credential.applicationId ||
            payment.splitSellerUserId !== credential.sellerUserId ||
            payment.splitEnvironment !== credential.environment ||
            payment.splitFeeInCents !== reserved.splitFeeInCents ||
            payment.amountInCents !== reserved.amountInCents ||
            (payment.order.commission?.amountInCents ?? 0) !==
              payment.splitFeeInCents ||
            payment.order.paymentMethod !== payment.method ||
            Math.round(payment.order.total * 100) !== payment.amountInCents ||
            (payment.providerPaymentId &&
              payment.providerPaymentId !== providerId) ||
            payment.providerOrderId ||
            !payment.submissionStartedAt ||
            payment.submissionStartedAt.getTime() !==
              reserved.submissionStartedAt?.getTime() ||
            !methodMatches
          ) {
            throw new Error("Reserva financeira divergente.");
          }

          if (
            payment.providerResponseAt &&
            payment.providerResponseAt > observedAt
          ) {
            return { recognized: false, ignored: true };
          }

          const data = {
            providerPaymentId: providerId,
            providerStatus: status,
            providerStatusDetail: detail,
            providerResponseAt: observedAt,
          };

          // Somente Pix e cartao sao permitidos no Checkout Split.
          const splitMethod = payment.method;

          if (splitMethod !== "PIX" && splitMethod !== "CARD") {
            throw new Error("Metodo de pagamento incompativel com o Split.");
          }

          const {
            paidMatches,
            payerProcessingFeeInCents,
            payerProcessingFeeValid,
            payerFinancingFeeInCents,
            financingFeeValid,
            exactAmountMatches,
            amountWithProcessingFeeMatches,
            installmentAmountMatches,
          } = validateSplitPaidAmount(
            provider,
            payment.amountInCents,
            splitMethod,
          );

          if (credential.environment === "TEST") console.info("[Split TEST] Validacao final:", {
            approved,
            paidMatches,
            feeConfirmed,
            feeReported,
            feeMismatch,
            feeInvalid,

            paidInCents: paid,
            expectedInCents: payment.amountInCents,
            refundedInCents: refunded,

            expectedFeeInCents: payment.splitFeeInCents,
            reportedFeeInCents: reportedFee,

            exactAmountMatches,
            amountWithProcessingFeeMatches,
            installmentAmountMatches,
            payerProcessingFeeInCents,
            payerProcessingFeeValid,
            payerFinancingFeeInCents,
            financingFeeValid,

            totalPaidAmount: details.total_paid_amount,
            transactionAmount: provider.transaction_amount,

            installments: provider.installments,
            paymentType: provider.payment_type_id,
            methodMatches,

            orderStatus: payment.order.status,
            paymentStatus: payment.status,
          });

          const decision = decideSplitPayment({
            paymentStatus: payment.status,
            orderStatus: payment.order.status,
            method: splitMethod,
            status,
            detail,
            paid,
            refunded,
            paidMatches,
            feeConfirmed,
            feeMismatch,
            provider,
            submissionStartedAt: payment.submissionStartedAt,
            expiresAt: payment.expiresAt,
            now: Date.now(),
          });

          if (decision.kind === "ALREADY_APPROVED") {
            // Registra a observacao mesmo quando ja aprovado, sem reconhecer novamente.
            // Nao limpa uma revisao previamente aberta.
            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                ...(decision.refundReview
                  ? {
                      refundReviewRequired: true,
                      refundReviewReason:
                        "Alteracao externa em pagamento Split aprovado.",
                    }
                  : {}),
              },
            });

            return {
              recognized: false,
              alreadyApproved: true,
              feeReported,
              reconciliationRequired:
                decision.reconciliationRequired ||
                !paidMatches ||
                payment.refundReviewRequired,
            };
          }

          if (decision.kind === "IGNORE") {
            // Nao reabre um estado terminal; cobra de forma divergente exige revisao.
            const unexpectedApproval =
              approved &&
              (payment.status === "REJECTED" ||
                payment.status === "CANCELED" ||
                payment.status === "EXPIRED");
            return {
              recognized: false,
              ignored: true,
              reconciliationRequired:
                unexpectedApproval || payment.refundReviewRequired,
            };
          }

          if (decision.kind === "APPROVE") {
            const now = new Date();

            await recognizeTransparentOrderCommission(
              tx,
              payment.orderId,
              now,
              payment.method,
              payment.amountInCents,
            );

            await tx.order.update({
              where: { id: payment.orderId },
              data: { status: "PAYMENT_CONFIRMED" },
            });

            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                status: "APPROVED",
                approvedAt: now,
                pixQrCode: null,
                pixQrCodeBase64: null,
              },
            });

            // Aprovado nao significa comissao liquidada.
            // Nenhum repasse e criado aqui.
            return {
              recognized: true,
              feeReported,
              reconciliationRequired: !feeConfirmed,
            };
          }

          if (decision.kind === "PIX_PENDING") {
            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                status: "PENDING",
                pixQrCode: decision.qr,
                pixQrCodeBase64: decision.base64,
                expiresAt: decision.expiresAt,
              },
            });
            return { recognized: false, pending: true };
          }

          if (decision.kind === "TERMINAL") {
            const now = new Date();

            await cancelPendingOrderCommission(tx, payment.orderId, now);

            await tx.order.update({
              where: { id: payment.orderId },
              data: { status: "PAYMENT_FAILED" },
            });

            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                status: decision.status,
                ...(decision.status === "CANCELED" ? { canceledAt: now } : {}),
                pixQrCode: null,
                pixQrCodeBase64: null,
              },
            });

            return { recognized: false, terminal: true };
          }

          await tx.payment.update({
            where: { id: paymentId },
            data: {
              ...data,
              status: "UNKNOWN",
              pixQrCode: null,
              pixQrCodeBase64: null,
            },
          });

          return {
            recognized: false,
            reconciliationRequired: true,
          };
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

  throw new Error("Conflito na conciliacao Split.");
}
