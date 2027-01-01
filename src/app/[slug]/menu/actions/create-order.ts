"use server";

import {
  ConsumptionMethod,
  DeliveryPricingMethod,
  OrderPaymentMethod,
  PaymentIntegration,
} from "@prisma/client";
import { revalidatePath } from "next/cache";

import { buildOrderCommission } from "@/lib/commission";
import {
  type DeliveryAddress,
  deliveryAddressSchema,
  formatFullDeliveryAddress,
  validateDeliveryAddress,
} from "@/lib/delivery/address";
import { calculateDelivery } from "@/lib/delivery/calculate";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import { requireSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { db } from "@/lib/prisma";
import {
  calculateOrderPricing,
  toPriceInCents,
} from "@/lib/product-pricing";
import { getRestaurantAvailability } from "@/lib/restaurant-availability";

import { isValidCpf, removeCpfPunctuation } from "../helpers/cpf";

interface CreateOrderInput {
  customerName: string;
  customerCpf?: string | null;
  customerPhone: string;
  customerWhatsappOptIn?: boolean;
  observations?: string;

  deliveryAddress?: DeliveryAddress;
  expectedDeliveryFee?: number;
  expectedSubtotal: number;

  products: Array<{
    id: string;
    quantity: number;
  }>;

  consumptionMethod: ConsumptionMethod;
  paymentMethod: OrderPaymentMethod;
  slug: string;
}

async function resolvePaymentIntegration(
  method: OrderPaymentMethod,
  restaurantId: string,
  amountInCents: number,
): Promise<PaymentIntegration> {
  if (method === OrderPaymentMethod.CASH_ON_DELIVERY) {
    return PaymentIntegration.OFFLINE;
  }

  if (process.env.MP_SPLIT_PAYMENTS_ENABLED === "true" ||
      process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION") {
    if (process.env.MP_TRANSPARENT_ENABLED !== "true") {
      throw new Error("Pagamentos online indisponiveis.");
    }

    if (
      method !== OrderPaymentMethod.PIX &&
      method !== OrderPaymentMethod.CARD
    ) {
      throw new Error("Forma de pagamento Split indisponivel.");
    }

    if (
      method === OrderPaymentMethod.CARD &&
      process.env.MP_TRANSPARENT_CARD_ENABLED !== "true"
    ) {
      throw new Error("Cartao Split indisponivel.");
    }

    const config = requireSplitCharge(amountInCents);
    await getSplitSellerCredential(restaurantId, config.environment);

    return PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT;
  }

  const transparentReady =
    process.env.MP_TRANSPARENT_ENABLED === "true" &&
    Boolean(process.env.MP_TRANSPARENT_ACCESS_TOKEN?.trim()) &&
    Boolean(process.env.MP_TRANSPARENT_WEBHOOK_SECRET?.trim());

  if (!transparentReady) {
    throw new Error("Pagamentos online temporariamente indisponíveis.");
  }

  if (method === OrderPaymentMethod.PIX) {
    return PaymentIntegration.CHECKOUT_TRANSPARENT;
  }

  if (
    method === OrderPaymentMethod.CARD &&
    process.env.MP_TRANSPARENT_CARD_ENABLED === "true" &&
    Boolean(process.env.NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY?.trim())
  ) {
    return PaymentIntegration.CHECKOUT_TRANSPARENT;
  }

  throw new Error("Forma de pagamento indisponível.");
}

export const createOrder = async (input: CreateOrderInput) => {
  if (process.env.ORDERS_ENABLED !== "true") {
    throw new Error("Pedidos temporariamente indisponíveis.");
  }

  const name = input.customerName.trim();

  const cpf = input.customerCpf
    ? removeCpfPunctuation(input.customerCpf)
    : null;

  const phone = input.customerPhone.replace(/\D/g, "");

  const customerWhatsappOptIn = input.customerWhatsappOptIn === true;

  const observations = input.observations?.trim() || null;

  // Validação dos dados do cliente.

  if (name.length < 3 || name.length > 150) {
    throw new Error("Informe um nome válido.");
  }

  if (!/^[1-9]{2}9\d{8}$/.test(phone)) {
    throw new Error("Informe um WhatsApp válido com DDD.");
  }

  if (cpf && !isValidCpf(cpf)) {
    throw new Error("CPF inválido.");
  }

  if (observations && observations.length > 500) {
    throw new Error("As observações devem ter até 500 caracteres.");
  }

  if (
    !Array.isArray(input.products) ||
    input.products.length === 0 ||
    input.products.length > 100
  ) {
    throw new Error("Carrinho inválido ou vazio.");
  }

  const validConsumptionMethods: ConsumptionMethod[] = ["DELIVERY", "TAKEAWAY"];

  if (!validConsumptionMethods.includes(input.consumptionMethod)) {
    throw new Error("Método de consumo inválido.");
  }

  const validPaymentMethods: OrderPaymentMethod[] = [
    "PIX",
    "CARD",
    "CASH_ON_DELIVERY",
  ];

  if (!validPaymentMethods.includes(input.paymentMethod)) {
    throw new Error("Forma de pagamento inválida.");
  }

  // Busca as configurações do restaurante.

  const restaurant = await db.restaurant.findUnique({
    where: {
      slug: input.slug,
    },

    include: {
      deliveryFeeRanges: {
        orderBy: {
          minDistanceKm: "asc",
        },
      },

      deliveryAreas: {
        where: {
          isActive: true,
        },
      },
    },
  });

  if (!restaurant) {
    throw new Error("Restaurante não encontrado.");
  }

  const availability = getRestaurantAvailability(restaurant, new Date());
  if (!availability.acceptingOrders) {
    return { error: availability.message } as const;
  }

  // Validação dos produtos.

  const quantities = new Map<string, number>();

  for (const item of input.products) {
    if (
      typeof item.id !== "string" ||
      !item.id ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 100
    ) {
      throw new Error("Produto ou quantidade inválida.");
    }

    const quantity = (quantities.get(item.id) ?? 0) + item.quantity;

    if (!Number.isSafeInteger(quantity) || quantity > 100) {
      throw new Error("Quantidade inválida.");
    }

    quantities.set(item.id, quantity);
  }

  const ids = [...quantities.keys()];

  const products = await db.product.findMany({
    where: {
      id: {
        in: ids,
      },

      restaurantId: restaurant.id,
      isAvailable: true,
    },

    select: {
      id: true,
      name: true,
      price: true,
    },
  });

  if (products.length !== ids.length) {
    throw new Error("Um ou mais produtos estão indisponíveis.");
  }

  if (
    products.some(
      (product) => !Number.isFinite(product.price) || product.price < 0,
    )
  ) {
    throw new Error("Preço de produto inválido.");
  }

  // Calcula os preços usando exclusivamente dados do servidor.
  const {
    orderProducts,
    baseSubtotalInCents,
    commissionAmountInCents,
    subtotalInCents,
  } = calculateOrderPricing(
    products.map((product) => ({
      productId: product.id,
      quantity: quantities.get(product.id)!,
      basePriceInCents: toPriceInCents(product.price),
    })),
    restaurant,
  );

  if (!Number.isSafeInteger(subtotalInCents) || subtotalInCents <= 0) {
    throw new Error("Valor dos produtos inválido.");
  }

  if (
    typeof input.expectedSubtotal !== "number" ||
    !Number.isFinite(input.expectedSubtotal) ||
    Math.round(input.expectedSubtotal * 100) !== subtotalInCents
  ) {
    throw new Error(
      "Os preços dos produtos foram atualizados. Atualize seu carrinho.",
    );
  }

  // Dados iniciais da entrega.

  let address: DeliveryAddress | null = null;

  let deliveryAddress: string | null = null;

  let deliveryDistanceKm: number | null = null;

  let deliveryPricingMethod: DeliveryPricingMethod | null = null;

  let deliveryFee = 0;

  // Validação e cálculo do frete.

  if (input.consumptionMethod === "DELIVERY") {
    if (!restaurant.deliveryEnabled) {
      throw new Error("O restaurante não está realizando entregas.");
    }

    const parsedAddress = deliveryAddressSchema.safeParse(
      input.deliveryAddress,
    );

    if (!parsedAddress.success) {
      throw new Error("Informe um endereço de entrega completo.");
    }

    if (
      typeof input.expectedDeliveryFee !== "number" ||
      !Number.isFinite(input.expectedDeliveryFee) ||
      input.expectedDeliveryFee < 0
    ) {
      throw new Error("Calcule a taxa de entrega antes de continuar.");
    }

    // Confirma os dados do CEP no servidor.

    address = await validateDeliveryAddress(parsedAddress.data);

    // Utiliza o método de cobrança do restaurante.

    const deliveryResult = await calculateDelivery(restaurant, address);

    if (!deliveryResult.available || deliveryResult.fee === null) {
      throw new Error(deliveryResult.message);
    }

    // Confere se o frete continua igual ao exibido.

    if (
      Math.round(input.expectedDeliveryFee * 100) !==
      Math.round(deliveryResult.fee * 100)
    ) {
      throw new Error(
        "A taxa de entrega foi atualizada. Calcule o frete novamente.",
      );
    }

    deliveryAddress = formatFullDeliveryAddress(address);

    deliveryDistanceKm = deliveryResult.distanceKm;

    deliveryPricingMethod = deliveryResult.pricingMethod;

    deliveryFee = deliveryResult.fee;
  }

  // Soma os produtos e a entrega em centavos.

  const deliveryFeeInCents = Math.round(deliveryFee * 100);

  const totalInCents = subtotalInCents + deliveryFeeInCents;

  if (
    !Number.isSafeInteger(deliveryFeeInCents) ||
    deliveryFeeInCents < 0 ||
    !Number.isSafeInteger(totalInCents) ||
    totalInCents <= 0 ||
    totalInCents > 2147483647
  ) {
    throw new Error("Valor total do pedido inválido.");
  }

  // Prepara a comissão utilizando os valores do servidor.

  const commission = buildOrderCommission({
    commissionEnabled: restaurant.commissionEnabled,
    commissionRateBps: restaurant.commissionRateBps,

    baseSubtotalInCents,
    commissionAmountInCents,
    subtotalInCents,
    deliveryFeeInCents,
    orderTotalInCents: totalInCents,

    paymentMethod: input.paymentMethod,
  });

  // Salva o pedido e a comissão na mesma operação atômica.

  const paymentIntegration = await resolvePaymentIntegration(
    input.paymentMethod,
    restaurant.id,
    totalInCents,
  );

  const order = await db.$transaction(async (tx) => {
    // Revalida após cálculo de frete e preparação do pedido. O bloqueio
    // serializa a criação com a alteração de funcionamento do administrador.
    const [current] = await tx.$queryRaw<
      Array<{ ordersPaused: boolean; closedWeekdays: number[] }>
    >`SELECT "ordersPaused", "closedWeekdays"
      FROM "Restaurant"
      WHERE "id" = ${restaurant.id}
      FOR UPDATE`;

    if (!current) throw new Error("Restaurante não encontrado.");

    const finalAvailability = getRestaurantAvailability(
      current, new Date(), process.env.ORDERS_ENABLED === "true",
    );
    if (!finalAvailability.acceptingOrders) {
      return { error: finalAvailability.message } as const;
    }

    return tx.order.create({
      data: {
        status: "PENDING",

        customerName: name,
        customerCpf: cpf,
        customerPhone: `55${phone}`,

        customerWhatsappOptIn,

        customerWhatsappOptInAt: customerWhatsappOptIn ? new Date() : null,

        observations,

        deliveryAddress,

        deliveryZipCode: address?.zipCode ?? null,

        deliveryStreet: address?.street ?? null,

        deliveryNumber: address?.number ?? null,

        deliveryNeighborhood: address?.neighborhood ?? null,

        deliveryCity: address?.city ?? null,

        deliveryState: address?.state ?? null,

        deliveryComplement: address?.complement || null,

        deliveryReference: address?.reference || null,

        deliveryDistanceKm,
        deliveryPricingMethod,

        deliveryFee: deliveryFeeInCents / 100,

        paymentMethod: input.paymentMethod,
        paymentIntegration,
        commissionExpected: Boolean(commission),

        consumptionMethod: input.consumptionMethod,

        total: totalInCents / 100,

        restaurantId: restaurant.id,

        orderProducts: {
          create: orderProducts,
        },

        ...(commission
          ? {
              commission: {
                create: commission,
              },
            }
          : {}),
      },

      select: {
        id: true,
        accessToken: true,
        paymentMethod: true,
        paymentIntegration: true,
        total: true,
        deliveryFee: true,
        deliveryDistanceKm: true,
        deliveryPricingMethod: true,
      },
    });
  });

  if ("error" in order) return order;

  revalidatePath(`/${input.slug}/orders`);

  revalidatePath("/admin/pedidos");

  return order;
};
