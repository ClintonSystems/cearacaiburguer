import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateOrderPricing,
} from "../../src/lib/product-pricing.ts";

const settings = {
  commissionEnabled: true,
  commissionRateBps: 1500,
};

test("Pedido com três unidades de R$ 15,50", () => {
  const result = calculateOrderPricing([
    {
      productId: "produto-a",
      quantity: 3,
      basePriceInCents: 1550,
    },
  ], settings);

  assert.equal(result.baseSubtotalInCents, 4650);
  assert.equal(result.commissionAmountInCents, 699);
  assert.equal(result.subtotalInCents, 5349);

  assert.equal(result.orderProducts[0].price, 17.83);
  assert.equal(result.orderProducts[0].commissionInCents, 233);
});

test("Pedido com produtos diferentes", () => {
  const result = calculateOrderPricing([
    {
      productId: "produto-a",
      quantity: 3,
      basePriceInCents: 1550,
    },
    {
      productId: "produto-b",
      quantity: 2,
      basePriceInCents: 2000,
    },
  ], settings);

  assert.equal(result.baseSubtotalInCents, 8650);
  assert.equal(result.commissionAmountInCents, 1299);
  assert.equal(result.subtotalInCents, 9949);
});

test("Comissão intermediária de 12,5%", () => {
  const result = calculateOrderPricing([
    {
      productId: "produto-a",
      quantity: 1,
      basePriceInCents: 4000,
    },
  ], {
    commissionEnabled: true,
    commissionRateBps: 1250,
  });

  assert.equal(result.commissionAmountInCents, 500);
  assert.equal(result.subtotalInCents, 4500);
});

test("Pedido sem comissão", () => {
  const result = calculateOrderPricing([
    {
      productId: "produto-a",
      quantity: 2,
      basePriceInCents: 2000,
    },
  ], {
    commissionEnabled: false,
    commissionRateBps: 1500,
  });

  assert.equal(result.subtotalInCents, 4000);
  assert.equal(result.commissionAmountInCents, 0);
  assert.equal(result.orderProducts[0].commissionRateBps, 0);
});

test("Quantidade inválida", () => {
  for (const quantity of [0, -1, 101, 1.5]) {
    assert.throws(() =>
      calculateOrderPricing([
        {
          productId: "produto-a",
          quantity,
          basePriceInCents: 2000,
        },
      ], settings)
    );
  }
});

test("Carrinho vazio", () => {
  assert.throws(() => calculateOrderPricing([], settings));
});

test("Pedido acima do limite financeiro", () => {
  assert.throws(() =>
    calculateOrderPricing([
      {
        productId: "produto-a",
        quantity: 100,
        basePriceInCents: 100000000,
      },
    ], settings)
  );
});

test("Alteração de comissão preserva cálculo anterior", () => {
  const products = [{
    productId: "produto-a",
    quantity: 1,
    basePriceInCents: 4000,
  }];

  const previous = calculateOrderPricing(products, {
    commissionEnabled: true,
    commissionRateBps: 1000,
  });

  const current = calculateOrderPricing(products, settings);

  assert.equal(previous.subtotalInCents, 4400);
  assert.equal(previous.commissionAmountInCents, 400);
  assert.equal(current.subtotalInCents, 4600);
  assert.equal(current.commissionAmountInCents, 600);
});
