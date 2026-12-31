import assert from "node:assert/strict";
import test from "node:test";

import {
  cents,
  validateSplitFee,
} from "../../src/lib/mercado-pago-split-validation";

test("deve confirmar application_fee na raiz", () => {
  const result = validateSplitFee(
    {
      application_fee: 3.6,
    },
    360,
  );

  assert.equal(result.feeConfirmed, true);
  assert.equal(result.reportedFee, 360);
  assert.equal(result.feeMismatch, false);
});

test("deve confirmar comissao em fee_details", () => {
  const result = validateSplitFee(
    {
      application_fee: null,
      fee_details: [
        {
          type: "application_fee",
          amount: 1.8,
        },
      ],
    },
    180,
  );

  assert.equal(result.feeConfirmed, true);
  assert.equal(result.reportedFee, 180);
});

test("deve aceitar fontes de comissao consistentes", () => {
  const result = validateSplitFee(
    {
      application_fee: 1.8,
      fee_details: [
        {
          type: "application_fee",
          amount: 1.8,
        },
      ],
    },
    180,
  );

  assert.equal(result.feeConfirmed, true);
  assert.equal(result.feeInvalid, false);
});

test("deve rejeitar comissao divergente", () => {
  const result = validateSplitFee(
    {
      application_fee: 1.2,
    },
    180,
  );

  assert.equal(result.feeConfirmed, false);
  assert.equal(result.feeMismatch, true);
});

test("deve rejeitar divergencia entre fontes", () => {
  const result = validateSplitFee(
    {
      application_fee: 1.8,
      fee_details: [
        {
          type: "application_fee",
          amount: 1.2,
        },
      ],
    },
    180,
  );

  assert.equal(result.feeInvalid, true);
  assert.equal(result.feeConfirmed, false);
});

test("deve rejeitar comissoes duplicadas", () => {
  const result = validateSplitFee(
    {
      fee_details: [
        {
          type: "application_fee",
          amount: 1.8,
        },
        {
          type: "application_fee",
          amount: 1.8,
        },
      ],
    },
    180,
  );

  assert.equal(result.feeInvalid, true);
  assert.equal(result.feeConfirmed, false);
});

test("deve preservar comissao nao informada no Pix pendente", () => {
  const result = validateSplitFee(
    {
      status: "pending",
      application_fee: null,
      fee_details: [],
    },
    360,
  );

  assert.equal(result.feeReported, false);
  assert.equal(result.feeMismatch, false);
  assert.equal(result.feeConfirmed, false);
});

test("nao deve confirmar comissao ausente em pagamento aprovado", () => {
  const result = validateSplitFee(
    {
      status: "approved",
      application_fee: null,
      fee_details: [],
    },
    360,
  );

  assert.equal(result.feeConfirmed, false);
});

test("deve aceitar pedido sem comissao", () => {
  const result = validateSplitFee(
    {
      application_fee: null,
      fee_details: [],
    },
    0,
  );

  assert.equal(result.feeConfirmed, true);
});

test("nao deve confundir tarifa do MP com comissao", () => {
  const result = validateSplitFee(
    {
      fee_details: [
        {
          type: "mercadopago_fee",
          amount: 3.6,
        },
      ],
    },
    360,
  );

  assert.equal(result.feeReported, false);
  assert.equal(result.feeConfirmed, false);
});

test("deve rejeitar valores de comissao invalidos", () => {
  for (const value of [-1, 1.234, "invalido", Infinity, NaN, {}]) {
    const result = validateSplitFee(
      {
        application_fee: value,
      },
      180,
    );

    assert.equal(result.feeInvalid, true);
    assert.equal(result.feeConfirmed, false);
  }
});

test("deve rejeitar fee_details malformado", () => {
  const result = validateSplitFee(
    {
      application_fee: 1.8,
      fee_details: {},
    },
    180,
  );

  assert.equal(result.feeInvalid, true);
  assert.equal(result.feeConfirmed, false);
});

test("deve rejeitar comissao esperada invalida", () => {
  for (const value of [-1, 1.5, Infinity, NaN]) {
    assert.throws(() => validateSplitFee({}, value));
  }
});

test("deve converter valores monetarios em centavos", () => {
  assert.equal(cents(33.6), 3360);
  assert.equal(cents("3.60"), 360);
  assert.equal(cents(1.8), 180);
  assert.equal(cents(0), 0);
  assert.equal(cents("15.99"), 1599);
});

test("deve rejeitar valores monetarios invalidos", () => {
  for (const value of [null, undefined, -1, 0.001, Infinity, NaN, "abc", {}]) {
    assert.equal(cents(value), null);
  }
});
