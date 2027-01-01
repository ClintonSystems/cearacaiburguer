import { NextResponse } from "next/server";

import { authorizeAdmin, validateRequestOrigin } from "@/lib/admin-api";
import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";
import {
  cancelUnpaidSplitPix,
  SplitPixCancellationError,
} from "@/lib/mercado-pago-split-pix-cancel";
import {
  cancelUnpaidTransparentPix,
  PixCancellationError,
} from "@/lib/pix-cancellation";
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
      { error: "Origem da requisição inválida." },
      { status: 403 },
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
        { error: "Restaurante não encontrado." },
        { status: 404 },
      );
    }

    const order = await db.order.findFirst({
      where: { id: orderId, restaurantId: restaurant.id },
      select: { paymentIntegration: true },
    });
    if (!order) {
      return NextResponse.json({ error: "Pedido não encontrado." }, { status: 404 });
    }

    const input = { orderId, restaurantId: restaurant.id, reason };
    if (process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION" &&
        order.paymentIntegration !== "CHECKOUT_TRANSPARENT_SPLIT") {
      return NextResponse.json(
        { error: "Operacao legada indisponivel no ambiente Split de producao." }, { status: 503 },
      );
    }

    const result = order.paymentIntegration === "CHECKOUT_TRANSPARENT_SPLIT"
      ? await cancelUnpaidSplitPix(input)
      : await cancelUnpaidTransparentPix(input);

    return NextResponse.json(
      {
        canceled: result.canceled,
        message: result.canceled
          ? "Pedido Pix cancelado."
          : "Cancelamento ainda não confirmado. Atualize o pedido e consulte novamente.",
      },
      {
        status: result.canceled ? 200 : 202,
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  } catch (error) {
    if (error instanceof PixCancellationError || error instanceof SplitPixCancellationError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }

    console.error("Falha ao confirmar cancelamento do Pix.");
    return NextResponse.json(
      { error: "Não foi possível confirmar o cancelamento. Consulte novamente." },
      { status: 500 },
    );
  }
}
