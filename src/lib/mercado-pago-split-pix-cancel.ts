import "server-only";

import { Prisma } from "@prisma/client";

import { matchesSplitCredentialPrefix } from "@/lib/mercado-pago-oauth-environment";
import { assertSplitRuntimeCredential, requireSplitFinancialOperation } from "@/lib/mercado-pago-split-runtime";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import {
  classifySplitPixCancellation,
  decideLocalSplitPixCancellation,
  type SplitPixCancellationIdentity,
  type SplitPixCancellationState,
} from "@/lib/mercado-pago-split-pix-cancel-validation";
import { reconcileSplitPayment } from "@/lib/mercado-pago-split-reconciliation";
import { cents, record } from "@/lib/mercado-pago-split-validation";
import { db } from "@/lib/prisma";

export class SplitPixCancellationError extends Error {
  constructor(
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = "SplitPixCancellationError";
  }
}

type Input = { orderId: number; restaurantId: string; reason: string };
type Config = ReturnType<typeof requireSplitFinancialOperation>;
type Credential = Awaited<ReturnType<typeof getSplitSellerCredential>>;

const include = {
  restaurant: { select: { slug: true } },
  commission: {
    include: { _count: { select: { adjustments: true, settlements: true } } },
  },
  payments: { take: 2, include: { _count: { select: { refunds: true } } } },
} satisfies Prisma.OrderInclude;

type LocalOrder = Prisma.OrderGetPayload<{ include: typeof include }>;
type LocalPayment = LocalOrder["payments"][number];

function requireEnabled(): Config {
  try {
    return requireSplitFinancialOperation("pixCancel");
  } catch {
    throw new SplitPixCancellationError(
      "Cancelamento de Pix Split desativado ou ambiente indisponivel.",
      503,
    );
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
        error.code === "P2034" &&
        attempt < 2
      )
        continue;
      throw error;
    }
  }
  throw new SplitPixCancellationError("Conflito na reserva Pix.");
}

async function loadOrder(
  client: Prisma.TransactionClient,
  input: Input,
): Promise<LocalOrder> {
  const order = await client.order.findFirst({
    where: { id: input.orderId, restaurantId: input.restaurantId },
    include,
  });
  if (!order)
    throw new SplitPixCancellationError("Pedido Pix nao encontrado.", 404);
  return order;
}

/** Congela o vinculo local e exige ausencia de qualquer reconhecimento financeiro. */
function assertLocal(order: LocalOrder, input: Input, config: Config) {
  const amount = Math.round(order.total * 100);
  const commission = order.commission;
  const payment = order.payments[0];
  if (
    order.restaurantId !== input.restaurantId ||
    order.restaurant.slug !== config.restaurantSlug ||
    order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT" ||
    order.paymentMethod !== "PIX" ||
    order.mercadoPagoPaymentId ||
    order.mercadoPagoPreferenceId ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    typeof order.commissionExpected !== "boolean" ||
    order.commissionExpected !== Boolean(commission) ||
    order.payments.length > 1
  )
    throw new SplitPixCancellationError(
      "Pedido Pix Split financeiramente inconsistente.",
    );

  if (
    commission &&
    (!["PENDING", "CANCELED"].includes(commission.status) ||
      commission.recognizedAt ||
      (commission.status === "CANCELED") !== Boolean(commission.canceledAt) ||
      commission.currency !== "BRL" ||
      commission.paymentMethod !== "PIX" ||
      commission.orderTotalInCents !== amount ||
      !Number.isSafeInteger(commission.amountInCents) ||
      commission.amountInCents < 0 ||
      commission.amountInCents >= amount ||
      commission._count.adjustments !== 0 ||
      commission._count.settlements !== 0)
  )
    throw new SplitPixCancellationError(
      "Comissao Pix exige revisao financeira.",
    );

  if (
    payment &&
    (payment.method !== "PIX" ||
      payment.currency !== "BRL" ||
      payment.amountInCents !== amount ||
      payment.splitEnvironment !== config.environment ||
      !payment.splitConnectionId ||
      payment.splitApplicationId !== config.applicationId ||
      payment.splitSellerUserId !== config.expectedSellerUserId ||
      payment.splitFeeInCents !== (commission?.amountInCents ?? 0) ||
      payment.providerOrderId ||
      payment.approvedAt ||
      payment.refundedAt ||
      payment.refundRequestedAt ||
      payment.refundIdempotencyKey ||
      payment.refundReviewRequired ||
      payment._count.refunds !== 0)
  )
    throw new SplitPixCancellationError(
      "Pagamento Pix Split exige revisao financeira.",
    );

  return payment;
}

