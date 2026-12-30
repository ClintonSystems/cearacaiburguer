import "server-only";

import { PaymentStatus, Prisma } from "@prisma/client";

import { isValidCardInstallments } from "@/lib/card-installments";
import {
  cancelPendingOrderCommission,
  recognizeTransparentOrderCommission,
} from "@/lib/commission-recognition";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import { db } from "@/lib/prisma";

function record(value: unknown): Record<string, unknown> {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function cents(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    typeof value !== "string"
  ) return null;

  const text = String(value);

  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    return null;
  }

  const [whole, fraction = ""] = text.split(".");
  const result =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, "0"));

  return Number.isSafeInteger(result) ? result : null;
}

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

export async function reconcileSplitPayment(
  paymentId: string,
  candidateProviderId?: string,
) {
  const observedAt = new Date();

  const reserved = await db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { order: true },
  });

  if (
    reserved.order.paymentIntegration !==
      "CHECKOUT_TRANSPARENT_SPLIT" ||
    reserved.splitEnvironment !== "TEST" ||
    !reserved.splitConnectionId ||
    !reserved.submissionStartedAt ||
    reserved.providerOrderId ||
    reserved.splitFeeInCents === null
  ) {
    throw new Error("Reserva Split invalida.");
  }

  const credential = await getSplitSellerCredential(
    reserved.order.restaurantId,
  );

  if (
    credential.connectionId !== reserved.splitConnectionId ||
    credential.sellerUserId !== reserved.splitSellerUserId ||
    credential.applicationId !== reserved.splitApplicationId
  ) {
    throw new Error("Identidade Split divergente.");
  }

  async function read(url: URL): Promise<unknown> {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`Consulta Split HTTP ${response.status}.`);
    }

    return response.json();
  }

  if (
    reserved.providerPaymentId &&
    candidateProviderId &&
    reserved.providerPaymentId !== candidateProviderId
  ) {
    throw new Error("Identificador externo divergente.");
  }

  let providerId =
    reserved.providerPaymentId ?? candidateProviderId;

  // Recuperacao de tentativa com envio incerto.
  // Nunca repetir automaticamente o POST.
  if (!providerId) {
    const url = new URL(
      "https://api.mercadopago.com/v1/payments/search",
    );

    url.search = new URLSearchParams({
      external_reference: paymentId,
      sort: "date_created",
      criteria: "desc",
      limit: "2",
    }).toString();

    const search = record(await read(url));

    if (
      !Array.isArray(search.results) ||
      search.results.length === 0
    ) {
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

  if (!/^[1-9]\d{0,31}$/.test(providerId)) {
    throw new Error("Identificador externo invalido.");
  }

  const provider = record(await read(new URL(
    `https://api.mercadopago.com/v1/payments/${providerId}`,
  )));

  if (
    readSplitProviderId(provider) !== providerId ||
    provider.external_reference !== paymentId ||
    String(provider.collector_id) !== credential.sellerUserId ||
    provider.live_mode !== false ||
    provider.currency_id !== "BRL" ||
    cents(provider.transaction_amount) !== reserved.amountInCents ||
    typeof provider.status !== "string" ||
    !/^[a-z_]{1,64}$/.test(provider.status)
  ) {
    throw new Error("Divergencia financeira Split.");
  }

  const status = provider.status;
  const detail =
    typeof provider.status_detail === "string" &&
    /^[a-z0-9_]{1,128}$/.test(provider.status_detail)
      ? provider.status_detail
      : null;

  const rootFeePresent = provider.application_fee != null;
  const rootFee = cents(provider.application_fee);

  const feeDetails = provider.fee_details;

  const marketplaceFees = Array.isArray(feeDetails)
    ? feeDetails
        .map(record)
        .filter(fee => fee.type === "application_fee")
    : [];

  const detailFee = marketplaceFees.length === 1
    ? cents(marketplaceFees[0].amount)
    : null;

  const feeReported =
    rootFeePresent || marketplaceFees.length > 0;

  const reportedFee = rootFee ?? detailFee;

  const feeInvalid =
    (feeDetails != null && !Array.isArray(feeDetails)) ||
    (rootFeePresent && rootFee === null) ||
    marketplaceFees.length > 1 ||
    (marketplaceFees.length === 1 && detailFee === null) ||
    (rootFee !== null && detailFee !== null && rootFee !== detailFee);

  const feeMismatch =
    feeInvalid ||
    (feeReported && reportedFee !== reserved.splitFeeInCents);

  const feeConfirmed =
    !feeMismatch &&
    (feeReported || reserved.splitFeeInCents === 0);

  const approved =
    status === "approved" &&
    detail === "accredited";

  const details = record(provider.transaction_details);
  const paid = cents(details.total_paid_amount);
  const refunded = cents(provider.transaction_amount_refunded);

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(async tx => {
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
              (
                stored.payment_type_id === "credit_card" ||
                stored.payment_type_id === "debit_card"
              ) &&
              provider.payment_type_id === stored.payment_type_id &&
              provider.payment_method_id === stored.payment_method_id &&
              provider.installments === stored.installments &&
              isValidCardInstallments(
                stored.payment_type_id,
                stored.installments,
              );

        if (
          payment.order.paymentIntegration !==
            "CHECKOUT_TRANSPARENT_SPLIT" ||
          payment.order.restaurantId !== credential.restaurantId ||
          payment.splitConnectionId !== credential.connectionId ||
          payment.splitApplicationId !== credential.applicationId ||
          payment.splitSellerUserId !== credential.sellerUserId ||
          payment.splitEnvironment !== "TEST" ||
          payment.splitFeeInCents !== reserved.splitFeeInCents ||
          payment.amountInCents !== reserved.amountInCents ||
          (payment.order.commission?.amountInCents ?? 0) !==
            payment.splitFeeInCents ||
          payment.order.paymentMethod !== payment.method ||
          Math.round(payment.order.total * 100) !==
            payment.amountInCents ||
          (payment.providerPaymentId &&
            payment.providerPaymentId !== providerId) ||
          payment.providerOrderId ||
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

        if (payment.status === PaymentStatus.APPROVED) {
          if (!approved || refunded !== 0) {
            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                refundReviewRequired: true,
                refundReviewReason:
                  "Alteracao externa em pagamento Split aprovado.",
              },
            });
          }

          return {
            recognized: false,
            alreadyApproved: true,
            feeReported,
            reconciliationRequired:
              !approved || refunded !== 0 || !feeConfirmed,
          };
        }

        if (
          payment.status !== PaymentStatus.PENDING &&
          payment.status !== PaymentStatus.PROCESSING &&
          payment.status !== PaymentStatus.UNKNOWN
        ) {
          return { recognized: false, ignored: true };
        }

        const installments = provider.installments;

        const paidMatches =
          paid === payment.amountInCents ||
          (
            paid !== null &&
            paid >= payment.amountInCents &&
            payment.method === "CARD" &&
            provider.payment_type_id === "credit_card" &&
            typeof installments === "number" &&
            installments > 1
          );

        if (
          approved &&
          paidMatches &&
          refunded === 0 &&
          feeConfirmed &&
          payment.order.status === "PENDING"
        ) {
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

        if (
          payment.method === "PIX" &&
          status === "pending" &&
          detail === "pending_waiting_transfer" &&
          !feeMismatch &&
          payment.order.status === "PENDING"
        ) {
          const interaction = record(provider.point_of_interaction);
          const qrData = record(interaction.transaction_data);

          const qr = qrData.qr_code;
          const base64 = qrData.qr_code_base64;

          const expiration =
            typeof provider.date_of_expiration === "string"
              ? Date.parse(provider.date_of_expiration)
              : NaN;

          const deadline = Math.min(
            expiration,
            payment.submissionStartedAt!.getTime() +
              35 * 60 * 1000,
            payment.expiresAt?.getTime() ?? Infinity,
          );

          if (
            typeof qr === "string" &&
            qr.length > 0 &&
            qr.length <= 8192 &&
            Number.isFinite(deadline) &&
            deadline > Date.now()
          ) {
            await tx.payment.update({
              where: { id: paymentId },
              data: {
                ...data,
                status: "PENDING",
                pixQrCode: qr,
                pixQrCodeBase64:
                  typeof base64 === "string" &&
                  base64.length <= 500000 &&
                  /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
                    ? base64
                    : null,
                expiresAt: new Date(deadline),
              },
            });

            return { recognized: false, pending: true };
          }
        }

        if (
          ["rejected", "cancelled"].includes(status) &&
          paid === 0 &&
          refunded === 0 &&
          payment.order.status === "PENDING"
        ) {
          const now = new Date();

          await cancelPendingOrderCommission(
            tx,
            payment.orderId,
            now,
          );

          await tx.order.update({
            where: { id: payment.orderId },
            data: { status: "PAYMENT_FAILED" },
          });

          await tx.payment.update({
            where: { id: paymentId },
            data: {
              ...data,
              status: status === "rejected"
                ? "REJECTED"
                : "CANCELED",
              ...(status === "cancelled"
                ? { canceledAt: now }
                : {}),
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
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 10000,
      });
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
