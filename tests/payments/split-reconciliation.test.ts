import assert from "node:assert/strict";
import test from "node:test";

import { decideSplitPayment } from "../../src/lib/mercado-pago-split-decision";
import {
  cents,
  validateSplitFee,
  validateSplitPaidAmount,
} from "../../src/lib/mercado-pago-split-validation";

const now = Date.parse("2026-12-30T12:00:00Z");
const provider = {
  status: "approved",
  status_detail: "accredited",
  payment_type_id: "bank_transfer",
  application_fee: 3.6,
  transaction_details: { total_paid_amount: 33.6 },
  transaction_amount_refunded: 0,
};
function decide(
  overrides: Record<string, unknown> = {},
  local: Partial<Parameters<typeof decideSplitPayment>[0]> = {},
) {
  const p = { ...provider, ...overrides };
  const fee = validateSplitFee(p, 360);
  const amount = validateSplitPaidAmount(p, 3360, "PIX");
  return decideSplitPayment({
    paymentStatus: "PENDING",
    orderStatus: "PENDING",
    method: "PIX",
    status: p.status,
    detail: p.status_detail,
    paid: amount.paid,
    refunded: cents(p.transaction_amount_refunded),
    paidMatches: amount.paidMatches,
    feeConfirmed: fee.feeConfirmed,
    feeMismatch: fee.feeMismatch,
    provider: p,
    submissionStartedAt: new Date(now - 60000),
    expiresAt: null,
    now,
    ...local,
  });
}
const pending = {
  status: "pending",
  status_detail: "pending_waiting_transfer",
  application_fee: null,
  date_of_expiration: new Date(now + 60000).toISOString(),
  point_of_interaction: {
    transaction_data: { qr_code: "fixture-qr", qr_code_base64: "YWJj" },
  },
};
test("Pix aprovado", () => assert.equal(decide({}, {}).kind, "APPROVE"));
test("Pix pendente", () =>
  assert.equal(decide(pending, {}).kind, "PIX_PENDING"));
test("Pix expirado", () =>
  assert.equal(
    decide({ ...pending, date_of_expiration: new Date(now).toISOString() }, {})
      .kind,
    "UNKNOWN",
  ));
test("limite local expirado", () =>
  assert.equal(decide(pending, { expiresAt: new Date(now) }).kind, "UNKNOWN"));
test("QR ausente", () =>
  assert.equal(
    decide({ ...pending, point_of_interaction: {} }, {}).kind,
    "UNKNOWN",
  ));
test("comissao divergente", () =>
  assert.equal(decide({ application_fee: 1 }, {}).kind, "UNKNOWN"));
test("comissao ausente", () =>
  assert.equal(decide({ application_fee: null }, {}).kind, "UNKNOWN"));
test("valor divergente", () =>
  assert.equal(
    decide({ transaction_details: { total_paid_amount: 33.59 } }, {}).kind,
    "UNKNOWN",
  ));
test("estorno", () =>
  assert.equal(decide({ transaction_amount_refunded: 1 }, {}).kind, "UNKNOWN"));
test("pedido nao pendente", () =>
  assert.equal(
    decide({}, { orderStatus: "PAYMENT_CONFIRMED" }).kind,
    "UNKNOWN",
  ));
test("recuperacao UNKNOWN", () =>
  assert.equal(decide({}, { paymentStatus: "UNKNOWN" }).kind, "APPROVE"));
test("rejeitado", () =>
  assert.equal(
    decide(
      { status: "rejected", transaction_details: { total_paid_amount: 0 } },
      {},
    ).kind,
    "TERMINAL",
  ));
test("cancelado", () =>
  assert.equal(
    decide(
      { status: "cancelled", transaction_details: { total_paid_amount: 0 } },
      {},
    ).kind,
    "TERMINAL",
  ));
test("cancelado com cobranca", () =>
  assert.equal(decide({ status: "cancelled" }, {}).kind, "UNKNOWN"));
test("ja aprovado", () =>
  assert.equal(
    decide({}, { paymentStatus: "APPROVED" }).kind,
    "ALREADY_APPROVED",
  ));
test("estado terminal local", () =>
  assert.equal(decide({}, { paymentStatus: "CANCELED" }).kind, "IGNORE"));
test("estorno externo exige revisao", () => {
  const result = decide(
    { transaction_amount_refunded: 1 },
    { paymentStatus: "APPROVED" },
  );
  assert.equal(result.kind, "ALREADY_APPROVED");
  if (result.kind === "ALREADY_APPROVED")
    assert.equal(result.refundReview, true);
});
test("cancelamento confirmado retorna CANCELED", () => {
  const result = decide({
    status: "cancelled",
    transaction_details: { total_paid_amount: 0 },
  });
  assert.equal(result.kind, "TERMINAL");
  if (result.kind === "TERMINAL") assert.equal(result.status, "CANCELED");
});
