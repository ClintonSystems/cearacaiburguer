import { record } from "./mercado-pago-split-validation";

export function decideSplitPayment(input: {
  paymentStatus: string;
  orderStatus: string;
  method: string;
  status: string;
  detail: string | null;
  paid: number | null;
  refunded: number | null;
  paidMatches: boolean;
  feeConfirmed: boolean;
  feeMismatch: boolean;
  provider: unknown;
  submissionStartedAt: Date | null;
  expiresAt: Date | null;
  now: number;
}) {
  const approved = input.status === "approved" && input.detail === "accredited";
  if (input.paymentStatus === "APPROVED") {
    const refundReview = !approved || input.refunded !== 0;
    return { kind: "ALREADY_APPROVED" as const, refundReview,
      reconciliationRequired: refundReview || !input.feeConfirmed };
  }
  if (!["PENDING", "PROCESSING", "UNKNOWN"].includes(input.paymentStatus)) {
    return { kind: "IGNORE" as const };
  }
  if (input.orderStatus === "PENDING") {
    if (approved && input.paidMatches && input.refunded === 0 && input.feeConfirmed) {
      return { kind: "APPROVE" as const };
    }
    if (input.method === "PIX" && input.status === "pending" &&
        input.detail === "pending_waiting_transfer" && !input.feeMismatch) {
      const provider = record(input.provider);
      const qrData = record(record(provider.point_of_interaction).transaction_data);
      const qr = qrData.qr_code;
      const base64 = qrData.qr_code_base64;
      const expiration = typeof provider.date_of_expiration === "string"
        ? Date.parse(provider.date_of_expiration) : NaN;
      const deadline = Math.min(expiration,
        input.submissionStartedAt ? input.submissionStartedAt.getTime() + 35 * 60 * 1000 : NaN,
        input.expiresAt?.getTime() ?? Infinity);
      if (typeof qr === "string" && qr.length > 0 && qr.length <= 8192 &&
          Number.isFinite(deadline) && deadline > input.now) {
        return { kind: "PIX_PENDING" as const, qr,
          base64: typeof base64 === "string" && base64.length <= 500000 &&
            /^[A-Za-z0-9+/]+={0,2}$/.test(base64) ? base64 : null,
          expiresAt: new Date(deadline) };
      }
    }
    if (["rejected", "cancelled"].includes(input.status) && input.paid === 0 && input.refunded === 0) {
      return { kind: "TERMINAL" as const, status: input.status === "rejected" ? "REJECTED" as const : "CANCELED" as const };
    }
  }
  return { kind: "UNKNOWN" as const };
}
