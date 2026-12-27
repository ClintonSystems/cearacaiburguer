import "server-only";

import {
  CommissionStatus,
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
  type Prisma,
} from "@prisma/client";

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
