import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { Prisma } from "@prisma/client";

import { configurePaymentTestEnvironment } from "./test-environment";

// Configura o ambiente antes de importar o Prisma
// ou o serviço de reserva de pagamentos.

configurePaymentTestEnvironment();

const runId = randomUUID();
const fixtureMarker = `PAYMENT_TEST_${runId}`;

const createdOrderIds: number[] = [];

let db: typeof import("../../src/lib/prisma").db;

let reservePayment: typeof import("../../src/lib/payment-reservation").reservePayment;

let restaurantId: string;
let restaurantSlug: string;
let productId: string;

// Preparação do ambiente.

before(async () => {
  const prismaModule = await import("../../src/lib/prisma");

  db = prismaModule.db;

  const paymentModule = await import("../../src/lib/payment-reservation");

  reservePayment = paymentModule.reservePayment;

  const restaurant = await db.restaurant.findFirst({
    select: {
      id: true,
      slug: true,
    },
  });

  assert.ok(restaurant, "Restaurante não encontrado no banco de testes.");

  restaurantId = restaurant.id;
  restaurantSlug = restaurant.slug;

  const product = await db.product.findFirst({
    where: {
      restaurantId,
      isAvailable: true,
    },
    select: {
      id: true,
    },
  });

  assert.ok(product, "Nenhum produto disponível para os testes.");

  productId = product.id;

  console.log("[TESTES] Ambiente preparado.");
});

// Criação de pedidos fictícios.

async function createTestOrder(
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
) {
  const order = await db.order.create({
    data: {
      total: 25.8,
      status: "PENDING",
      consumptionMethod: "TAKEAWAY",
      paymentMethod: "PIX",
      paymentIntegration: "CHECKOUT_TRANSPARENT",
      deliveryFee: 0,

      ...overrides,

      restaurantId,
      customerName: fixtureMarker,
      accessToken: randomUUID(),

      orderProducts: {
        create: {
          productId,
          quantity: 2,
          price: 12.9,
        },
      },
    },

    select: {
      id: true,
      accessToken: true,
    },
  });

  createdOrderIds.push(order.id);

  return order;
}

// Limpeza exclusiva dos registros criados nesta execução.

after(async () => {
  if (!db) {
    return;
  }

  try {
    if (createdOrderIds.length > 0) {
      const result = await db.$transaction(async (tx) => {
        const fixtureOrders = await tx.order.findMany({
          where: {
            id: {
              in: createdOrderIds,
            },
            customerName: fixtureMarker,
            restaurantId,
          },
          select: {
            id: true,
          },
        });

        assert.equal(
          fixtureOrders.length,
          createdOrderIds.length,
          "Divergência na identificação dos pedidos de teste.",
        );

        const fixtureIds = fixtureOrders.map((order) => order.id);

        const payments = await tx.payment.deleteMany({
          where: {
            orderId: {
              in: fixtureIds,
            },
          },
        });

        const orders = await tx.order.deleteMany({
          where: {
            id: {
              in: fixtureIds,
            },
            customerName: fixtureMarker,
            restaurantId,
          },
        });

        assert.equal(orders.count, createdOrderIds.length);

        return {
          payments: payments.count,
          orders: orders.count,
        };
      });

      console.log("[LIMPEZA] Pagamentos removidos:", result.payments);

      console.log("[LIMPEZA] Pedidos removidos:", result.orders);
    }
  } finally {
    await db.$disconnect();

    console.log("[LIMPEZA] Conexão encerrada.");
  }
});

// TESTE 01 — Token inválido.

test("deve rejeitar um token inválido", async () => {
  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: "token-invalido",
        method: "PIX",
      }),
    {
      message: "Token do pedido inválido.",
    },
  );
});

// TESTE 02 — Restaurante incorreto.

