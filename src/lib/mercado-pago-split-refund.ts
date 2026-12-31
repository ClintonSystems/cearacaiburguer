import "server-only";

import { randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import { matchesSplitCredentialPrefix } from "@/lib/mercado-pago-oauth-environment";
import { assertSplitRuntimeCredential, getSplitRuntimeConfig } from "@/lib/mercado-pago-split-runtime";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import {
  canRequestSplitFullRefund,
  matchesSplitRefundIdentity,
  readConfirmedSplitFullRefund,
  readSplitRefundHistoryFallback,
  splitFullRefundAction,
  type SplitRefundIdentity,
} from "@/lib/mercado-pago-split-refund-validation";
import { cents, record } from "@/lib/mercado-pago-split-validation";
import { db } from "@/lib/prisma";

export class SplitRefundError extends Error {
  constructor(
    message: string,
    public readonly status = 409,
    public readonly providerHttpStatus?: number,
  ) {
    super(message);
    this.name = "SplitRefundError";
  }
}

type Credential = Awaited<ReturnType<typeof getSplitSellerCredential>>;

const include = {
  order: { include: { commission: { include: { adjustments: true, settlements: true } } } },
  refunds: true,
} satisfies Prisma.PaymentInclude;

type LocalPayment = Prisma.PaymentGetPayload<{ include: typeof include }>;

async function serializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 10000,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          ["P2034", "P2002"].includes(error.code) && attempt < 2) continue;
      throw error;
    }
  }
  throw new SplitRefundError("Conflito financeiro no estorno Split.");
}

function refundRuntime() {
  try {
    return getSplitRuntimeConfig();
  } catch {
    throw new SplitRefundError("Ambiente de estorno Split indisponivel.", 503);
  }
}

function requireRefundEnabled(credential: Credential) {
  try {
    assertSplitRuntimeCredential(credential, "refund");
  } catch {
    throw new SplitRefundError("Estorno Split desativado ou credencial divergente.", 503);
  }
}

function identity(local: LocalPayment, credential: Credential): SplitRefundIdentity {
  const order = local.order;
  const providerId = local.providerPaymentId;
  if (order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT" ||
      order.restaurantId !== credential.restaurantId ||
      local.splitEnvironment !== credential.environment ||
      local.splitConnectionId !== credential.connectionId ||
      local.splitApplicationId !== credential.applicationId ||
      local.splitSellerUserId !== credential.sellerUserId ||
      !matchesSplitCredentialPrefix(credential.accessToken, credential.environment) ||
      !providerId || !/^[1-9]\d{0,31}$/.test(providerId) ||
      local.providerOrderId || order.mercadoPagoPaymentId || order.mercadoPagoPreferenceId ||
      !local.approvedAt || !local.submissionStartedAt ||
      (local.method !== "PIX" && local.method !== "CARD") ||
      order.paymentMethod !== local.method ||
      local.currency !== "BRL" ||
      !Number.isSafeInteger(local.amountInCents) || local.amountInCents <= 0 ||
      Math.round(order.total * 100) !== local.amountInCents ||
      local.splitFeeInCents === null || !Number.isSafeInteger(local.splitFeeInCents) ||
      local.splitFeeInCents < 0 || local.splitFeeInCents >= local.amountInCents) {
    throw new SplitRefundError("Reserva financeira Split divergente.");
  }

  return {
    environment: credential.environment,
    paymentId: local.id,
    providerId,
    sellerUserId: credential.sellerUserId,
    amountInCents: local.amountInCents,
    feeInCents: local.splitFeeInCents,
    method: local.method,
    requestPayload: local.providerRequestPayload,
  };
}

function assertCommission(local: LocalPayment) {
  const c = local.order.commission;
  if (typeof local.order.commissionExpected !== "boolean" ||
      Boolean(c) !== local.order.commissionExpected ||
      (c?.amountInCents ?? 0) !== local.splitFeeInCents ||
      (c && (c.status !== "RECOGNIZED" || !c.recognizedAt || c.canceledAt ||
        c.currency !== "BRL" || c.orderTotalInCents !== local.amountInCents ||
        c.paymentMethod !== local.method || c.settlements.length !== 0))) {
    throw new SplitRefundError("Comissao Split exige revisao financeira.");
  }
  return c;
}

function assertCleanCommission(local: LocalPayment) {
  const c = assertCommission(local);
  if (c?.adjustments.length || local.refunds.length) {
    throw new SplitRefundError("Historico financeiro exige revisao antes do estorno.");
  }
  return c;
}

