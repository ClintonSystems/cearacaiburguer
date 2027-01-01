import { isValidCardInstallments } from "./card-installments";
import { matchesProviderEnvironment, type MercadoPagoEnvironment } from "./mercado-pago-oauth-environment";
import { cents, record, validateSplitFee, validateSplitPaidAmount } from "./mercado-pago-split-validation";

export type SplitRefundIdentity = {
  environment: MercadoPagoEnvironment;
  paymentId: string;
  providerId: string;
  sellerUserId: string;
  amountInCents: number;
  feeInCents: number;
  method: string;
  requestPayload: unknown;
};

function numericId(value: unknown): string | null {
  if (typeof value !== "string" &&
      !(typeof value === "number" && Number.isSafeInteger(value))) return null;
  const id = String(value);
  return /^[1-9]\d{0,31}$/.test(id) ? id : null;
}

export function matchesSplitRefundIdentity(
  value: unknown,
  expected: SplitRefundIdentity,
): boolean {
  const p = record(value);
  const stored = record(expected.requestPayload);
  const methodMatches = expected.method === "PIX"
    ? p.payment_method_id === "pix" && p.payment_type_id === "bank_transfer"
    : expected.method === "CARD" &&
      (stored.payment_type_id === "credit_card" || stored.payment_type_id === "debit_card") &&
      p.payment_type_id === stored.payment_type_id &&
      p.payment_method_id === stored.payment_method_id &&
      p.installments === stored.installments &&
      isValidCardInstallments(stored.payment_type_id, stored.installments);

  // Em producao, a reserva criada pelo checkout tambem precisa provar
  // exatamente quais valores e referencia foram enviados originalmente.
  const frozenRequestMatches = expected.environment !== "PRODUCTION" ||
    (stored.external_reference === expected.paymentId &&
      cents(stored.transaction_amount) === expected.amountInCents &&
      cents(stored.application_fee) === expected.feeInCents &&
      (expected.method !== "PIX" ||
        (stored.payment_method_id === "pix" && stored.payment_type_id === "bank_transfer")));

  return (
    frozenRequestMatches &&
    numericId(p.id) === expected.providerId &&
    p.external_reference === expected.paymentId &&
    numericId(p.collector_id) === expected.sellerUserId &&
    matchesProviderEnvironment(p.live_mode, expected.environment) &&
    p.currency_id === "BRL" &&
    Number.isSafeInteger(expected.amountInCents) &&
    expected.amountInCents > 0 &&
    Number.isSafeInteger(expected.feeInCents) &&
    expected.feeInCents >= 0 &&
    expected.feeInCents < expected.amountInCents &&
    cents(p.transaction_amount) === expected.amountInCents &&
    methodMatches
  );
}

/**
 * Alternativa exclusiva para TEST quando a listagem dedicada responde 405.
 * A lista precisa existir explicitamente no GET autenticado do pagamento.
 * Os validadores abaixo continuam exigindo identidade, valores e status.
 */
export function readSplitRefundHistoryFallback(
  payment: unknown,
  httpStatus: number | undefined,
  environment: MercadoPagoEnvironment,
): unknown[] | null {
  const provider = record(payment);
  if (environment !== "TEST" || httpStatus !== 405 || provider.live_mode !== false ||
      !Array.isArray(provider.refunds)) return null;
  return provider.refunds;
}

// Esta fase permite somente um estorno integral sem devolucoes anteriores.
export function canRequestSplitFullRefund(
  provider: unknown,
  history: unknown,
  expected: SplitRefundIdentity,
): boolean {
  if (!matchesSplitRefundIdentity(provider, expected)) return false;
  const p = record(provider);
  if (p.status !== "approved" ||
      p.status_detail !== "accredited" ||
      cents(p.transaction_amount_refunded) !== 0 ||
      !Array.isArray(history) || history.length !== 0 ||
      (p.refunds != null && (!Array.isArray(p.refunds) || p.refunds.length !== 0))) {
    return false;
  }
  const method = expected.method;
  if (method !== "CARD" && method !== "PIX") return false;
  return validateSplitFee(provider, expected.feeInCents).feeConfirmed &&
    validateSplitPaidAmount(provider, expected.amountInCents, method).paidMatches;
}

export function readConfirmedSplitFullRefund(
  provider: unknown,
  history: unknown,
  expected: SplitRefundIdentity,
): { id: string; amountInCents: number } | null {
  if (!matchesSplitRefundIdentity(provider, expected)) return null;
  const p = record(provider);
  // Nao presumir que juros/tarifas do comprador foram devolvidos. Um principal
  // divergente ou composicao de varios reembolsos exige revisao nesta fase.
  if (p.status !== "refunded" ||
      cents(p.transaction_amount_refunded) !== expected.amountInCents) return null;

  // A rota de historico retorna uma lista; aceita tambem o objeto unitario
  // documentado, mas nunca um objeto sem os campos de identificacao.
  const list = Array.isArray(history) ? history : [history];
  if (list.length !== 1) return null;
  const item = record(list[0]);
  const id = numericId(item.id);
  if (!id ||
      numericId(item.payment_id) !== expected.providerId ||
      item.status !== "approved" ||
      (item.adjustment_amount != null && cents(item.adjustment_amount) !== 0) ||
      cents(item.amount) !== expected.amountInCents) return null;

  // Quando o pagamento produtivo tambem relata seus reembolsos, nao
  // finalize com fontes contraditorias. A consulta dedicada continua
  // obrigatoria para producao; campos opcionais do resumo nao a substituem.
  if (expected.environment === "PRODUCTION" && p.refunds != null) {
    if (!Array.isArray(p.refunds) || p.refunds.length !== 1) return null;
    const embedded = record(p.refunds[0]);
    if (numericId(embedded.id) !== id ||
        cents(embedded.amount) !== expected.amountInCents ||
        (embedded.payment_id != null && numericId(embedded.payment_id) !== expected.providerId) ||
        (embedded.status != null && embedded.status !== "approved")) return null;
  }

  return { id, amountInCents: expected.amountInCents };
}

export function splitFullRefundAction(input: {
  paymentStatus: string;
  orderStatus: string;
  hasRefundKey: boolean;
  hasRefundRequest: boolean;
  hasRefundedAt: boolean;
  hasReview: boolean;
  hasPreviousRefunds: boolean;
}) {
  if (input.hasRefundKey !== input.hasRefundRequest) return "BLOCK";
  if (input.paymentStatus === "REFUNDED" && input.orderStatus === "CANCELED" &&
      input.hasRefundedAt && input.hasRefundKey) return "ALREADY_REFUNDED";
  if (input.paymentStatus !== "APPROVED" || input.hasRefundedAt ||
      input.hasPreviousRefunds) return "BLOCK";
  if (input.orderStatus === "REFUND_PENDING") {
    return input.hasRefundKey ? "CONSULT" : "BLOCK";
  }
  if (input.hasReview || input.hasRefundKey ||
      !["PAYMENT_CONFIRMED", "ACCEPTED", "IN_PREPARATION"].includes(input.orderStatus)) return "BLOCK";
  return "RESERVE";
}
