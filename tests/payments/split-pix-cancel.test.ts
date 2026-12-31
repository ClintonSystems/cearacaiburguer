import assert from "node:assert/strict";
import test from "node:test";

import {
  classifySplitPixCancellation,
  decideLocalSplitPixCancellation,
  type SplitPixCancellationIdentity,
} from "../../src/lib/mercado-pago-split-pix-cancel-validation";

const expected: SplitPixCancellationIdentity = {
  environment: "TEST",
  paymentId: "local-pix",
  providerId: "123456789",
  sellerUserId: "987654321",
  amountInCents: 1680,
  feeInCents: 180,
};
const pending = {
  id: 123456789,
  collector_id: 987654321,
  external_reference: "local-pix",
  live_mode: false,
  currency_id: "BRL",
  payment_method_id: "pix",
  payment_type_id: "bank_transfer",
  transaction_amount: 16.8,
  transaction_amount_refunded: 0,
  transaction_details: {
    total_paid_amount: 0,
    net_received_amount: 0,
    overpaid_amount: 0,
    transaction_id: null,
  },
  date_approved: null,
  refunds: [],
  status: "pending",
  status_detail: "pending_waiting_transfer",
};
const canceled = { ...pending, status: "cancelled", status_detail: "by_collector" };

test("Pix pendente e identidade comprovada permitem PUT", () => {
  assert.equal(classifySplitPixCancellation(pending, expected), "PENDING");
});

test("cancelamento confirmado pelo coletor", () => {
  assert.equal(classifySplitPixCancellation(canceled, expected), "CANCELED");
});

test("cancelado pelo comprador ja esta terminal", () => {
  assert.equal(classifySplitPixCancellation({ ...canceled, status_detail: "by_payer" }, expected), "CANCELED");
});

test("Pix expirado remoto com zero recebido", () => {
  assert.equal(classifySplitPixCancellation({ ...canceled, status_detail: "expired" }, expected), "EXPIRED");
});

test("Pix rejeitado remoto sem recebimento", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, status: "rejected", status_detail: "bank_error" }, expected), "REJECTED");
});

for (const [name, change] of [
  ["producao", { live_mode: true }],
  ["ambiente ausente", { live_mode: undefined }],
  ["id remoto errado", { id: 12 }],
  ["id numerico inseguro", { id: Number.MAX_SAFE_INTEGER + 1 }],
  ["vendedor errado", { collector_id: 12 }],
  ["referencia de outro pedido", { external_reference: "other" }],
  ["moeda divergente", { currency_id: "USD" }],
  ["cartao em vez de Pix", { payment_method_id: "master", payment_type_id: "credit_card" }],
  ["principal divergente", { transaction_amount: 16.79 }],
] as const) {
  test("rejeita " + name, () => {
    assert.equal(classifySplitPixCancellation({ ...pending, ...change }, expected), "INVALID");
    assert.equal(classifySplitPixCancellation({ ...canceled, ...change }, expected), "INVALID");
  });
}

for (const [name, change] of [
  ["valor nominal sem comprovacao de liquido zero", { transaction_details: { total_paid_amount: 16.8 } }],
  ["valor nominal ausente", { transaction_details: {} }],
  ["valor nominal invalido", { transaction_details: { total_paid_amount: "erro" } }],
  ["valor reembolsado maior que zero", { transaction_amount_refunded: 1 }],
  ["valor reembolsado ausente", { transaction_amount_refunded: undefined }],
  ["historico ausente", { refunds: undefined }],
  ["historico malformado", { refunds: {} }],
  ["devolucao anterior", { refunds: [{ id: 1 }] }],
  ["data de aprovacao presente", { date_approved: "2026-12-30T00:00:00Z" }],
] as const) {
  test("nao autoriza PUT nem finaliza por " + name, () => {
    assert.equal(classifySplitPixCancellation({ ...pending, ...change }, expected), "UNCONFIRMED");
    assert.equal(classifySplitPixCancellation({ ...canceled, ...change }, expected), "UNCONFIRMED");
  });
}

test("comissao informada divergente impede PUT", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, application_fee: 2 }, expected), "UNCONFIRMED");
});

test("comissao informada consistente permite consulta", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, application_fee: 1.8 }, expected), "PENDING");
});

test("status pendente diferente de espera por transferencia bloqueado", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, status_detail: "pending_waiting_payment" }, expected), "UNCONFIRMED");
});

test("cancelamento sem detalhe comprovado nao finaliza", () => {
  assert.equal(classifySplitPixCancellation({ ...canceled, status_detail: null }, expected), "UNCONFIRMED");
});

test("pagamento aprovado durante cancelamento nao recebe PUT", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, status: "approved", status_detail: "accredited", transaction_details: { total_paid_amount: 16.8 } }, expected), "PAID");
});

test("reembolso ou contestacao nao sao cancelamento de Pix pendente", () => {
  for (const status of ["refunded", "charged_back", "in_mediation"]) {
    assert.equal(classifySplitPixCancellation({ ...pending, status }, expected), "PAID");
  }
});

test("status em processamento exige nova consulta", () => {
  assert.equal(classifySplitPixCancellation({ ...pending, status: "in_process" }, expected), "UNCONFIRMED");
});

const local = {
  orderStatus: "PENDING",
  paymentStatus: "PENDING",
  hasSubmission: false,
  hasProviderId: false,
  preSendClean: true,
};

test("pedido sem reserva pode cancelar localmente", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, paymentStatus: null }), "LOCAL");
});

