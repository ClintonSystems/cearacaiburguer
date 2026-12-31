import { matchesProviderEnvironment, type MercadoPagoEnvironment } from "./mercado-pago-oauth-environment";
import { cents, record, validateSplitFee } from "./mercado-pago-split-validation";

export type SplitPixCancellationIdentity = {
  environment: MercadoPagoEnvironment;
  paymentId: string;
  providerId: string;
  sellerUserId: string;
  amountInCents: number;
  feeInCents: number;
};

export type SplitPixCancellationState =
  | "INVALID" | "UNCONFIRMED" | "PAID" | "PENDING"
  | "CANCELED" | "EXPIRED" | "REJECTED";

function numericId(value: unknown): string | null {
  if (typeof value !== "string" &&
      !(typeof value === "number" && Number.isSafeInteger(value))) return null;
  const id = String(value);
  return /^[1-9]\d{0,31}$/.test(id) ? id : null;
}

/** Aceita exclusivamente a resposta de uma consulta autenticada de Payments. */
export function classifySplitPixCancellation(
  response: unknown,
  expected: SplitPixCancellationIdentity,
): SplitPixCancellationState {
  const p = record(response);
  if (
    numericId(p.id) !== expected.providerId ||
    numericId(p.collector_id) !== expected.sellerUserId ||
    p.external_reference !== expected.paymentId ||
    !matchesProviderEnvironment(p.live_mode, expected.environment) ||
    p.currency_id !== "BRL" ||
    p.payment_method_id !== "pix" ||
    p.payment_type_id !== "bank_transfer" ||
    !Number.isSafeInteger(expected.amountInCents) ||
    expected.amountInCents <= 0 ||
    !Number.isSafeInteger(expected.feeInCents) ||
    expected.feeInCents < 0 ||
    expected.feeInCents >= expected.amountInCents ||
    cents(p.transaction_amount) !== expected.amountInCents
  ) return "INVALID";

  if (["approved", "refunded", "charged_back", "in_mediation"].includes(String(p.status))) {
    return "PAID";
  }

  // Payments API pode informar o valor nominal em total_paid_amount
  // mesmo no Pix pending_waiting_transfer. Exigir zero liquido, zero
  // excedente, ausencia de aprovacao/transacao e zero devolucoes.
  // O status remoto continua determinante; nao presumir valores ausentes.
  const details = record(p.transaction_details);
  const nominal = cents(details.total_paid_amount);
  if (p.date_approved != null ||
      details.transaction_id != null ||
      (nominal !== 0 && nominal !== expected.amountInCents) ||
      cents(details.net_received_amount) !== 0 ||
      cents(details.overpaid_amount) !== 0 ||
      cents(p.transaction_amount_refunded) !== 0 ||
      !Array.isArray(p.refunds) ||
      p.refunds.length !== 0) return "UNCONFIRMED";

  if (p.status === "pending" && p.status_detail === "pending_waiting_transfer" &&
      !validateSplitFee(p, expected.feeInCents).feeMismatch) return "PENDING";

  if (p.status === "cancelled") {
    if (p.status_detail === "expired") return "EXPIRED";
    if (p.status_detail === "by_collector" || p.status_detail === "by_payer") return "CANCELED";
  }

  if (p.status === "rejected" && typeof p.status_detail === "string" &&
      /^[a-z0-9_]{1,128}$/.test(p.status_detail)) return "REJECTED";

  return "UNCONFIRMED";
}

export function decideLocalSplitPixCancellation(input: {
  orderStatus: string;
  paymentStatus: string | null;
  hasSubmission: boolean;
  hasProviderId: boolean;
  preSendClean: boolean;
}) {
  if (input.orderStatus === "CANCELED") return "ALREADY_CANCELED";
  if (input.orderStatus !== "PENDING" &&
      input.orderStatus !== "PAYMENT_FAILED") return "BLOCK";
  if (input.paymentStatus === null) {
    return input.orderStatus === "PENDING" ? "LOCAL" : "BLOCK";
  }
  if (!["PENDING", "PROCESSING", "UNKNOWN", "CANCELED", "EXPIRED", "REJECTED"]
      .includes(input.paymentStatus)) return "BLOCK";

  if (input.hasSubmission && input.hasProviderId) return "REMOTE";
  if (input.hasSubmission && !input.hasProviderId) {
    return ["PENDING", "PROCESSING", "UNKNOWN"].includes(input.paymentStatus)
      ? "RECOVER" : "BLOCK";
  }
  if (!input.hasSubmission && !input.hasProviderId && input.preSendClean &&
      input.paymentStatus === "PENDING" && input.orderStatus === "PENDING") return "LOCAL";
  return "BLOCK";
}
