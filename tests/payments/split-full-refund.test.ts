import assert from "node:assert/strict";
import test from "node:test";

import {
  canRequestSplitFullRefund,
  matchesSplitRefundIdentity,
  readConfirmedSplitFullRefund,
  readSplitRefundHistoryFallback,
  splitFullRefundAction,
  type SplitRefundIdentity,
} from "../../src/lib/mercado-pago-split-refund-validation";

const expected: SplitRefundIdentity = {
  environment: "TEST",
  paymentId: "local-payment",
  providerId: "123456789",
  sellerUserId: "7654321",
  amountInCents: 1680,
  feeInCents: 180,
  method: "CARD",
  requestPayload: {
    payment_type_id: "credit_card",
    payment_method_id: "master",
    installments: 2,
  },
};

const approved = {
  id: 123456789,
  external_reference: expected.paymentId,
  collector_id: 7654321,
  live_mode: false,
  currency_id: "BRL",
  transaction_amount: 16.8,
  transaction_amount_refunded: 0,
  status: "approved",
  status_detail: "accredited",
  payment_method_id: "master",
  payment_type_id: "credit_card",
  installments: 2,
  transaction_details: { total_paid_amount: 18.42 },
  fee_details: [{ type: "application_fee", amount: 1.8 }],
  charges_details: [
    { name: "financing_transfer", type: "fee",
      accounts: { from: "payer", to: "collector" },
      amounts: { original: 1.62, refunded: 0 } },
    { name: "financing_fee", type: "fee",
      accounts: { from: "collector", to: "mp" },
      amounts: { original: 1.62, refunded: 0 } },
  ],
  refunds: [],
};

const refunded = {
  ...approved,
  status: "refunded",
  status_detail: "refunded",
  transaction_amount_refunded: 16.8,
};

const refund = {
  id: 900123,
  payment_id: 123456789,
  amount: 16.8,
  status: "approved",
  adjustment_amount: 0,
};

test("estorno elegivel com parcelamento comprovado", () => {
  assert.equal(canRequestSplitFullRefund(approved, [], expected), true);
});

test("pagamento remoto e reserva financeira consistentes", () => {
  assert.equal(matchesSplitRefundIdentity(approved, expected), true);
});

for (const [name, changes] of [
  ["ambiente produtivo", { live_mode: true }],
  ["ambiente nao informado", { live_mode: null }],
  ["vendedor errado", { collector_id: 99 }],
  ["id de pagamento errado", { id: 99 }],
  ["referencia local errada", { external_reference: "outro" }],
  ["moeda errada", { currency_id: "USD" }],
  ["principal errado", { transaction_amount: 10 }],
  ["bandeira errada", { payment_method_id: "visa" }],
  ["tipo de cartao errado", { payment_type_id: "debit_card" }],
  ["parcelas divergentes", { installments: 3 }],
] as const) {
  test("rejeita " + name, () => {
    assert.equal(matchesSplitRefundIdentity({ ...approved, ...changes }, expected), false);
    assert.equal(canRequestSplitFullRefund({ ...approved, ...changes }, [], expected), false);
    assert.equal(readConfirmedSplitFullRefund({ ...refunded, ...changes }, [refund], expected), null);
  });
}

test("comissao divergente impede envio", () => {
  assert.equal(canRequestSplitFullRefund({ ...approved, fee_details: [{ type: "application_fee", amount: 1 }] }, [], expected), false);
});

test("valor pago divergente impede envio", () => {
  assert.equal(canRequestSplitFullRefund({ ...approved, transaction_details: { total_paid_amount: 20 } }, [], expected), false);
});

test("pagamento ja parcialmente devolvido impede novo POST", () => {
  assert.equal(canRequestSplitFullRefund({ ...approved, status_detail: "partially_refunded", transaction_amount_refunded: 1 }, [], expected), false);
});

test("historico previo impede POST integral nesta fase", () => {
  assert.equal(canRequestSplitFullRefund(approved, [refund], expected), false);
});

