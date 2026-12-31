import assert from "node:assert/strict";
import test from "node:test";

import { validateSplitPaidAmount } from "../../src/lib/mercado-pago-split-validation";

const charge = (
  name: string,
  from: string,
  to: string,
  original: unknown,
  refunded: unknown = 0,
) => ({
  name,
  type: "fee",
  accounts: { from, to },
  amounts: { original, refunded },
});
const processing = charge("processing_fee", "payer", "mp", 0.17);
const transfer = charge("financing_transfer", "payer", "collector", 6.48);
const financing = charge("financing_fee", "collector", "mp", 6.48);
function check(
  paid: unknown,
  charges: unknown = [],
  installments: unknown = 1,
  type = "credit_card",
  method: "PIX" | "CARD" = "CARD",
  expected = 6720,
) {
  return validateSplitPaidAmount(
    {
      transaction_details: { total_paid_amount: paid },
      charges_details: charges,
      installments,
      payment_type_id: type,
    },
    expected,
    method,
  );
}
const cases: [string, boolean, () => ReturnType<typeof check>][] = [
  ["cartao com valor exato", true, () => check(67.2)],
  ["tarifa comprovada do comprador", true, () => check(67.37, [processing])],
  ["acrescimo sem justificativa em 1x", false, () => check(67.37)],
  ["pagamento inferior", false, () => check(67)],
  ["tarifa diferente do acrescimo", false, () => check(67.38, [processing])],
  ["tarifas duplicadas", false, () => check(67.54, [processing, processing])],
  [
    "tarifa estornada",
    false,
    () => check(67.37, [charge("processing_fee", "payer", "mp", 0.17, 0.17)]),
  ],
  [
    "tarifa invalida",
    false,
    () => check(67.37, [charge("processing_fee", "payer", "mp", "x")]),
  ],
  [
    "tarifa do vendedor nao e acrescimo do comprador",
    false,
    () => check(67.37, [charge("processing_fee", "collector", "mp", 0.17)]),
  ],
  ["Pix exato", true, () => check(67.2, [], 1, "bank_transfer", "PIX")],
  [
    "Pix divergente",
    false,
    () => check(67.37, [processing], 1, "bank_transfer", "PIX"),
  ],
  ["debito exato", true, () => check(67.2, [], 1, "debit_card")],
  [
    "debito com acrescimo",
    false,
    () => check(67.37, [processing], 1, "debit_card"),
  ],
  ["parcelamento sem comprovacao rejeitado", false, () => check(73.68, [], 2)],
  ["parcelamento inferior", false, () => check(67, [], 2)],
  ["valor pago ausente", false, () => check(undefined)],
  [
    "parcelamento real observado em sandbox",
    true,
    () =>
      check(
        73.68,
        [
          transfer,
          financing,
          charge("mercadopago_fee", "collector", "mp", 2.01),
        ],
        2,
      ),
  ],
  ["parcelamento sem juros", true, () => check(67.2, [], 2)],
  [
    "financiamento sem transferencia",
    false,
    () => check(73.68, [financing], 2),
  ],
  [
    "transferencia sem tarifa correspondente",
    false,
    () => check(73.68, [transfer], 2),
  ],
  [
    "financiamento divergente",
    false,
    () =>
      check(
        73.68,
        [transfer, charge("financing_fee", "collector", "mp", 6.47)],
        2,
      ),
  ],
  [
    "transferencia duplicada",
    false,
    () => check(80.16, [transfer, transfer, financing], 2),
  ],
  [
    "financiamento duplicado",
    false,
    () => check(73.68, [transfer, financing, financing], 2),
  ],
  [
    "transferencia estornada",
    false,
    () =>
      check(
        73.68,
        [
          charge("financing_transfer", "payer", "collector", 6.48, 1),
          financing,
        ],
        2,
      ),
  ],
  [
    "financiamento estornado",
    false,
    () =>
      check(
        73.68,
        [transfer, charge("financing_fee", "collector", "mp", 6.48, 1)],
        2,
      ),
  ],
  [
    "financiamento e processamento combinados",
    true,
    () => check(73.85, [transfer, financing, processing], 2),
  ],
  [
    "nao soma financiamento duas vezes",
    false,
    () => check(80.16, [transfer, financing], 2),
  ],
  [
    "financiamento em 1x rejeitado",
    false,
    () => check(73.68, [transfer, financing], 1),
  ],
  [
    "parcelas fracionarias rejeitadas",
    false,
    () => check(73.68, [transfer, financing], 2.5),
  ],
  ["charges malformado", false, () => check(73.68, {}, 2)],
  ["valor invalido", false, () => check("abc")],
];
for (const [name, expected, run] of cases)
  test(name, () => assert.equal(run().paidMatches, expected));
test("valor esperado invalido", () =>
  assert.throws(() => check(0, [], 1, "credit_card", "CARD", 0)));
