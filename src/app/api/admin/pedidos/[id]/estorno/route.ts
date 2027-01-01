import { NextResponse } from "next/server";

import { authorizeAdmin, validateRequestOrigin } from "@/lib/admin-api";
import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";
import { requestSplitOrderRefund, SplitRefundError } from "@/lib/mercado-pago-split-refund";
import { OrderRefundError, requestOrderRefund } from "@/lib/order-refund";
import { db } from "@/lib/prisma";

export const runtime = "nodejs";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const unauthorized = await authorizeAdmin();
  if (unauthorized) return unauthorized;

  if (!validateRequestOrigin(request) && !isCheckoutSandboxOrigin(request)) {
    return NextResponse.json(
      { error: "Origem da requisição inválida." }, { status: 403 },
    );
  }

  try {
    const { id } = await context.params;
    const orderId = Number(id);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    }
    const body = await request.json().catch(() => null);
    const reason = typeof body?.cancelReason === "string" ? body.cancelReason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      return NextResponse.json(
        { error: "Informe um motivo entre 3 e 500 caracteres." },
        { status: 400 },
      );
    }

    const restaurant = await db.restaurant.findFirst({ select: { id: true } });
    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurante não encontrado." }, { status: 404 },
      );
    }

    const order = await db.order.findFirst({
      where: { id: orderId, restaurantId: restaurant.id },
      select: { paymentIntegration: true },
    });
    if (!order) {
      return NextResponse.json({ error: "Pedido não encontrado." }, { status: 404 });
    }

    if (process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION" &&
        order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT") {
      return NextResponse.json(
        { error: "Operacao legada indisponivel no ambiente Split de producao." }, { status: 503 },
      );
    }

    const result = order.paymentIntegration === "CHECKOUT_TRANSPARENT_SPLIT"
      ? await requestSplitOrderRefund(orderId, restaurant.id, reason)
      : await requestOrderRefund(orderId, restaurant.id, reason);
    return NextResponse.json({
      refunded: result.refunded,
      message: result.refunded
        ? "Pedido cancelado e estorno confirmado."
        : "Estorno em verificação. Consulte novamente em instantes. Não faça uma devolução paralela.",
    }, { status: result.refunded ? 200 : 202 });
  } catch (error) {
    if (error instanceof OrderRefundError || error instanceof SplitRefundError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error("Falha na conciliação do estorno.");
    return NextResponse.json(
      { error: "Não foi possível confirmar o estorno. Atualize o pedido e consulte novamente." },
      { status: 500 },
    );
  }
}