test("historico ausente ou malformado nao comprova elegibilidade", () => {
  assert.equal(canRequestSplitFullRefund(approved, null, expected), false);
  assert.equal(canRequestSplitFullRefund(approved, {}, expected), false);
});

test("status aprovado do pagamento nao confirma estorno", () => {
  assert.equal(readConfirmedSplitFullRefund(approved, [refund], expected), null);
});

test("confirma estorno integral por historico aprovado e valor exato", () => {
  assert.deepEqual(readConfirmedSplitFullRefund(refunded, [refund], expected), { id: "900123", amountInCents: 1680 });
});

test("aceita historico unitario com todos os campos comprovados", () => {
  assert.deepEqual(readConfirmedSplitFullRefund(refunded, refund, expected), { id: "900123", amountInCents: 1680 });
});

test("nao presumir devolucao de juros quando principal diverge", () => {
  assert.equal(readConfirmedSplitFullRefund({ ...refunded, transaction_amount_refunded: 18.42 }, [{ ...refund, amount: 18.42 }], expected), null);
});

test("nao confirma reembolso parcial", () => {
  assert.equal(readConfirmedSplitFullRefund({ ...refunded, transaction_amount_refunded: 4 }, [{ ...refund, amount: 4 }], expected), null);
});

test("nao confirma historico com reembolsos multiplos nesta fase", () => {
  assert.equal(readConfirmedSplitFullRefund(refunded, [refund, refund], expected), null);
});

test("historico vazio impede finalizacao", () => {
  assert.equal(readConfirmedSplitFullRefund(refunded, [], expected), null);
});

for (const [name, changes] of [
  ["ID inexistente", { id: null }],
  ["ID numerico inseguro", { id: Number.MAX_SAFE_INTEGER + 1 }],
  ["pagamento errado no historico", { payment_id: 1234 }],
  ["reembolso em analise", { status: "in_process" }],
  ["reembolso rejeitado", { status: "rejected" }],
  ["valor devolvido errado", { amount: 1 }],
  ["valor de ajuste diferente de zero", { adjustment_amount: 0.17 }],
] as const) {
  test("historico rejeita " + name, () => {
    assert.equal(readConfirmedSplitFullRefund(refunded, [{ ...refund, ...changes }], expected), null);
  });
}

const initial = {
  paymentStatus: "APPROVED",
  orderStatus: "PAYMENT_CONFIRMED",
  hasRefundKey: false, hasRefundRequest: false, hasRefundedAt: false,
  hasReview: false, hasPreviousRefunds: false,
};

test("primeira solicitacao permite reservar", () => {
  assert.equal(splitFullRefundAction(initial), "RESERVE");
});

test("segundo operador consulta em vez de enviar nova solicitacao", () => {
  assert.equal(splitFullRefundAction({ ...initial, orderStatus: "REFUND_PENDING", hasRefundKey: true, hasRefundRequest: true }), "CONSULT");
});

test("solicitacao pendente com revisao permite somente consulta", () => {
  assert.equal(splitFullRefundAction({ ...initial, orderStatus: "REFUND_PENDING", hasRefundKey: true, hasRefundRequest: true, hasReview: true }), "CONSULT");
});

test("reserva incompleta bloqueia solicitacao", () => {
  assert.equal(splitFullRefundAction({ ...initial, hasRefundKey: true }), "BLOCK");
});

test("pedido entregue nao pode ser cancelado por esta operacao", () => {
  assert.equal(splitFullRefundAction({ ...initial, orderStatus: "FINISHED" }), "BLOCK");
});

test("pagamento pendente nao pode receber estorno integral", () => {
  assert.equal(splitFullRefundAction({ ...initial, paymentStatus: "PENDING" }), "BLOCK");
});

test("pagamento com estorno parcial exige revisao", () => {
  assert.equal(splitFullRefundAction({ ...initial, paymentStatus: "PARTIALLY_REFUNDED", hasPreviousRefunds: true }), "BLOCK");
});

