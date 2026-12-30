import "server-only";

import {
  CommissionAdjustmentType,
  CommissionSettlementStatus,
  CommissionStatus,
} from "@prisma/client";

import { db } from "@/lib/prisma";

export async function getCommissionFinancialSummary(
  restaurantId: string,
) {
  const commissions = await db.commission.findMany({
    where: {
      order: {
        restaurantId,
      },
    },

    select: {
      id: true,
      orderId: true,
      subtotalInCents: true,
      baseSubtotalInCents: true,
      deliveryFeeInCents: true,
      orderTotalInCents: true,
      rateBps: true,
      amountInCents: true,
      paymentMethod: true,
      status: true,
      createdAt: true,
      recognizedAt: true,
      canceledAt: true,

      order: {
        select: {
          paymentIntegration: true,
          payments: {
            where: {
              OR: [
                { refundReviewRequired: true },
                {
                  refunds: {
                    some: {
                      classificationStatus: "PENDING_REVIEW",
                    },
                  },
                },
              ],
            },
            select: { id: true },
            take: 1,
          },
        },
      },

      settlements: {
        where: {
          status: {
            in: [
              CommissionSettlementStatus.CONFIRMED,
              CommissionSettlementStatus.PENDING,
            ],
          },
        },

        select: {
          amountInCents: true,
          status: true,
        },
      },

      adjustments: {
        select: {
          amountInCents: true,
          type: true,
        },
      },
    },

    orderBy: {
      createdAt: "desc",
    },
  });

  const summary = {
    totalCommissions: commissions.length,
    pendingInCents: 0,
    recognizedInCents: 0,
    canceledInCents: 0,
    receivedInCents: 0,
    adjustmentsInCents: 0,
    settlementAdjustmentsInCents: 0,
    balanceInCents: 0,
    splitBalanceInCents: 0,
    manualBalanceInCents: 0,
  };

  const items = commissions.map((commission) => {
    const isSplit =
      commission.order.paymentIntegration ===
      "CHECKOUT_TRANSPARENT_SPLIT";
    const receivedInCents = commission.settlements
      .filter(
        (settlement) =>
          settlement.status === CommissionSettlementStatus.CONFIRMED,
      )
      .reduce(
        (sum, settlement) => sum + settlement.amountInCents,
        0,
      );

    const pendingSettlementInCents = commission.settlements
      .filter(
        (settlement) =>
          settlement.status === CommissionSettlementStatus.PENDING,
      )
      .reduce(
        (sum, settlement) => sum + settlement.amountInCents,
        0,
      );

    const adjustmentsInCents = commission.adjustments
      .filter(
        (adjustment) =>
          adjustment.type !==
          CommissionAdjustmentType.SETTLEMENT_REVERSAL,
      )
      .reduce(
        (sum, adjustment) => sum + adjustment.amountInCents,
        0,
      );

    const settlementAdjustmentsInCents =
      commission.adjustments
        .filter(
          (adjustment) =>
            adjustment.type ===
            CommissionAdjustmentType.SETTLEMENT_REVERSAL,
        )
        .reduce(
          (sum, adjustment) => sum + adjustment.amountInCents,
          0,
        );

    const recognizedInCents =
      commission.status === CommissionStatus.RECOGNIZED
        ? commission.amountInCents
        : 0;

    const netReceivedInCents =
      receivedInCents + settlementAdjustmentsInCents;

    const balanceInCents =
      recognizedInCents +
      adjustmentsInCents -
      netReceivedInCents;

    if (commission.status === CommissionStatus.PENDING) {
      summary.pendingInCents += commission.amountInCents;
    }

    if (commission.status === CommissionStatus.CANCELED) {
      summary.canceledInCents += commission.amountInCents;
    }

    summary.recognizedInCents += recognizedInCents;
    summary.receivedInCents += netReceivedInCents;
    summary.adjustmentsInCents += adjustmentsInCents;

    summary.settlementAdjustmentsInCents +=
      settlementAdjustmentsInCents;

    summary.balanceInCents += balanceInCents;

    if (isSplit) {
      summary.splitBalanceInCents += balanceInCents;
    } else {
      summary.manualBalanceInCents += balanceInCents;
    }

    const refundReviewRequired =
      commission.order.payments.length > 0;

    return {
      id: commission.id,
      refundReviewRequired,
      isSplit,
      orderId: commission.orderId,
      subtotalInCents: commission.subtotalInCents,
      baseSubtotalInCents: commission.baseSubtotalInCents,
      deliveryFeeInCents: commission.deliveryFeeInCents,
      orderTotalInCents: commission.orderTotalInCents,
      rateBps: commission.rateBps,
      amountInCents: commission.amountInCents,
      paymentMethod: commission.paymentMethod,
      status: commission.status,
      createdAt: commission.createdAt,
      recognizedAt: commission.recognizedAt,
      canceledAt: commission.canceledAt,
      recognizedInCents,
      receivedInCents: netReceivedInCents,
      adjustmentsInCents,
      settlementAdjustmentsInCents,
      balanceInCents,
      availableInCents:
        !isSplit &&
        !refundReviewRequired &&
        commission.status === CommissionStatus.RECOGNIZED &&
        commission.recognizedAt &&
        netReceivedInCents >= 0
          ? Math.max(0, balanceInCents - pendingSettlementInCents)
          : 0,
    };
  });

  return {
    summary,
    commissions: items,
  };
}
