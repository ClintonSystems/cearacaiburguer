import "server-only";

import { randomUUID } from "node:crypto";

import {
  ConsumptionMethod,
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  PaymentStatus,
  Prisma,
} from "@prisma/client";

import { db } from "@/lib/prisma";

const BLOCKING_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.PROCESSING,
  PaymentStatus.APPROVED,
  PaymentStatus.UNKNOWN,
  PaymentStatus.REFUNDED,
  PaymentStatus.PARTIALLY_REFUNDED,
  PaymentStatus.CHARGED_BACK,
];

interface ReservePaymentInput {
  slug: string;
  token: string;
  method: OrderPaymentMethod;
}

const paymentSelect = {
  id: true,
  orderId: true,
  method: true,
  status: true,
  amountInCents: true,
  currency: true,
  idempotencyKey: true,
  providerOrderId: true,
  providerPaymentId: true,
  expiresAt: true,
} satisfies Prisma.PaymentSelect;

type ReservedPayment = Prisma.PaymentGetPayload<{
  select: typeof paymentSelect;
}>;

interface ReservePaymentResult {
  created: boolean;
  payment: ReservedPayment;
}

export async function reservePayment(
  input: ReservePaymentInput,
): Promise<ReservePaymentResult> {
  const { slug, token, method } = input;

  // Validação dos dados de entrada.

  if (typeof slug !== "string" || !slug.trim()) {
    throw new Error("Restaurante inválido.");
  }

  if (
    typeof token !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      token,
    )
  ) {
    throw new Error("Token do pedido inválido.");
  }

  if (method !== OrderPaymentMethod.PIX && method !== OrderPaymentMethod.CARD) {
    throw new Error("Forma de pagamento inválida.");
  }

  // Repetição controlada em caso de conflito transacional.

  const maxAttempts = 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          // Consulta segura do pedido.

          const order = await tx.order.findFirst({
            where: {
              accessToken: token,
              restaurant: {
                slug,
              },
            },

            select: {
              id: true,
              total: true,
              deliveryFee: true,
              consumptionMethod: true,
              status: true,
              paymentMethod: true,
              paymentIntegration: true,
              mercadoPagoPreferenceId: true,
              mercadoPagoPaymentId: true,

              orderProducts: {
                select: {
                  quantity: true,
                  price: true,
                },
              },
            },
          });

          if (!order) {
            throw new Error("Pedido não encontrado.");
          }

          // Bloqueio de integrações incompatíveis.

          if (
            order.paymentIntegration !== PaymentIntegration.CHECKOUT_TRANSPARENT
          ) {
            throw new Error(
              "Este pedido não pertence ao Checkout Transparente.",
            );
          }

          if (order.mercadoPagoPreferenceId || order.mercadoPagoPaymentId) {
            throw new Error(
              "Este pedido possui vínculo com a integração anterior.",
            );
          }

          if (order.status !== OrderStatus.PENDING) {
            throw new Error("Este pedido não está disponível para pagamento.");
          }

          if (order.paymentMethod !== method) {
            throw new Error("A forma de pagamento não corresponde ao pedido.");
          }

          // Validação financeira em centavos.

          if (order.orderProducts.length === 0) {
            throw new Error("O pedido não possui produtos.");
          }

          let subtotalInCents = 0;

          for (const item of order.orderProducts) {
            if (
              !Number.isSafeInteger(item.quantity) ||
              item.quantity <= 0 ||
              !Number.isFinite(item.price) ||
              item.price < 0
            ) {
              throw new Error("Produto com valor ou quantidade inválida.");
            }

            const unitPriceInCents = Math.round(item.price * 100);

            const itemTotalInCents = unitPriceInCents * item.quantity;

            if (
              !Number.isSafeInteger(unitPriceInCents) ||
              !Number.isSafeInteger(itemTotalInCents)
            ) {
              throw new Error("Valor financeiro inválido.");
            }

            subtotalInCents += itemTotalInCents;

            if (!Number.isSafeInteger(subtotalInCents)) {
              throw new Error("Subtotal inválido.");
            }
          }

          const deliveryFeeInCents = Math.round(order.deliveryFee * 100);

          const amountInCents = Math.round(order.total * 100);

          if (
            !Number.isFinite(order.deliveryFee) ||
            order.deliveryFee < 0 ||
            !Number.isSafeInteger(deliveryFeeInCents) ||
            !Number.isSafeInteger(amountInCents) ||
            amountInCents <= 0 ||
            amountInCents > 2147483647
          ) {
            throw new Error("Valor total do pedido inválido.");
          }

          // Bloqueio de taxa de entrega indevida.
          // Somente pedidos DELIVERY podem possuir frete.

          if (
            order.consumptionMethod !== ConsumptionMethod.DELIVERY &&
            order.deliveryFee !== 0
          ) {
            throw new Error(
              "A modalidade de consumo não permite taxa de entrega.",
            );
          }

          const calculatedTotalInCents = subtotalInCents + deliveryFeeInCents;

          if (
            !Number.isSafeInteger(calculatedTotalInCents) ||
            calculatedTotalInCents !== amountInCents
          ) {
            throw new Error("O valor do pedido apresenta divergências.");
          }

          // Recuperação de uma tentativa bloqueante existente.

          const existingPayment = await tx.payment.findFirst({
            where: {
              orderId: order.id,
              status: {
                in: BLOCKING_PAYMENT_STATUSES,
              },
            },

            select: paymentSelect,
          });

          if (existingPayment) {
            if (
              existingPayment.method !== method ||
              existingPayment.amountInCents !== amountInCents ||
              existingPayment.currency !== "BRL"
            ) {
              throw new Error(
                "A tentativa existente apresenta divergências financeiras.",
              );
            }

            return {
              created: false,
              payment: existingPayment,
            };
          }

          // Nesta primeira versão, novas tentativas após
          // falhas dependem de uma futura reconciliação.

          const previousPayment = await tx.payment.findFirst({
            where: {
              orderId: order.id,
            },

            select: {
              id: true,
            },
          });

          if (previousPayment) {
            throw new Error(
              "O histórico financeiro precisa ser reconciliado antes de uma nova tentativa.",
            );
          }

          // Reserva de uma nova tentativa financeira.

          const payment = await tx.payment.create({
            data: {
              orderId: order.id,
              method,
              status: PaymentStatus.PENDING,
              amountInCents,
              currency: "BRL",
              idempotencyKey: randomUUID(),
            },

            select: paymentSelect,
          });

          return {
            created: true,
            payment,
          };
        },

        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch (error) {
      const isRetryableConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2002" || error.code === "P2034");

      if (isRetryableConflict && attempt < maxAttempts - 1) {
        continue;
      }

      throw error;
    }
  }

  throw new Error("Não foi possível reservar o pagamento com segurança.");
}