test("revisao financeira impede novo estorno", () => {
  assert.equal(splitFullRefundAction({ ...initial, hasReview: true }), "BLOCK");
});

test("estorno integral ja confirmado e idempotente", () => {
  assert.equal(splitFullRefundAction({ ...initial, paymentStatus: "REFUNDED", orderStatus: "CANCELED", hasRefundKey: true, hasRefundRequest: true, hasRefundedAt: true, hasPreviousRefunds: true }), "ALREADY_REFUNDED");
});

test("405 permite lista vazia explicita no pagamento TEST", () => {
  const history = readSplitRefundHistoryFallback(approved, 405, "TEST");
  assert.deepEqual(history, []);
  assert.equal(canRequestSplitFullRefund(approved, history, expected), true);
});

test("405 com lista ausente, nula ou malformada continua bloqueado", () => {
  for (const refunds of [undefined, null, {}, "[]"]) {
    assert.equal(readSplitRefundHistoryFallback({ ...approved, refunds }, 405, "TEST"), null);
  }
});

test("outros erros HTTP nao permitem alternativa", () => {
  for (const status of [undefined, 400, 401, 403, 404, 429, 500, 503]) {
    assert.equal(readSplitRefundHistoryFallback(approved, status, "TEST"), null);
  }
});

test("405 nao permite alternativa em producao ou ambiente desconhecido", () => {
  for (const live_mode of [undefined, null, true, "false"]) {
    assert.equal(readSplitRefundHistoryFallback({ ...approved, live_mode }, 405, "TEST"), null);
  }
});

test("405 nao esconde devolucao anterior", () => {
  const provider = { ...approved, refunds: [refund] };
  const history = readSplitRefundHistoryFallback(provider, 405, "TEST");
  assert.equal(canRequestSplitFullRefund(provider, history, expected), false);
  assert.equal(canRequestSplitFullRefund({ ...approved, transaction_amount_refunded: 1 },
    readSplitRefundHistoryFallback(approved, 405, "TEST"), expected), false);
});

test("405 confirma somente reembolso com evidencia completa no GET", () => {
  const provider = { ...refunded, refunds: [refund] };
  const history = readSplitRefundHistoryFallback(provider, 405, "TEST");
  assert.deepEqual(readConfirmedSplitFullRefund(provider, history, expected),
    { id: "900123", amountInCents: 1680 });
});

test("405 nao confirma estorno com id, valor ou status divergente", () => {
  for (const changed of [
    { ...refund, payment_id: 9 }, { ...refund, amount: 16.79 },
    { ...refund, status: "in_process" }, { ...refund, id: null },
    { id: refund.id },
  ]) {
    const provider = { ...refunded, refunds: [changed] };
    const history = readSplitRefundHistoryFallback(provider, 405, "TEST");
    assert.equal(readConfirmedSplitFullRefund(provider, history, expected), null);
  }
});

const expectedProduction: SplitRefundIdentity = {
  ...expected, environment: "PRODUCTION",
  requestPayload: {
    ...(expected.requestPayload as Record<string, unknown>),
    external_reference: expected.paymentId,
    transaction_amount: 16.8,
    application_fee: 1.8,
  },
};
const liveApproved = { ...approved, live_mode: true };
const liveRefunded = { ...refunded, live_mode: true, refunds: [refund] };

test("estorno produtivo exige ambiente real e historico consultado", () => {
  assert.equal(canRequestSplitFullRefund(liveApproved, [], expectedProduction), true);
  assert.equal(canRequestSplitFullRefund(approved, [], expectedProduction), false);
  assert.equal(canRequestSplitFullRefund(liveApproved, [], expected), false);
  assert.deepEqual(readConfirmedSplitFullRefund(liveRefunded, [refund], expectedProduction),
    {id: "900123", amountInCents: 1680});
  assert.equal(readConfirmedSplitFullRefund(refunded, [refund], expectedProduction), null);
});

