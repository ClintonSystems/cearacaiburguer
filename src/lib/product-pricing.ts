export const MIN_COMMISSION_RATE_BPS = 1000;
export const MAX_COMMISSION_RATE_BPS = 1500;

const MAX_MONEY_IN_CENTS = 2147483647;

export interface PricingSettings {
  commissionEnabled: boolean;
  commissionRateBps: number;
}

export interface ProductPricing {
  basePriceInCents: number;
  commissionInCents: number;
  finalPriceInCents: number;
}

function isValidMoney(value: number): boolean {
  return (
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_MONEY_IN_CENTS
  );
}

export function toPriceInCents(price: number): number {
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("Preço inválido.");
  }

  const cents = Math.round(price * 100);

  if (!isValidMoney(cents)) {
    throw new Error("Preço fora do limite permitido.");
  }

  return cents;
}

export function calculateProductPricing(
  basePriceInCents: number,
  settings: PricingSettings,
): ProductPricing {
  if (!isValidMoney(basePriceInCents)) {
    throw new Error("Preço original inválido.");
  }

  if (!settings.commissionEnabled) {
    return {
      basePriceInCents,
      commissionInCents: 0,
      finalPriceInCents: basePriceInCents,
    };
  }

  const rateBps = settings.commissionRateBps;

  if (
    !Number.isInteger(rateBps) ||
    rateBps < MIN_COMMISSION_RATE_BPS ||
    rateBps > MAX_COMMISSION_RATE_BPS
  ) {
    throw new Error("Percentual de comissão inválido.");
  }

  const commissionInCents = Math.floor(
    (basePriceInCents * rateBps + 5000) / 10000,
  );

  const finalPriceInCents =
    basePriceInCents + commissionInCents;

  if (!isValidMoney(finalPriceInCents)) {
    throw new Error("Preço final fora do limite permitido.");
  }

  return {
    basePriceInCents,
    commissionInCents,
    finalPriceInCents,
  };
}


export interface OrderPricingItem {
  productId: string;
  quantity: number;
  basePriceInCents: number;
}

export function calculateOrderPricing(
  items: OrderPricingItem[],
  settings: PricingSettings,
) {
  if (items.length === 0 || items.length > 100) {
    throw new Error("Carrinho inválido.");
  }

  const orderProducts = items.map((item) => {
    if (
      !item.productId ||
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 100
    ) {
      throw new Error("Produto ou quantidade inválida.");
    }

    const pricing = calculateProductPricing(
      item.basePriceInCents,
      settings,
    );

    return {
      productId: item.productId,
      quantity: item.quantity,
      price: pricing.finalPriceInCents / 100,

      basePriceInCents: pricing.basePriceInCents,
      commissionInCents: pricing.commissionInCents,

      commissionRateBps: settings.commissionEnabled
        ? settings.commissionRateBps
        : 0,
    };
  });

  const baseSubtotalInCents = orderProducts.reduce(
    (sum, item) =>
      sum + item.basePriceInCents * item.quantity,
    0,
  );

  const commissionAmountInCents = orderProducts.reduce(
    (sum, item) =>
      sum + item.commissionInCents * item.quantity,
    0,
  );

  const subtotalInCents =
    baseSubtotalInCents + commissionAmountInCents;

  if (
    !isValidMoney(baseSubtotalInCents) ||
    !isValidMoney(commissionAmountInCents) ||
    !isValidMoney(subtotalInCents) ||
    subtotalInCents <= 0
  ) {
    throw new Error("Valores financeiros do pedido inválidos.");
  }

  return {
    orderProducts,
    baseSubtotalInCents,
    commissionAmountInCents,
    subtotalInCents,
  };
}
