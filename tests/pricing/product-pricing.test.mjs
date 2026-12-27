import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateProductPricing,
  toPriceInCents,
} from "../../src/lib/product-pricing.ts";

test("Acréscimo de 10%", () => {
  assert.deepEqual(
    calculateProductPricing(4000, {
      commissionEnabled: true,
      commissionRateBps: 1000,
    }),
    {
      basePriceInCents: 4000,
      commissionInCents: 400,
      finalPriceInCents: 4400,
    },
  );
});

test("Acréscimo de 15%", () => {
  assert.deepEqual(
    calculateProductPricing(4000, {
      commissionEnabled: true,
      commissionRateBps: 1500,
    }),
    {
      basePriceInCents: 4000,
      commissionInCents: 600,
      finalPriceInCents: 4600,
    },
  );
});

test("Arredondamento financeiro", () => {
  const result = calculateProductPricing(1550, {
    commissionEnabled: true,
    commissionRateBps: 1500,
  });

  assert.equal(result.commissionInCents, 233);
  assert.equal(result.finalPriceInCents, 1783);
});

test("Comissão desabilitada", () => {
  const result = calculateProductPricing(4000, {
    commissionEnabled: false,
    commissionRateBps: 1500,
  });

  assert.equal(result.commissionInCents, 0);
  assert.equal(result.finalPriceInCents, 4000);
});

test("Percentuais fora dos limites", () => {
  for (const rate of [999, 1501, -100, 2000]) {
    assert.throws(() =>
      calculateProductPricing(4000, {
        commissionEnabled: true,
        commissionRateBps: rate,
      }),
    );
  }
});

test("Valores financeiros inválidos", () => {
  for (const price of [-1, NaN, Infinity, 10.5]) {
    assert.throws(() =>
      calculateProductPricing(price, {
        commissionEnabled: true,
        commissionRateBps: 1500,
      }),
    );
  }
});

test("Conversão para centavos", () => {
  assert.equal(toPriceInCents(39.90), 3990);
  assert.equal(toPriceInCents(15.50), 1550);
});

test("Pedido com várias unidades", () => {
  const price = calculateProductPricing(1550, {
    commissionEnabled: true,
    commissionRateBps: 1500,
  });

  const quantity = 3;

  assert.equal(price.basePriceInCents * quantity, 4650);
  assert.equal(price.commissionInCents * quantity, 699);
  assert.equal(price.finalPriceInCents * quantity, 5349);
});