function reversalKey(paymentId: string) {
  return `split-full-refund:${paymentId}`;
}

function assertAlreadyRefunded(local: LocalPayment, evidence?: { id: string; amountInCents: number }) {
  const c = assertCommission(local);
  const r = local.refunds[0];
  if (local.status !== "REFUNDED" || local.order.status !== "CANCELED" ||
      !local.refundedAt || !local.refundRequestedAt || !local.refundIdempotencyKey ||
      local.refundReviewRequired ||
      local.refunds.length !== 1 || !r ||
      r.providerPaymentId !== local.providerPaymentId ||
      r.amountInCents !== local.amountInCents ||
      r.classificationStatus !== "RESOLVED_BY_FULL_REFUND" ||
      (evidence && (r.providerRefundId !== evidence.id || r.amountInCents !== evidence.amountInCents)) ||
      (c && (c.amountInCents === 0 ? c.adjustments.length !== 0 :
        c.adjustments.length !== 1 ||
        c.adjustments[0].type !== "REFUND" ||
        c.adjustments[0].idempotencyKey !== reversalKey(local.id) ||
        c.adjustments[0].amountInCents !== -c.amountInCents))) {
    throw new SplitRefundError("Historico do estorno Split inconsistente.");
  }
}

function action(local: LocalPayment) {
  return splitFullRefundAction({
    paymentStatus: local.status,
    orderStatus: local.order.status,
    hasRefundKey: Boolean(local.refundIdempotencyKey),
    hasRefundRequest: Boolean(local.refundRequestedAt),
    hasRefundedAt: Boolean(local.refundedAt),
    hasReview: local.refundReviewRequired,
    hasPreviousRefunds: local.refunds.length > 0,
  });
}

function hasReservation(local: LocalPayment) {
  return Boolean(local.refundRequestedAt && local.refundIdempotencyKey &&
    local.order.status === "REFUND_PENDING" && local.order.cancelReason);
}

