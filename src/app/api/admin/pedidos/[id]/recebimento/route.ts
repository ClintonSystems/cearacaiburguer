import {
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
} from "@prisma/client";
import { NextResponse } from "next/server";

import {
  authorizeAdmin,
  validateRequestOrigin,
} from "@/lib/admin-api";
import {
  recognizeOrderCommission,
} from "@/lib/commission-recognition";
import { db } from "@/lib/prisma";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const ALLOWED_STATUSES: OrderStatus[] = [
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.FINISHED,
];

export async function POST(
  request: Request,
  context: RouteContext,
) {
  const unauthorized = await authorizeAdmin();

  if (unauthorized) return unauthorized;

  if (!validateRequestOrigin(request)) {
    return NextResponse.json(
      { error: "Origem da requisição inválida." },
      { status: 403 },
    );
  }

  try {
    const { id } = await context.params;

    const orderId = Number(id);

    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      return NextResponse.json(
        { error: "Pedido inválido." },
        { status: 400 },
      );
    }

    const restaurant = await db.restaurant.findFirst({
      select: {
        id: true,
      },
    });

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurante não encontrado." },
        { status: 404 },
      );
    }

    const now = new Date();

    const result = await db.$transaction(async (tx) => {
      const where = {
        id: orderId,
        restaurantId: restaurant.id,
        paymentMethod: OrderPaymentMethod.CASH_ON_DELIVERY,
        paymentIntegration: PaymentIntegration.OFFLINE,

        status: {
          in: ALLOWED_STATUSES,
        },
      };

      const updated = await tx.order.updateMany({
        where: {
          ...where,
          cashReceivedAt: null,
        },

        data: {
          cashReceivedAt: now,
        },
      });

      const order = await tx.order.findFirst({
        where,

        select: {
          id: true,
          total: true,
          cashReceivedAt: true,
        },
      });

      if (!order || !order.cashReceivedAt) {
        return null;
      }

      if (updated.count === 1) {
        await recognizeOrderCommission(
          tx,
          order.id,
          order.cashReceivedAt,
        );
      }

      return {
        order,
        alreadyConfirmed: updated.count === 0,
      };
    });

    if (!result) {
      return NextResponse.json(
        {
          error:
            "Pedido não encontrado ou recebimento não permitido.",
        },
        { status: 409 },
      );
    }

    return NextResponse.json({
      message: result.alreadyConfirmed
        ? "Recebimento já confirmado."
        : "Recebimento em dinheiro confirmado com sucesso!",

      order: result.order,

      alreadyConfirmed: result.alreadyConfirmed,
    });
  } catch (error) {
    console.error(
      "Erro ao confirmar recebimento em dinheiro:",
      error,
    );

    return NextResponse.json(
      {
        error: "Não foi possível confirmar o recebimento.",
      },
      { status: 500 },
    );
  }
}