test("deve rejeitar um restaurante incorreto", async () => {
  const order = await createTestOrder();

  await assert.rejects(
    () =>
      reservePayment({
        slug: `restaurante-inexistente-${runId}`,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Pedido não encontrado.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 03 — Pedido Checkout Pro.

test("deve rejeitar um pedido Checkout Pro", async () => {
  const order = await createTestOrder({
    paymentIntegration: "CHECKOUT_PRO",
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido não pertence ao Checkout Transparente.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 04 — Reserva PIX válida.

test("deve criar uma reserva PIX válida", async () => {
  const order = await createTestOrder();

  const result = await reservePayment({
    slug: restaurantSlug,
    token: order.accessToken,
    method: "PIX",
  });

  assert.equal(result.created, true);
  assert.equal(result.payment.orderId, order.id);
  assert.equal(result.payment.method, "PIX");
  assert.equal(result.payment.status, "PENDING");
  assert.equal(result.payment.amountInCents, 2580);
  assert.equal(result.payment.currency, "BRL");
  assert.equal(result.payment.providerOrderId, null);
  assert.equal(result.payment.providerPaymentId, null);
  assert.equal(result.payment.expiresAt, null);

  assert.match(
    result.payment.idempotencyKey,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    1,
  );
});

// TESTE 05 — Reutilização da reserva.

test("deve reutilizar uma reserva existente", async () => {
  const order = await createTestOrder();

  const input = {
    slug: restaurantSlug,
    token: order.accessToken,
    method: "PIX" as const,
  };

  const first = await reservePayment(input);
  const second = await reservePayment(input);

  assert.equal(first.created, true);
  assert.equal(second.created, false);

  assert.deepEqual(second.payment, first.payment);

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    1,
  );
});
// TESTE 06 — Pedido Offline.

test("deve rejeitar um pedido Offline", async () => {
  const order = await createTestOrder({
    paymentIntegration: "OFFLINE",
    paymentMethod: "CASH_ON_DELIVERY",
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido não pertence ao Checkout Transparente.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 07 — Pedido sem integração.

test("deve rejeitar um pedido sem integração", async () => {
  const order = await createTestOrder({
    paymentIntegration: null,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido não pertence ao Checkout Transparente.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 08 — Preferência antiga do Mercado Pago.

test("deve rejeitar um pedido com preferência antiga", async () => {
  const order = await createTestOrder({
    mercadoPagoPreferenceId: `TEST_PREF_${randomUUID()}`,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido possui vínculo com a integração anterior.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 09 — Identificador de pagamento antigo.

test("deve rejeitar um pedido com pagamento antigo", async () => {
  const order = await createTestOrder({
    mercadoPagoPaymentId: `TEST_PAYMENT_${randomUUID()}`,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido possui vínculo com a integração anterior.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 10 — Pedido cancelado.

test("deve rejeitar um pedido cancelado", async () => {
  const order = await createTestOrder({
    status: "CANCELED",
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Este pedido não está disponível para pagamento.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 11 — Forma de pagamento divergente.

test("deve rejeitar uma forma de pagamento divergente", async () => {
  const order = await createTestOrder({
    paymentMethod: "PIX",
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "CARD",
      }),
    {
      message: "A forma de pagamento não corresponde ao pedido.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 12 — Total divergente.

test("deve rejeitar um pedido com total divergente", async () => {
  const order = await createTestOrder({
    total: 30,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "O valor do pedido apresenta divergências.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 13 — Taxa de entrega negativa.

test("deve rejeitar uma taxa de entrega negativa", async () => {
  const order = await createTestOrder({
    consumptionMethod: "DELIVERY",
    deliveryFee: -5,
    total: 20.8,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Valor total do pedido inválido.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 14 — Total igual a zero.

test("deve rejeitar um pedido com total igual a zero", async () => {
  const order = await createTestOrder({
    total: 0,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Valor total do pedido inválido.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 15 — Reserva CARD válida.

test("deve criar uma reserva CARD válida", async () => {
  const order = await createTestOrder({
    paymentMethod: "CARD",
  });

  const result = await reservePayment({
    slug: restaurantSlug,
    token: order.accessToken,
    method: "CARD",
  });

  assert.equal(result.created, true);
  assert.equal(result.payment.orderId, order.id);
  assert.equal(result.payment.method, "CARD");
  assert.equal(result.payment.status, "PENDING");
  assert.equal(result.payment.amountInCents, 2580);
  assert.equal(result.payment.currency, "BRL");
  assert.equal(result.payment.providerOrderId, null);
  assert.equal(result.payment.providerPaymentId, null);
  assert.equal(result.payment.expiresAt, null);

  assert.match(
    result.payment.idempotencyKey,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    1,
  );
});

// TESTE 16 — Reserva PIX com taxa de entrega.

test("deve incluir corretamente a taxa de entrega na reserva PIX", async () => {
  const order = await createTestOrder({
    consumptionMethod: "DELIVERY",
    deliveryFee: 5,
    total: 30.8,
  });

  const result = await reservePayment({
    slug: restaurantSlug,
    token: order.accessToken,
    method: "PIX",
  });

  assert.equal(result.created, true);
  assert.equal(result.payment.orderId, order.id);
  assert.equal(result.payment.method, "PIX");
  assert.equal(result.payment.status, "PENDING");
  assert.equal(result.payment.amountInCents, 3080);
  assert.equal(result.payment.currency, "BRL");

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    1,
  );
});

// TESTE 17 — Reserva existente com valor divergente.

test("deve rejeitar uma reserva existente com valor divergente", async () => {
  const order = await createTestOrder();

  const existingPayment = await db.payment.create({
    data: {
      orderId: order.id,
      method: "PIX",
      status: "PENDING",
      amountInCents: 3000,
      currency: "BRL",
      idempotencyKey: randomUUID(),
    },
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A tentativa existente apresenta divergências financeiras.",
    },
  );

  const payments = await db.payment.findMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(payments.length, 1);
  assert.deepEqual(payments[0], existingPayment);
});

// TESTE 18 — Solicitações simultâneas.

test("deve impedir reservas duplicadas em solicitações simultâneas", async () => {
  const order = await createTestOrder();

  const input = {
    slug: restaurantSlug,
    token: order.accessToken,
    method: "PIX" as const,
  };

  const results = await Promise.allSettled([
    reservePayment(input),
    reservePayment(input),
  ]);

  const first = results[0];
  const second = results[1];

  assert.equal(
    first.status,
    "fulfilled",
    "A primeira solicitação deveria ser concluída.",
  );

  assert.equal(
    second.status,
    "fulfilled",
    "A segunda solicitação deveria ser concluída.",
  );

  if (first.status !== "fulfilled" || second.status !== "fulfilled") {
    throw new Error("Falha nas solicitações simultâneas.");
  }

  const reservations = [first.value, second.value];

  assert.equal(
    reservations.filter((result) => result.created).length,
    1,
    "Somente uma solicitação deve criar a reserva.",
  );

  assert.equal(
    reservations.filter((result) => !result.created).length,
    1,
    "A outra solicitação deve reutilizar a reserva.",
  );

  assert.equal(first.value.payment.id, second.value.payment.id);

  assert.equal(
    first.value.payment.idempotencyKey,
    second.value.payment.idempotencyKey,
  );

  assert.deepEqual(first.value.payment, second.value.payment);

  assert.equal(first.value.payment.amountInCents, 2580);

  assert.equal(first.value.payment.status, "PENDING");

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    1,
  );
});

// TESTE 19 — Pagamento em estado UNKNOWN.

test("deve preservar uma reserva em estado UNKNOWN", async () => {
  const order = await createTestOrder();

  const existingPayment = await db.payment.create({
    data: {
      orderId: order.id,
      method: "PIX",
      status: "UNKNOWN",
      amountInCents: 2580,
      currency: "BRL",
      idempotencyKey: randomUUID(),
    },
  });

  const result = await reservePayment({
    slug: restaurantSlug,
    token: order.accessToken,
    method: "PIX",
  });

  assert.equal(result.created, false);
  assert.equal(result.payment.id, existingPayment.id);
  assert.equal(result.payment.status, "UNKNOWN");
  assert.equal(result.payment.amountInCents, 2580);

  assert.equal(result.payment.idempotencyKey, existingPayment.idempotencyKey);

  const payments = await db.payment.findMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(payments.length, 1);
  assert.deepEqual(payments[0], existingPayment);
});

// TESTE 20 — Histórico financeiro rejeitado.

test("deve exigir reconciliação de um pagamento anteriormente rejeitado", async () => {
  const order = await createTestOrder();

  const existingPayment = await db.payment.create({
    data: {
      orderId: order.id,
      method: "PIX",
      status: "REJECTED",
      amountInCents: 2580,
      currency: "BRL",
      idempotencyKey: randomUUID(),
    },
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message:
        "O histórico financeiro precisa ser reconciliado antes de uma nova tentativa.",
    },
  );

  const payments = await db.payment.findMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(payments.length, 1);
  assert.deepEqual(payments[0], existingPayment);
});
// TESTE 21 — Taxa de entrega indevida na retirada.

test("deve rejeitar taxa de entrega em pedido TAKEAWAY", async () => {
  const order = await createTestOrder({
    consumptionMethod: "TAKEAWAY",
    deliveryFee: 5,
    total: 30.8,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A modalidade de consumo não permite taxa de entrega.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 22 — Taxa de entrega indevida no consumo local.

test("deve rejeitar taxa de entrega em pedido DINE_IN", async () => {
  const order = await createTestOrder({
    consumptionMethod: "DINE_IN",
    deliveryFee: 5,
    total: 30.8,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A modalidade de consumo não permite taxa de entrega.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 23 — Taxa de entrega indevida no pedido agendado.

test("deve rejeitar taxa de entrega em pedido SCHEDULE_ORDER", async () => {
  const order = await createTestOrder({
    consumptionMethod: "SCHEDULE_ORDER",
    deliveryFee: 5,
    total: 30.8,
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A modalidade de consumo não permite taxa de entrega.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});
// TESTE 24 — Slug do restaurante vazio.

test("deve rejeitar um slug de restaurante vazio", async () => {
  await assert.rejects(
    () =>
      reservePayment({
        slug: "",
        token: randomUUID(),
        method: "PIX",
      }),
    {
      message: "Restaurante inválido.",
    },
  );
});

// TESTE 25 — Forma de pagamento não permitida.

test("deve rejeitar uma forma de pagamento não permitida", async () => {
  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: randomUUID(),
        method: "CASH_ON_DELIVERY",
      }),
    {
      message: "Forma de pagamento inválida.",
    },
  );
});

// TESTE 26 — Token válido, mas inexistente.

test("deve rejeitar um token de pedido inexistente", async () => {
  const token = randomUUID();

  const existingOrder = await db.order.findUnique({
    where: {
      accessToken: token,
    },
    select: {
      id: true,
    },
  });

  assert.equal(existingOrder, null);

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token,
        method: "PIX",
      }),
    {
      message: "Pedido não encontrado.",
    },
  );
});

// TESTE 27 — Pedido sem produtos.

test("deve rejeitar um pedido sem produtos", async () => {
  const order = await createTestOrder();

  const removedProducts = await db.orderProduct.deleteMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(removedProducts.count, 1);

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "O pedido não possui produtos.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 28 — Produto com quantidade igual a zero.

test("deve rejeitar um produto com quantidade igual a zero", async () => {
  const order = await createTestOrder();

  const updatedProducts = await db.orderProduct.updateMany({
    where: {
      orderId: order.id,
    },
    data: {
      quantity: 0,
    },
  });

  assert.equal(updatedProducts.count, 1);

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Produto com valor ou quantidade inválida.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});

// TESTE 29 — Produto com preço negativo.

test("deve rejeitar um produto com preço negativo", async () => {
  const order = await createTestOrder();

  const updatedProducts = await db.orderProduct.updateMany({
    where: {
      orderId: order.id,
    },
    data: {
      price: -12.9,
    },
  });

  assert.equal(updatedProducts.count, 1);

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "Produto com valor ou quantidade inválida.",
    },
  );

  assert.equal(
    await db.payment.count({
      where: {
        orderId: order.id,
      },
    }),
    0,
  );
});
// TESTE 30 — Reserva existente com moeda divergente.

test("deve rejeitar uma reserva existente com moeda divergente", async () => {
  const order = await createTestOrder();

  const existingPayment = await db.payment.create({
    data: {
      orderId: order.id,
      method: "PIX",
      status: "PENDING",
      amountInCents: 2580,
      currency: "USD",
      idempotencyKey: randomUUID(),
    },
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A tentativa existente apresenta divergências financeiras.",
    },
  );

  const payments = await db.payment.findMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(payments.length, 1);
  assert.deepEqual(payments[0], existingPayment);
});

// TESTE 31 — Reserva existente com forma de pagamento divergente.

test("deve rejeitar uma reserva existente com método divergente", async () => {
  const order = await createTestOrder();

  const existingPayment = await db.payment.create({
    data: {
      orderId: order.id,
      method: "CARD",
      status: "PENDING",
      amountInCents: 2580,
      currency: "BRL",
      idempotencyKey: randomUUID(),
    },
  });

  await assert.rejects(
    () =>
      reservePayment({
        slug: restaurantSlug,
        token: order.accessToken,
        method: "PIX",
      }),
    {
      message: "A tentativa existente apresenta divergências financeiras.",
    },
  );

  const payments = await db.payment.findMany({
    where: {
      orderId: order.id,
    },
  });

  assert.equal(payments.length, 1);
  assert.deepEqual(payments[0], existingPayment);
});

// TESTES 32 e 33 — Estados que exigem reconciliação.

for (const status of ["EXPIRED", "CANCELED"] as const) {
  test(`deve exigir reconciliação de um pagamento em estado ${status}`, async () => {
    const order = await createTestOrder();

    const existingPayment = await db.payment.create({
      data: {
        orderId: order.id,
        method: "PIX",
        status,
        amountInCents: 2580,
        currency: "BRL",
        idempotencyKey: randomUUID(),
      },
    });

    await assert.rejects(
      () =>
        reservePayment({
          slug: restaurantSlug,
          token: order.accessToken,
          method: "PIX",
        }),
      {
        message:
          "O histórico financeiro precisa ser reconciliado antes de uma nova tentativa.",
      },
    );

    const payments = await db.payment.findMany({
      where: {
        orderId: order.id,
      },
    });

    assert.equal(payments.length, 1);
    assert.deepEqual(payments[0], existingPayment);
  });
}

// TESTES 34 a 38 — Preservação dos estados financeiros bloqueantes.

for (const status of [
  "PROCESSING",
  "APPROVED",
  "REFUNDED",
  "PARTIALLY_REFUNDED",
  "CHARGED_BACK",
] as const) {
  test(`deve preservar um pagamento em estado ${status}`, async () => {
    const order = await createTestOrder();

    const existingPayment = await db.payment.create({
      data: {
        orderId: order.id,
        method: "PIX",
        status,
        amountInCents: 2580,
        currency: "BRL",
        idempotencyKey: randomUUID(),
      },
    });

    const result = await reservePayment({
      slug: restaurantSlug,
      token: order.accessToken,
      method: "PIX",
    });

    assert.equal(result.created, false);

    assert.equal(result.payment.id, existingPayment.id);

    assert.equal(result.payment.orderId, order.id);

    assert.equal(result.payment.status, status);

    assert.equal(result.payment.method, "PIX");

    assert.equal(result.payment.amountInCents, 2580);

    assert.equal(result.payment.currency, "BRL");

    assert.equal(result.payment.idempotencyKey, existingPayment.idempotencyKey);

    const payments = await db.payment.findMany({
      where: {
        orderId: order.id,
      },
    });

    assert.equal(payments.length, 1);
    assert.deepEqual(payments[0], existingPayment);
  });
}