async function providerRequest(
  credential: Credential,
  providerId: string,
  operation: "payment" | "history" | "refund",
  key?: string,
): Promise<unknown> {
  if (!/^[1-9]\d{0,31}$/.test(providerId)) {
    throw new SplitRefundError("Identificador de estorno invalido.");
  }
  assertSplitRuntimeCredential(credential);
  if (operation === "refund") {
    requireRefundEnabled(credential);
    if (!key || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
      throw new SplitRefundError("Chave persistida de estorno invalida.");
    }
    // Confirma a conexao continua ativa imediatamente antes da mutacao.
    const fresh = await getSplitSellerCredential(credential.restaurantId, credential.environment);
    if (fresh.connectionId !== credential.connectionId) {
      throw new SplitRefundError("Conexao de estorno alterada.");
    }
    requireRefundEnabled(fresh);
    credential = fresh;
  }

  const url = `https://api.mercadopago.com/v1/payments/${providerId}` +
    (operation === "payment" ? "" : "/refunds");
  const response = await fetch(url, {
    method: operation === "refund" ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${credential.accessToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(operation === "refund" ? {
        "X-Idempotency-Key": key!,
      } : {}),
    },
    ...(operation === "refund" ? { body: "{}" } : {}),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  console.info(`[Split ${credential.environment}] Estorno API:`, { operation, http: response.status });
  const data: unknown = await response.json().catch(() => null);
  const body = record(data);

  // Apenas codigos e valores financeiros. Nunca registrar a resposta bruta.
  const safeCode = (value: unknown) => {
    const text = typeof value === "string" || typeof value === "number"
      ? String(value) : "";
    return /^[A-Za-z0-9_.-]{1,80}$/.test(text) ? text : null;
  };
  if (!response.ok) {
    console.warn(`[Split ${credential.environment}] Falha API estorno:`, {
      operation,
      http: response.status,
      error: safeCode(body.error),
      status: safeCode(body.status),
      causas: Array.isArray(body.cause)
        ? body.cause.slice(0, 8).map(item => safeCode(record(item).code))
        : [],
    });
    throw new SplitRefundError(
      "Consulta ou estorno Split nao confirmado.", 503, response.status,
    );
  }

  if (data === null) {
    throw new SplitRefundError("Resposta de estorno invalida.", 503);
  }
  if (operation === "payment") {
    console.info(`[Split ${credential.environment}] Pagamento para estorno:`, {
      status: safeCode(body.status),
      statusDetail: safeCode(body.status_detail),
      liveMode: typeof body.live_mode === "boolean" ? body.live_mode : null,
      refundedInCents: cents(body.transaction_amount_refunded),
      refundsCount: Array.isArray(body.refunds) ? body.refunds.length : null,
    });
  } else if (operation === "refund") {
    console.info(`[Split ${credential.environment}] Retorno do estorno:`, {
      status: safeCode(body.status),
      amountInCents: cents(body.amount),
      possuiId: body.id != null,
    });
  }
  return data;
}

async function readSplitRefundHistory(
  credential: Credential,
  providerId: string,
  provider: unknown,
): Promise<unknown> {
  try {
    return await providerRequest(credential, providerId, "history");
  } catch (error) {
    if (!(error instanceof SplitRefundError)) throw error;
    const fallback = readSplitRefundHistoryFallback(
      provider, error.providerHttpStatus, credential.environment,
    );
    if (fallback === null) throw error;

    console.info(`[Split ${credential.environment}] Historico no GET do pagamento:`, {
      source: "payment.refunds",
      httpHistory: error.providerHttpStatus,
      count: fallback.length,
    });
    return fallback;
  }
}

async function markReview(
  paymentId: string, providerId: string, credential: Credential, reason: string,
) {
  await db.payment.updateMany({
    where: { id: paymentId, providerPaymentId: providerId,
      splitEnvironment: credential.environment, status: "APPROVED",
      splitConnectionId: credential.connectionId,
      splitApplicationId: credential.applicationId,
      splitSellerUserId: credential.sellerUserId,
      refundRequestedAt: { not: null }, refundIdempotencyKey: { not: null },
      order: { restaurantId: credential.restaurantId, status: "REFUND_PENDING", paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT" },
    },
    data: { refundReviewRequired: true, refundReviewReason: reason },
  });
}

/**
 * Apenas respostas obtidas por GET autenticado no servidor.
 * Chamado pela conciliacao Split ou pela consulta administrativa.
 * Esta funcao nunca chama POST de reembolso.
 */
export async function reconcileObservedSplitFullRefund(
  paymentId: string,
  providerId: string,
  credential: Credential,
  provider: unknown,
  observedAt: Date,
): Promise<{ recognized: false; refunded: boolean; reconciliationRequired: boolean }> {
  assertSplitRuntimeCredential(credential);
  const local = await db.payment.findUniqueOrThrow({ where: { id: paymentId }, include });
  const expected = identity(local, credential);
  if (providerId !== expected.providerId || !matchesSplitRefundIdentity(provider, expected)) {
    throw new SplitRefundError("Identidade remota do estorno divergente.");
  }

  if (local.status === "REFUNDED") {
    assertAlreadyRefunded(local);
    // Nao reverte estado financeiro nem cria outro ajuste em uma notificacao antiga.
    return { recognized: false, refunded: true, reconciliationRequired:
      record(provider).status !== "refunded" ||
      cents(record(provider).transaction_amount_refunded) !== local.amountInCents };
  }

  if (!hasReservation(local) || local.status !== "APPROVED" ||
      record(provider).status !== "refunded") {
    return { recognized: false, refunded: false, reconciliationRequired: true };
  }

  let history: unknown;
  try {
    history = await readSplitRefundHistory(credential, providerId, provider);
  } catch {
    await markReview(paymentId, providerId, credential, "Historico do estorno Split ainda indisponivel.");
    return { recognized: false, refunded: false, reconciliationRequired: true };
  }

  const evidence = readConfirmedSplitFullRefund(provider, history, expected);
  if (!evidence) {
    await markReview(paymentId, providerId, credential, "Estorno Split sem comprovacao integral exata do principal.");
    console.warn(`[Split ${credential.environment}] Estorno exige revisao do valor ou historico.`);
    return { recognized: false, refunded: false, reconciliationRequired: true };
  }

  const refunded = await serializable(async tx => {
    const current = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, include });
    const currentIdentity = identity(current, credential);
    const confirmed = readConfirmedSplitFullRefund(provider, history, currentIdentity);
    if (currentIdentity.providerId !== providerId || !confirmed ||
        confirmed.id !== evidence.id || confirmed.amountInCents !== evidence.amountInCents) {
      throw new SplitRefundError("Confirmacao financeira divergente.");
    }

    // Outra transacao pode ter concluido o estorno enquanto esperavamos a API.
    if (current.status === "REFUNDED") {
      assertAlreadyRefunded(current, confirmed);
      return true;
    }

    if (!hasReservation(current) || current.status !== "APPROVED" ||
        current.refundedAt || current.refundIdempotencyKey !== local.refundIdempotencyKey ||
        current.refundRequestedAt?.getTime() !== local.refundRequestedAt?.getTime() ||
        (current.providerResponseAt && current.providerResponseAt > observedAt)) {
      return false;
    }
    if (await tx.payment.count({ where: { orderId: current.orderId } }) !== 1) {
      throw new SplitRefundError("Historico de pagamentos exige revisao.");
    }

    const commission = assertCleanCommission(current);
    const now = new Date();
    // Identificador de reembolso globalmente unico, distinto do ID da cobranca.
    await tx.paymentRefund.create({
      data: {
        paymentId: current.id,
        providerPaymentId: providerId,
        providerRefundId: confirmed.id,
        amountInCents: confirmed.amountInCents,
        classificationStatus: "RESOLVED_BY_FULL_REFUND",
        classificationReason: "Estorno integral Split confirmado pela API.",
        classifiedAt: now,
      },
    });

    if (commission && commission.amountInCents > 0) {
      await tx.commissionAdjustment.create({
        data: {
          commissionId: commission.id,
          type: "REFUND",
          amountInCents: -commission.amountInCents,
          reason: "Reversao contabil do estorno integral Split confirmado.",
          externalReference: confirmed.id,
          idempotencyKey: reversalKey(current.id),
        },
      });
    }

    const updatedOrder = await tx.order.updateMany({
      where: { id: current.orderId, restaurantId: credential.restaurantId,
        status: "REFUND_PENDING", paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT" },
      data: { status: "CANCELED", canceledAt: now },
    });
    const updatedPayment = await tx.payment.updateMany({
      where: { id: current.id, providerPaymentId: providerId, status: "APPROVED",
        refundedAt: null, refundIdempotencyKey: current.refundIdempotencyKey,
        splitEnvironment: credential.environment,
        splitConnectionId: credential.connectionId,
        splitApplicationId: credential.applicationId,
        splitSellerUserId: credential.sellerUserId },
      data: {
        status: "REFUNDED",
        refundedAt: now,
        providerStatus: "refunded",
        providerStatusDetail: typeof record(provider).status_detail === "string" &&
          /^[a-z0-9_]{1,128}$/.test(String(record(provider).status_detail))
          ? String(record(provider).status_detail) : null,
        providerResponseAt: observedAt,
        refundReviewRequired: false,
        refundReviewReason: null,
        pixQrCode: null,
        pixQrCodeBase64: null,
        pixTicketUrl: null,
      },
    });
    if (updatedOrder.count !== 1 || updatedPayment.count !== 1) {
      throw new SplitRefundError("Conflito ao finalizar estorno Split.");
    }
    // Reserva e historico permanecem; nao ha repasse manual nem notificacao
    // automatica nesta primeira fase de homologacao.
    return true;
  });

  console.info(`[Split ${credential.environment}] Estorno integral conciliado:`, {
    refunded, amountInCents: evidence.amountInCents,
  });
  return { recognized: false, refunded, reconciliationRequired: !refunded };
}

async function consult(
  local: LocalPayment,
  credential: Credential,
) {
  const expected = identity(local, credential);
  const observedAt = new Date();
  let provider: unknown;
  try {
    provider = await providerRequest(credential, expected.providerId, "payment");
  } catch {
    return { refunded: false };
  }
  if (!matchesSplitRefundIdentity(provider, expected)) {
    await markReview(local.id, expected.providerId, credential, "Identidade do pagamento divergente.");
    return { refunded: false };
  }
  if (record(provider).status !== "refunded") {
    const p = record(provider);
    if (p.status !== "approved" || cents(p.transaction_amount_refunded) !== 0) {
      await markReview(local.id, expected.providerId, credential,
        "Estorno Split parcial, divergente ou ainda nao comprovado.");
    }
    return { refunded: false };
  }
  return reconcileObservedSplitFullRefund(local.id, expected.providerId, credential, provider, observedAt);
}

export async function requestSplitOrderRefund(
  orderId: number,
  restaurantId: string,
  reason: string,
): Promise<{ refunded: boolean }> {
  const config = refundRuntime();
  if (!Number.isSafeInteger(orderId) || orderId <= 0 ||
      reason.trim().length < 3 || reason.trim().length > 500) {
    throw new SplitRefundError("Dados do estorno invalidos.", 400);
  }

  const credential = await getSplitSellerCredential(restaurantId, config.environment);
  const payments = await db.payment.findMany({
    where: { orderId, order: { restaurantId } }, include, take: 2,
  });
  if (payments.length !== 1) {
    throw new SplitRefundError("Pedido sem um unico pagamento conciliado.");
  }

  const local = payments[0];
  const expected = identity(local, credential);
  const next = action(local);
  if (next === "ALREADY_REFUNDED") {
    assertAlreadyRefunded(local);
    return { refunded: true };
  }
  if (next === "CONSULT") {
    // Mesmo se a chamada anterior falhou, consultar apenas. Nao reenviar POST.
    return consult(local, credential);
  }
  if (next !== "RESERVE") throw new SplitRefundError("Pedido indisponivel para estorno Split.");
  requireRefundEnabled(credential);
  assertCleanCommission(local);

  const observedAt = new Date();
  const provider = await providerRequest(credential, expected.providerId, "payment");
  if (!matchesSplitRefundIdentity(provider, expected)) {
    throw new SplitRefundError("Identidade do pagamento remoto divergente.");
  }
  const history = await readSplitRefundHistory(credential, expected.providerId, provider);
  if (!canRequestSplitFullRefund(provider, history, expected)) {
    throw new SplitRefundError("Pagamento ou historico remoto exige revisao. Nenhum estorno enviado.");
  }

  const reservation = await serializable(async tx => {
    const list = await tx.payment.findMany({
      where: { orderId, order: { restaurantId } }, include, take: 2,
    });
    const current = list[0];
    if (list.length !== 1 || !current || current.id !== local.id) {
      throw new SplitRefundError("Vinculo financeiro alterado.");
    }
    const fresh = identity(current, credential);
    if (fresh.providerId !== expected.providerId ||
        !canRequestSplitFullRefund(provider, history, fresh)) {
      throw new SplitRefundError("Reserva de estorno divergente.");
    }
    const currentAction = action(current);
    if (currentAction === "ALREADY_REFUNDED") {
      assertAlreadyRefunded(current);
      return { state: "ALREADY_REFUNDED" as const, payment: current };
    }
    if (currentAction === "CONSULT") return { state: "CONSULT" as const, payment: current };
    if (currentAction !== "RESERVE" ||
        (current.providerResponseAt && current.providerResponseAt > observedAt)) {
      throw new SplitRefundError("Pagamento alterado. Consulte antes de estornar.");
    }
    requireRefundEnabled(credential);
    assertCleanCommission(current);
    const key = randomUUID();
    const now = new Date();
    const orderChanged = await tx.order.updateMany({
      where: { id: orderId, restaurantId, status: current.order.status,
        paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT" },
      data: { status: "REFUND_PENDING", cancelReason: reason.trim() },
    });
    const paymentChanged = await tx.payment.updateMany({
      where: { id: current.id, status: "APPROVED", providerPaymentId: fresh.providerId,
        refundRequestedAt: null, refundIdempotencyKey: null, refundedAt: null,
        splitEnvironment: credential.environment,
        splitConnectionId: credential.connectionId,
        splitApplicationId: credential.applicationId,
        splitSellerUserId: credential.sellerUserId,
        refundReviewRequired: false },
      data: { refundRequestedAt: now, refundIdempotencyKey: key },
    });
    if (orderChanged.count !== 1 || paymentChanged.count !== 1) {
      throw new SplitRefundError("Conflito na reserva de estorno.");
    }
    return {
      state: "FIRST_REQUEST" as const,
      payment: await tx.payment.findUniqueOrThrow({ where: { id: current.id }, include }),
    };
  });

  if (reservation.state === "ALREADY_REFUNDED") return { refunded: true };
  if (reservation.state === "CONSULT") return consult(reservation.payment, credential);

  const reserved = reservation.payment;
  const key = reserved.refundIdempotencyKey;
  if (!key || !hasReservation(reserved)) {
    throw new SplitRefundError("Reserva de estorno inconsistente.");
  }

  // Somente o operador que criou a reserva emite POST com sua chave persistida.
  // Em erro de rede ou resposta perdida, nao emitir novo POST automaticamente.
  try {
    await providerRequest(credential, expected.providerId, "refund", key);
  } catch {
    await markReview(reserved.id, expected.providerId, credential, "Solicitacao de estorno ainda nao confirmada.");
    console.warn(`[Split ${credential.environment}] Estorno aguardando consulta; POST nao sera repetido.`);
  }

  return consult(reserved, credential);
}