function localAction(order: LocalOrder, payment: LocalPayment | undefined) {
  return decideLocalSplitPixCancellation({
    orderStatus: order.status,
    paymentStatus: payment?.status ?? null,
    hasSubmission: Boolean(payment?.submissionStartedAt),
    hasProviderId: Boolean(payment?.providerPaymentId),
    preSendClean:
      !payment?.payerEmail &&
      payment?.providerRequestPayload == null &&
      !payment?.providerResponseAt &&
      !payment?.providerStatus &&
      !payment?.providerStatusDetail &&
      !payment?.pixQrCode &&
      !payment?.pixQrCodeBase64 &&
      !payment?.pixTicketUrl,
  });
}

function assertAlreadyCanceled(
  order: LocalOrder,
  payment: LocalPayment | undefined,
) {
  if (
    !order.canceledAt ||
    (order.commission && order.commission.status !== "CANCELED") ||
    (payment &&
      (!["CANCELED", "EXPIRED", "REJECTED"].includes(payment.status) ||
        payment.pixQrCode ||
        payment.pixQrCodeBase64 ||
        payment.pixTicketUrl ||
        (payment.submissionStartedAt
          ? !payment.providerPaymentId ||
            !payment.providerResponseAt ||
            !["cancelled", "rejected"].includes(payment.providerStatus ?? "")
          : payment.status !== "CANCELED" ||
            payment.providerPaymentId ||
            payment.providerResponseAt ||
            payment.providerRequestPayload != null ||
            payment.payerEmail)))
  ) {
    throw new SplitPixCancellationError("Cancelamento local exige revisao.");
  }
}

function remoteIdentity(
  payment: LocalPayment,
  credential: Credential,
): SplitPixCancellationIdentity {
  const providerId = payment.providerPaymentId;
  const stored = record(payment.providerRequestPayload);
  if (
    !providerId ||
    !/^[1-9]\d{0,31}$/.test(providerId) ||
    !payment.submissionStartedAt ||
    payment.splitEnvironment !== credential.environment ||
    !matchesSplitCredentialPrefix(credential.accessToken, credential.environment) ||
    payment.splitConnectionId !== credential.connectionId ||
    payment.splitApplicationId !== credential.applicationId ||
    payment.splitSellerUserId !== credential.sellerUserId ||
    payment.splitFeeInCents === null ||
    stored.payment_method_id !== "pix" ||
    stored.payment_type_id !== "bank_transfer" ||
    stored.external_reference !== payment.id ||
    cents(stored.transaction_amount) !== payment.amountInCents ||
    cents(stored.application_fee) !== payment.splitFeeInCents
  )
    throw new SplitPixCancellationError(
      "Identidade da reserva Pix divergente.",
    );

  return {
    environment: credential.environment,
    paymentId: payment.id,
    providerId,
    sellerUserId: credential.sellerUserId,
    amountInCents: payment.amountInCents,
    feeInCents: payment.splitFeeInCents,
  };
}

