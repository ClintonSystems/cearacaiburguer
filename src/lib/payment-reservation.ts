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

import { assertPendingTransparentCommission } from "@/lib/commission-recognition";
import { selectSplitPublicKey, type MercadoPagoEnvironment } from "@/lib/mercado-pago-oauth-environment";
import { requireSplitCharge } from "@/lib/mercado-pago-split-runtime";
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
  splitConnectionId: true,
  splitApplicationId: true,
  splitSellerUserId: true,
  splitEnvironment: true,
  splitFeeInCents: true,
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
  return reservePaymentForIntegration(
    input,
    PaymentIntegration.CHECKOUT_TRANSPARENT,
  );
}

export async function reserveSplitPayment(
  input: ReservePaymentInput,
): Promise<ReservePaymentResult> {
  return reservePaymentForIntegration(
    input,
    PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT,
  );
}

async function reservePaymentForIntegration(
  input: ReservePaymentInput,
  integration:
    | "CHECKOUT_TRANSPARENT"
    | "CHECKOUT_TRANSPARENT_SPLIT",
): Promise<ReservePaymentResult> {
  const { slug, token, method } = input;

  const isSplit =
    integration === PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT;

  if (
    isSplit &&
    process.env.MP_SPLIT_PAYMENTS_ENABLED !== "true"
  ) {
    throw new Error("Pagamentos Split desativados.");
  }

  const splitConfig = isSplit
    ? requireSplitCharge()
    : null;

  if (splitConfig && slug !== splitConfig.restaurantSlug) {
    throw new Error("Restaurante Split nao autorizado.");
  }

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
              restaurantId: true,
              commission: {
                select: {
                  amountInCents: true,
                },
              },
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
            order.paymentIntegration !== integration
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

          const commissionExpected =
            await assertPendingTransparentCommission(
              tx,
              order.id,
              method,
              amountInCents,
            );

          let splitSnapshot: {
            splitConnectionId: string;
            splitApplicationId: string;
            splitSellerUserId: string;
            splitEnvironment: MercadoPagoEnvironment;
            splitFeeInCents: number;
          } | null = null;

          if (splitConfig) {
            requireSplitCharge(amountInCents);
            const connection =
              await tx.mercadoPagoConnection.findUnique({
                where: {
                  restaurantId_environment_applicationId: {
                    restaurantId: order.restaurantId,
                    environment: splitConfig.environment,
                    applicationId: splitConfig.applicationId,
                  },
                },
              });

            if (
              !connection ||
              connection.status !== "CONNECTED" ||
              connection.applicationId !== splitConfig.applicationId ||
              connection.sellerUserId !== splitConfig.expectedSellerUserId ||
              !selectSplitPublicKey(connection, splitConfig.environment) ||
              !connection.accessTokenEncrypted ||
              !connection.refreshTokenEncrypted ||
              !connection.tokenExpiresAt ||
              connection.refreshAttemptId ||
              connection.refreshStartedAt ||
              !connection.scopes.includes("read") ||
              !connection.scopes.includes("write") ||
              !connection.scopes.includes("offline_access") ||
              connection.tokenExpiresAt.getTime() <=
                Date.now() + 5 * 60 * 1000
            ) {
              throw new Error("Conexao Split indisponivel.");
            }

            const fee = commissionExpected
              ? order.commission?.amountInCents
              : 0;

            if (
              typeof fee !== "number" ||
              !Number.isSafeInteger(fee) ||
              fee < 0 ||
              fee >= amountInCents
            ) {
              throw new Error("Comissao Split inconsistente.");
            }

            splitSnapshot = {
              splitConnectionId: connection.id,
              splitApplicationId: connection.applicationId,
              splitSellerUserId: connection.sellerUserId,
              splitEnvironment: splitConfig.environment,
              splitFeeInCents: fee,
            };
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
              existingPayment.currency !== "BRL" ||
              existingPayment.splitConnectionId !==
                (splitSnapshot?.splitConnectionId ?? null) ||
              existingPayment.splitApplicationId !==
                (splitSnapshot?.splitApplicationId ?? null) ||
              existingPayment.splitSellerUserId !==
                (splitSnapshot?.splitSellerUserId ?? null) ||
              existingPayment.splitEnvironment !==
                (splitSnapshot?.splitEnvironment ?? null) ||
              existingPayment.splitFeeInCents !==
                (splitSnapshot?.splitFeeInCents ?? null)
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
              ...(splitSnapshot ?? {}),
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