test("reserva jamais enviada pode cancelar localmente", () => {
  assert.equal(decideLocalSplitPixCancellation(local), "LOCAL");
});

test("reserva suja sem envio comprovado bloqueada", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, preSendClean: false }), "BLOCK");
});

test("envio desconhecido exige recuperacao, nao cancela localmente", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, paymentStatus: "UNKNOWN", hasSubmission: true }), "RECOVER");
});

test("Pix com referencia e envio conciliados exige consulta remota", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, hasSubmission: true, hasProviderId: true }), "REMOTE");
});

test("Pix terminal apos webhook ainda permite confirmacao remota", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, orderStatus: "PAYMENT_FAILED", paymentStatus: "CANCELED", hasSubmission: true, hasProviderId: true }), "REMOTE");
});

test("pedido ja cancelado segue verificacao idempotente", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, orderStatus: "CANCELED" }), "ALREADY_CANCELED");
});

test("pagamento aprovado, devolvido ou contestado nunca e Pix nao pago", () => {
  for (const paymentStatus of ["APPROVED", "REFUNDED", "PARTIALLY_REFUNDED", "CHARGED_BACK"]) {
    assert.equal(decideLocalSplitPixCancellation({ ...local, paymentStatus }), "BLOCK");
  }
});

test("pedido pago, em producao, entregue ou com estorno pendente nao cancela como Pix", () => {
  for (const orderStatus of ["PAYMENT_CONFIRMED", "ACCEPTED", "IN_PREPARATION", "FINISHED", "REFUND_PENDING"]) {
    assert.equal(decideLocalSplitPixCancellation({ ...local, orderStatus }), "BLOCK");
  }
});

test("provider id sem reserva de envio nao cancela", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, hasProviderId: true }), "BLOCK");
});

test("reserva em processamento sem prova do envio nao cancela", () => {
  assert.equal(decideLocalSplitPixCancellation({ ...local, paymentStatus: "PROCESSING" }), "BLOCK");
});

test("Pix pendente com valor nominal documentado e liquido zero", () => {
  const details = { ...pending.transaction_details, total_paid_amount: 16.8 };
  assert.equal(classifySplitPixCancellation({ ...pending, transaction_details: details }, expected), "PENDING");
  assert.equal(classifySplitPixCancellation({ ...canceled, transaction_details: details }, expected), "CANCELED");
});

for (const [name, change] of [
  ["liquido positivo", { net_received_amount: 14.5 }],
  ["liquido ausente", { net_received_amount: undefined }],
  ["excedente positivo", { overpaid_amount: 0.1 }],
  ["excedente ausente", { overpaid_amount: null }],
  ["total nominal divergente", { total_paid_amount: 20 }],
  ["transacao identificada", { transaction_id: "remote-transaction" }],
] as const) {
  test("bloqueia mesmo sem aprovacao quando " + name, () => {
    const details = { ...pending.transaction_details, total_paid_amount: 16.8, ...change };
    assert.equal(classifySplitPixCancellation({ ...pending, transaction_details: details }, expected), "UNCONFIRMED");
    assert.equal(classifySplitPixCancellation({ ...canceled, transaction_details: details }, expected), "UNCONFIRMED");
  });
}

const liveExpected: SplitPixCancellationIdentity = {...expected, environment: "PRODUCTION"};
const livePending = {...pending, live_mode: true};
const liveCanceled = {...canceled, live_mode: true};

test("Pix produtivo pendente pode ser cancelado somente com identidade real", () => {
  assert.equal(classifySplitPixCancellation(livePending, liveExpected), "PENDING");
  assert.equal(classifySplitPixCancellation(liveCanceled, liveExpected), "CANCELED");
  assert.equal(classifySplitPixCancellation(pending, liveExpected), "INVALID");
  assert.equal(classifySplitPixCancellation(liveCanceled, expected), "INVALID");
});

test("Pix produtivo exige ambiente, vendedor, referencia, valor e moeda corretos", () => {
  for (const changes of [
    {live_mode: undefined}, {live_mode: "true"}, {collector_id: 9},
    {external_reference: "other"}, {id: 9}, {currency_id: "USD"},
    {transaction_amount: 16.79},
  ]) {
    assert.equal(classifySplitPixCancellation({...livePending, ...changes}, liveExpected), "INVALID");
    assert.equal(classifySplitPixCancellation({...liveCanceled, ...changes}, liveExpected), "INVALID");
  }
});

test("Pix produtivo pago ou com evidencia de recebimento nao admite cancelamento", () => {
  assert.equal(classifySplitPixCancellation({...livePending, status: "approved"}, liveExpected), "PAID");
  assert.equal(classifySplitPixCancellation({...liveCanceled, date_approved: "2026-12-31"}, liveExpected), "UNCONFIRMED");
  assert.equal(classifySplitPixCancellation({...liveCanceled, transaction_details: {...pending.transaction_details, net_received_amount: 1}}, liveExpected), "UNCONFIRMED");
  assert.equal(classifySplitPixCancellation({...liveCanceled, refunds: [{id: 9}]}, liveExpected), "UNCONFIRMED");
});

test("Pix produtivo sem dados necessarios continua em verificacao", () => {
  assert.equal(classifySplitPixCancellation({...livePending, transaction_details: {}}, liveExpected), "UNCONFIRMED");
  assert.equal(classifySplitPixCancellation({...liveCanceled, refunds: null}, liveExpected), "UNCONFIRMED");
});