test("estorno produtivo bloqueia ambiente nao comprovado e divergencias de identidade", () => {
  for (const changes of [
    {live_mode: undefined}, {live_mode: "true"}, {collector_id: 9},
    {external_reference: "other"}, {id: 9}, {currency_id: "USD"},
    {transaction_amount: 16.79}, {installments: 1},
  ]) {
    assert.equal(canRequestSplitFullRefund({...liveApproved, ...changes}, [], expectedProduction), false);
    assert.equal(readConfirmedSplitFullRefund({...liveRefunded, ...changes}, [refund], expectedProduction), null);
  }
});

test("estorno produtivo parcial ou historico incompleto nao cancela pedido", () => {
  assert.equal(canRequestSplitFullRefund({...liveApproved, transaction_amount_refunded: 1}, [], expectedProduction), false);
  assert.equal(canRequestSplitFullRefund(liveApproved, null, expectedProduction), false);
  assert.equal(readConfirmedSplitFullRefund({...liveRefunded, transaction_amount_refunded: 10}, [refund], expectedProduction), null);
  assert.equal(readConfirmedSplitFullRefund(liveRefunded, [{...refund, amount: 10}], expectedProduction), null);
  assert.equal(readConfirmedSplitFullRefund(liveRefunded, [{...refund, status: "pending"}], expectedProduction), null);
});

test("405 nunca utiliza lista alternativa no ambiente produtivo", () => {
  assert.equal(readSplitRefundHistoryFallback(liveApproved, 405, "PRODUCTION"), null);
  assert.equal(readSplitRefundHistoryFallback(approved, 405, "PRODUCTION"), null);
  assert.equal(readSplitRefundHistoryFallback({...liveRefunded, refunds: [refund]}, 405, "PRODUCTION"), null);
});

test("estorno produtivo exige reserva financeira original coerente", () => {
  for (const requestPayload of [
    null,
    {...expectedProduction.requestPayload as Record<string, unknown>, external_reference: "other"},
    {...expectedProduction.requestPayload as Record<string, unknown>, transaction_amount: 16.79},
    {...expectedProduction.requestPayload as Record<string, unknown>, application_fee: 1.79},
  ]) {
    const wrong = {...expectedProduction, requestPayload};
    assert.equal(canRequestSplitFullRefund(liveApproved, [], wrong), false);
    assert.equal(readConfirmedSplitFullRefund(liveRefunded, [refund], wrong), null);
  }
});

test("estorno produtivo bloqueia fontes de historico contraditorias", () => {
  for (const refunds of [[], {}, [refund, refund], [{...refund, id: 9}],
    [{...refund, amount: 16.79}], [{...refund, payment_id: 9}], [{...refund, status: "pending"}]]) {
    assert.equal(readConfirmedSplitFullRefund({...liveRefunded, refunds}, [refund], expectedProduction), null);
  }
  assert.deepEqual(readConfirmedSplitFullRefund({...liveRefunded, refunds: undefined}, [refund], expectedProduction),
    {id: "900123", amountInCents: 1680});
});

test("estorno integral de Pix produtivo confirma o principal sem exigir dados de cartao", () => {
  const pix = {...expectedProduction, method: "PIX",
    requestPayload: {external_reference: expected.paymentId, transaction_amount: 16.8, application_fee: 1.8,
      payment_method_id: "pix", payment_type_id: "bank_transfer"}};
  const provider = {...liveApproved, payment_method_id: "pix", payment_type_id: "bank_transfer",
    transaction_details: {total_paid_amount: 16.8}, charges_details: []};
  assert.equal(canRequestSplitFullRefund(provider, [], pix), true);
  assert.deepEqual(readConfirmedSplitFullRefund({...provider, status: "refunded", status_detail: "refunded",
    transaction_amount_refunded: 16.8, refunds: [refund]}, [refund], pix),
    {id: "900123", amountInCents: 1680});
});
