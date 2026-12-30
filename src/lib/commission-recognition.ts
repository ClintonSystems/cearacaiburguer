import "server-only";

import {
  CommissionStatus,
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  type Prisma,
} from "@prisma/client";

export async function assertPendingTransparentCommission(
  tx: Prisma.TransactionClient,
  orderId: number,
  method: OrderPaymentMethod,
  amountInCents: number,
): Promise<boolean> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      commissionExpected: true,
      commission: true,
    },
  });

  if (!order) {
    throw new Error("Pedido inexistente.");
  }

  const commission = order.commission;

  if (!commission) {
    if (order.commissionExpected === true) {
      throw new Error("Comissão obrigatória ausente.");
    }

    return false;
  }

  if (
    order.commissionExpected === false ||
    commission.status !== CommissionStatus.PENDING ||
    commission.recognizedAt !== null ||
    commission.canceledAt !== null ||
    commission.currency !== "BRL" ||
    commission.paymentMethod !== method ||
    commission.orderTotalInCents !== amountInCents ||
    !Number.isSafeInteger(commission.amountInCents) ||
    commission.amountInCents < 0 ||
    commission.amountInCents > amountInCents
  ) {
    throw new Error("Comissão financeiramente inconsistente.");
  }

  return true;
}

export async function recognizeTransparentOrderCommission(
  tx: Prisma.TransactionClient,
  orderId: number,
  recognizedAt: Date,
  method: OrderPaymentMethod,
  amountInCents: number,
): Promise<void> {
  const expected = await assertPendingTransparentCommission(
    tx,
    orderId,
    method,
    amountInCents,
  );

  if (!expected) return;

  const updated = await tx.commission.updateMany({
    where: {
      orderId,
      status: CommissionStatus.PENDING,
      recognizedAt: null,
      canceledAt: null,
    },
    data: {
      status: CommissionStatus.RECOGNIZED,
      recognizedAt,
    },
  });

  if (updated.count !== 1) {
    throw new Error("Conflito no reconhecimento da comissão.");
  }
}

export async function recognizeOrderCommission(
  tx: Prisma.TransactionClient,
  orderId: number,
  recognizedAt: Date,
): Promise<void> {
  await tx.commission.updateMany({
    where: {
      orderId,
      status: CommissionStatus.PENDING,
    },

    data: {
      status: CommissionStatus.RECOGNIZED,
      recognizedAt,
    },
  });
}

export async function cancelPendingOrderCommission(
  tx: Prisma.TransactionClient,
  orderId: number,
  canceledAt: Date,
): Promise<void> {
  await tx.commission.updateMany({
    where: {
      orderId,
      status: CommissionStatus.PENDING,
    },

    data: {
      status: CommissionStatus.CANCELED,
      canceledAt,
    },
  });
}

export async function recognizeApprovedCheckoutProPayment(
  tx: Prisma.TransactionClient,
  orderId: number,
  paymentId: string,
): Promise<boolean> {
  const now = new Date();

  const updated = await tx.order.updateMany({
    where: {
      id: orderId,

      status: {
        in: [
          OrderStatus.PENDING,
          OrderStatus.PAYMENT_FAILED,
        ],
      },

      paymentIntegration: PaymentIntegration.CHECKOUT_PRO,

      paymentMethod: {
        in: [
          OrderPaymentMethod.PIX,
          OrderPaymentMethod.CARD,
        ],
      },

      OR: [
        {
          mercadoPagoPaymentId: null,
        },
        {
          mercadoPagoPaymentId: paymentId,
        },
      ],
    },

    data: {
      status: OrderStatus.PAYMENT_CONFIRMED,
      mercadoPagoPaymentId: paymentId,
    },
  });

  if (updated.count !== 1) {
    return false;
  }

  await recognizeOrderCommission(
    tx,
    orderId,
    now,
  );

  return true;
}