async function providerRequest(
  credential: Credential,
  providerId: string,
  method: "GET" | "PUT",
): Promise<unknown> {
  if (!/^[1-9]\d{0,31}$/.test(providerId)) {
    throw new SplitPixCancellationError("Identificador Pix invalido.");
  }
  assertSplitRuntimeCredential(credential);
  if (method === "PUT") {
    assertSplitRuntimeCredential(credential, "pixCancel");
    const fresh = await getSplitSellerCredential(credential.restaurantId, credential.environment);
    if (fresh.connectionId !== credential.connectionId) {
      throw new SplitPixCancellationError("Conexao Pix alterada.");
    }
    assertSplitRuntimeCredential(fresh, "pixCancel");
    credential = fresh;
  }
  const response = await fetch(
    `https://api.mercadopago.com/v1/payments/${providerId}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      ...(method === "PUT"
        ? { body: JSON.stringify({ status: "cancelled" }) }
        : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  const data: unknown = await response.json().catch(() => null);
  const p = record(data);
  const safeCode = (value: unknown) =>
    typeof value === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)
      ? value
      : null;
  console.info(`[Split ${credential.environment}] Cancelamento Pix API:`, {
    method,
    http: response.status,
    status: safeCode(p.status),
    statusDetail: safeCode(p.status_detail),
    error: safeCode(p.error),
    totalPaidInCents: cents(record(p.transaction_details).total_paid_amount),
    netReceivedInCents: cents(
      record(p.transaction_details).net_received_amount,
    ),
    overpaidInCents: cents(record(p.transaction_details).overpaid_amount),
    hasTransactionId: record(p.transaction_details).transaction_id != null,
    refundedInCents: cents(p.transaction_amount_refunded),
    refundsCount: Array.isArray(p.refunds) ? p.refunds.length : null,
    hasApprovalDate: p.date_approved != null,
  });
  if (!response.ok || data === null) {
    throw new SplitPixCancellationError(
      "Cancelamento ou consulta Pix nao confirmado.",
      503,
    );
  }
  return data;
}

function isTerminal(
  state: SplitPixCancellationState,
): state is "CANCELED" | "EXPIRED" | "REJECTED" {
  return state === "CANCELED" || state === "EXPIRED" || state === "REJECTED";
}

async function finishOrder(
  tx: Prisma.TransactionClient,
  order: LocalOrder,
  input: Input,
  now: Date,
) {
  if (order.commission?.status === "PENDING") {
    const result = await tx.commission.updateMany({
      where: {
        id: order.commission.id,
        status: "PENDING",
        recognizedAt: null,
        canceledAt: null,
      },
      data: { status: "CANCELED", canceledAt: now },
    });
    if (result.count !== 1)
      throw new SplitPixCancellationError("Conflito na comissao Pix.");
  }

  const changed = await tx.order.updateMany({
    where: {
      id: order.id,
      restaurantId: input.restaurantId,
      paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT",
      paymentMethod: "PIX",
      status: order.status,
      mercadoPagoPaymentId: null,
      mercadoPagoPreferenceId: null,
    },
    data: {
      status: "CANCELED",
      canceledAt: now,
      cancelReason: input.reason.trim(),
    },
  });
  if (changed.count !== 1)
    throw new SplitPixCancellationError("Pedido Pix alterado.");
  // Nao ha envio automatico de WhatsApp nesta etapa.
}

export async function cancelUnpaidSplitPix(
  input: Input,
): Promise<{ canceled: boolean }> {
  const config = requireEnabled();
  if (
    !Number.isSafeInteger(input.orderId) ||
    input.orderId <= 0 ||
    input.reason.trim().length < 3 ||
    input.reason.trim().length > 500
  ) {
    throw new SplitPixCancellationError(
      "Dados do cancelamento invalidos.",
      400,
    );
  }

  const initial = await serializable(async (tx) => {
    const order = await loadOrder(tx, input);
    const payment = assertLocal(order, input, config);
    const next = localAction(order, payment);
    if (next === "ALREADY_CANCELED") {
      assertAlreadyCanceled(order, payment);
      return { kind: "DONE" as const };
    }
    if (next === "BLOCK")
      throw new SplitPixCancellationError(
        "Pedido indisponivel para cancelar Pix.",
      );
    if (next === "LOCAL") {
      if (requireEnabled().environment !== config.environment) {
        throw new SplitPixCancellationError("Ambiente Pix alterado.");
      }
      if (order.commission && order.commission.status !== "PENDING") {
        throw new SplitPixCancellationError("Comissao Pix exige revisao.");
      }
      const now = new Date();
      if (payment) {
        const changed = await tx.payment.updateMany({
          where: {
            id: payment.id,
            status: "PENDING",
            approvedAt: null,
            submissionStartedAt: null,
            payerEmail: null,
            providerPaymentId: null,
            providerOrderId: null,
            splitEnvironment: config.environment,
            splitConnectionId: payment.splitConnectionId,
            splitApplicationId: payment.splitApplicationId,
            splitSellerUserId: payment.splitSellerUserId,
          },
          data: {
            status: "CANCELED",
            canceledAt: now,
            pixQrCode: null,
            pixQrCodeBase64: null,
            pixTicketUrl: null,
          },
        });
        if (changed.count !== 1)
          throw new SplitPixCancellationError("Envio Pix em andamento.");
      }
      await finishOrder(tx, order, input, now);
      return { kind: "DONE" as const };
    }
    if (!payment) throw new SplitPixCancellationError("Reserva Pix ausente.");
    return { kind: next, payment };
  });

  if (initial.kind === "DONE") return { canceled: true };

  const payment = initial.payment;

  if (!payment) {
    throw new SplitPixCancellationError("Reserva Pix ausente.", 409);
  }

  if (initial.kind === "RECOVER") {
    // Uma criacao incerta nao pode ser cancelada localmente. Recupera por GET
    // e deixa o operador consultar novamente sem recriar o Pix.
    try {
      await reconcileSplitPayment(payment.id);
    } catch {
      console.warn(`[Split ${config.environment}] Pix com envio ainda nao conciliado.`);
    }
    return { canceled: false };
  }

  const credential = await getSplitSellerCredential(input.restaurantId, config.environment);
  if (credential.restaurantId !== input.restaurantId) {
    throw new SplitPixCancellationError("Vendedor Pix divergente.");
  }
  const expected = remoteIdentity(payment, credential);
  let observedAt = new Date();
  let provider = await providerRequest(credential, expected.providerId, "GET");
  let state = classifySplitPixCancellation(provider, expected);

  if (state === "INVALID")
    throw new SplitPixCancellationError("Identidade remota Pix divergente.");

  if (state === "PENDING") {
    // Reconsulta a reserva antes do PUT; o cliente pode ter pago em paralelo.
    const current = await loadOrder(db, input);
    const p = assertLocal(current, input, config);
    if (
      p?.id !== payment.id ||
      localAction(current, p) !== "REMOTE" ||
      current.status !== "PENDING" ||
      !["PENDING", "PROCESSING", "UNKNOWN"].includes(p.status) ||
      (current.commission && current.commission.status !== "PENDING") ||
      p.providerPaymentId !== expected.providerId ||
      (p.providerResponseAt && p.providerResponseAt > observedAt) ||
      classifySplitPixCancellation(provider, remoteIdentity(p, credential)) !==
        "PENDING"
    ) {
      return { canceled: false };
    }

    // PUT altera o estado de uma unica cobranca conhecida, nao cria cobranca
    // nem reembolso. Nunca repetir automaticamente apos resposta incerta.
    try {
      await providerRequest(credential, expected.providerId, "PUT");
    } catch {
      console.warn(`[Split ${credential.environment}] PUT Pix ainda nao confirmado; consultando.`);
    }
    observedAt = new Date();
    try {
      provider = await providerRequest(credential, expected.providerId, "GET");
    } catch {
      return { canceled: false };
    }
    state = classifySplitPixCancellation(provider, expected);
  }

  if (state === "PAID") {
    try {
      await reconcileSplitPayment(payment.id, expected.providerId);
    } catch {
      console.warn(`[Split ${credential.environment}] Pix pago exige conciliacao.`);
    }
    throw new SplitPixCancellationError(
      "Pix pago ou alterado. Consulte o pedido; nao cancele como nao pago.",
    );
  }
  if (state === "INVALID")
    throw new SplitPixCancellationError("Identidade remota Pix divergente.");
  if (!isTerminal(state)) return { canceled: false };

  const confirmedStatus = state;
  const providerData = record(provider);
  const canceled = await serializable(async (tx) => {
    const order = await loadOrder(tx, input);
    const current = assertLocal(order, input, config);
    if (
      !current ||
      current.id !== payment.id ||
      classifySplitPixCancellation(
        provider,
        remoteIdentity(current, credential),
      ) !== confirmedStatus
    ) {
      throw new SplitPixCancellationError(
        "Confirmacao do cancelamento divergente.",
      );
    }
    if (order.status === "CANCELED") {
      assertAlreadyCanceled(order, current);
      return true;
    }
    if (
      localAction(order, current) !== "REMOTE" ||
      (current.providerResponseAt && current.providerResponseAt > observedAt)
    )
      return false;

    const now = new Date();
    const changed = await tx.payment.updateMany({
      where: {
        id: current.id,
        status: current.status,
        approvedAt: null,
        providerPaymentId: expected.providerId,
        providerOrderId: null,
        splitEnvironment: credential.environment,
        splitConnectionId: credential.connectionId,
        splitApplicationId: credential.applicationId,
        splitSellerUserId: credential.sellerUserId,
      },
      data: {
        status: confirmedStatus,
        providerStatus: String(providerData.status),
        providerStatusDetail: String(providerData.status_detail),
        providerResponseAt: observedAt,
        canceledAt: current.canceledAt ?? now,
        pixQrCode: null,
        pixQrCodeBase64: null,
        pixTicketUrl: null,
      },
    });
    if (changed.count !== 1)
      throw new SplitPixCancellationError("Conflito no cancelamento Pix.");
    await finishOrder(tx, order, input, now);
    return true;
  });

  console.info(`[Split ${credential.environment}] Cancelamento Pix conciliado:`, {
    canceled,
    status: confirmedStatus,
  });
  return { canceled };
}
