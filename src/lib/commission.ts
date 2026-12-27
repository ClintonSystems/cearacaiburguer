import "server-only";

import {
  CommissionStatus,
  OrderPaymentMethod,
  type Prisma,
} from "@prisma/client";

import {
  MAX_COMMISSION_RATE_BPS,
  MIN_COMMISSION_RATE_BPS,
} from "@/lib/product-pricing";

export {
  MAX_COMMISSION_RATE_BPS,
  MIN_COMMISSION_RATE_BPS,
} from "@/lib/product-pricing";

const MAX_DATABASE_INTEGER = 2147483647;

interface CommissionInput {
  commissionEnabled: boolean;
  commissionRateBps: number;

  baseSubtotalInCents: number;
  commissionAmountInCents: number;
  subtotalInCents: number;
  deliveryFeeInCents: number;
  orderTotalInCents: number;

  paymentMethod: OrderPaymentMethod;
}

function isValidMoney(value: number): boolean {
  return (
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_DATABASE_INTEGER
  );
}

export function buildOrderCommission(
  input: CommissionInput,
): Prisma.CommissionCreateWithoutOrderInput | undefined {
  if (!input.commissionEnabled) {
    return undefined;
  }

  const {
    commissionRateBps,
    baseSubtotalInCents,
    commissionAmountInCents,
    subtotalInCents,
    deliveryFeeInCents,
    orderTotalInCents,
    paymentMethod,
  } = input;

  if (
    !Number.isInteger(commissionRateBps) ||
    commissionRateBps < MIN_COMMISSION_RATE_BPS ||
    commissionRateBps > MAX_COMMISSION_RATE_BPS
  ) {
    throw new Error("Percentual de comissão inválido.");
  }

  if (
    !isValidMoney(baseSubtotalInCents) ||
    baseSubtotalInCents <= 0 ||
    !isValidMoney(commissionAmountInCents) ||
    !isValidMoney(subtotalInCents) ||
    !isValidMoney(deliveryFeeInCents) ||
    !isValidMoney(orderTotalInCents) ||
    orderTotalInCents <= 0
  ) {
    throw new Error("Valores financeiros da comissão inválidos.");
  }

  if (
    baseSubtotalInCents + commissionAmountInCents !==
      subtotalInCents ||
    subtotalInCents + deliveryFeeInCents !==
      orderTotalInCents
  ) {
    throw new Error("Divergência nos valores da comissão.");
  }

  if (
    paymentMethod !== OrderPaymentMethod.PIX &&
    paymentMethod !== OrderPaymentMethod.CARD &&
    paymentMethod !== OrderPaymentMethod.CASH_ON_DELIVERY
  ) {
    throw new Error("Forma de pagamento inválida.");
  }

  return {
    baseSubtotalInCents,
    subtotalInCents,
    deliveryFeeInCents,
    orderTotalInCents,

    rateBps: commissionRateBps,
    amountInCents: commissionAmountInCents,

    currency: "BRL",
    paymentMethod,
    status: CommissionStatus.PENDING,
  };
}
