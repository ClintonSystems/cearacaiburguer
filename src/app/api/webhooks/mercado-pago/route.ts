import { createHmac, timingSafeEqual } from "node:crypto";

import {
  OrderPaymentMethod,
  OrderStatus,
  PaymentIntegration,
} from "@prisma/client";
import { NextResponse } from "next/server";

import { recognizeApprovedCheckoutProPayment } from "@/lib/commission-recognition";
import { db } from "@/lib/prisma";

export const runtime = "nodejs";

interface MercadoPagoPayment {
  id: number;
  status: string;
  external_reference: string | null;
  transaction_amount: number;
  currency_id: string;
  preference_id: string | null;
}

function validateSignature(
  signature: string | null,
  requestId: string | null,
  dataId: string | null,
) {
  const secret = process.env.MP_WEBHOOK_SECRET;

  if (!secret || !signature || !requestId || !dataId) {
    return false;
  }

  const parts = Object.fromEntries(
    signature.split(",").map((part) => {
      const [key, ...values] = part.trim().split("=");
      return [key, values.join("=")];
    }),
  );

  const timestamp = parts.ts;
  const receivedHash = parts.v1;

  if (!timestamp || !receivedHash) return false;

  const timestampNumber = Number(timestamp);

  if (
    !Number.isSafeInteger(timestampNumber) ||
    Math.abs(Date.now() - timestampNumber * 1000) > 5 * 60 * 1000
  ) {
    return false;
  }

  const normalizedId = /^[a-zA-Z0-9]+$/.test(dataId)
    ? dataId.toLowerCase()
    : dataId;

  const manifest = `id:${normalizedId};request-id:${requestId};ts:${timestamp};`;

  const expectedHash = createHmac("sha256", secret)
    .update(manifest)
    .digest("hex");

  const received = Buffer.from(receivedHash, "hex");
  const expected = Buffer.from(expectedHash, "hex");

  return (
    /^[a-fA-F0-9]{64}$/.test(receivedHash) &&
    received.length === expected.length &&
    timingSafeEqual(received, expected)
  );
}

async function getPayment(paymentId: string): Promise<MercadoPagoPayment> {
  const accessToken = process.env.MP_ACCESS_TOKEN;

  if (!accessToken) {
    throw new Error("MP_ACCESS_TOKEN não configurado.");
  }

  const response = await fetch(
    `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Falha ao consultar pagamento no Mercado Pago: ${response.status}`,
    );
  }

  return (await response.json()) as MercadoPagoPayment;
}

export async function POST(request: Request) {
  try {
    const url = new URL(request.url);

    const dataId =
      url.searchParams.get("data.id") ?? url.searchParams.get("id");

    const signature = request.headers.get("x-signature");
    const requestId = request.headers.get("x-request-id");

    if (!validateSignature(signature, requestId, dataId)) {
      return NextResponse.json(
        { error: "Assinatura inválida." },
        { status: 401 },
      );
    }

    const body = await request.json().catch(() => null);

    if (
      body?.type !== "payment" &&
      url.searchParams.get("type") !== "payment"
    ) {
      return NextResponse.json({ received: true });
    }

    if (!dataId || !/^\d+$/.test(dataId)) {
      return NextResponse.json(
        { error: "Identificador do pagamento inválido." },
        { status: 400 },
      );
    }

    // A notificação é apenas um aviso.
    // O estado real vem da API do Mercado Pago.

    const payment = await getPayment(dataId);

    if (
      !Number.isSafeInteger(payment.id) ||
      payment.id <= 0 ||
      String(payment.id) !== dataId
    ) {
      return NextResponse.json(
        { error: "Identificador do pagamento divergente." },
        { status: 422 },
      );
    }

    if (!payment.external_reference) {
      return NextResponse.json({ received: true });
    }

    const orderId = Number(payment.external_reference);

    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      return NextResponse.json({ received: true });
    }

    const order = await db.order.findUnique({
      where: {
        id: orderId,
      },

      select: {
        id: true,
        total: true,
        status: true,
        paymentMethod: true,
        paymentIntegration: true,
        mercadoPagoPreferenceId: true,
        mercadoPagoPaymentId: true,
      },
    });

    if (!order) {
      return NextResponse.json({ received: true });
    }

    // Este webhook processa exclusivamente o Checkout Pro.

    if (
      order.paymentIntegration !== PaymentIntegration.CHECKOUT_PRO ||
      (order.paymentMethod !== OrderPaymentMethod.PIX &&
        order.paymentMethod !== OrderPaymentMethod.CARD)
    ) {
      return NextResponse.json({
        received: true,
        ignored: true,
      });
    }

    // Validação dos valores financeiros.

    const paymentAmountInCents = Math.round(payment.transaction_amount * 100);

    const orderAmountInCents = Math.round(order.total * 100);

    if (
      payment.currency_id !== "BRL" ||
      !Number.isSafeInteger(paymentAmountInCents) ||
      !Number.isSafeInteger(orderAmountInCents) ||
      paymentAmountInCents <= 0 ||
      orderAmountInCents <= 0 ||
      paymentAmountInCents !== orderAmountInCents
    ) {
      console.error(
        `Pagamento ${payment.id}: valor ou moeda divergente do pedido ${order.id}.`,
      );

      return NextResponse.json(
        { error: "Dados do pagamento divergentes." },
        { status: 422 },
      );
    }

    // Preserva a validação da preferência existente.

    if (
      !order.mercadoPagoPreferenceId ||
      payment.preference_id !== order.mercadoPagoPreferenceId
    ) {
      return NextResponse.json(
        { error: "Preferência de pagamento divergente." },
        { status: 422 },
      );
    }

    const paymentId = String(payment.id);

    // Impede a substituição de um pagamento já vinculado.

    if (
      order.mercadoPagoPaymentId &&
      order.mercadoPagoPaymentId !== paymentId
    ) {
      console.warn(
        `Pedido ${order.id}: outro pagamento recebido (${paymentId}). Necessária conciliação financeira.`,
      );

      return NextResponse.json({
        received: true,
        ignored: true,
        reconciliationRequired: true,
      });
    }

    // Pagamento aprovado.

    if (payment.status === "approved") {
      const recognized = await db.$transaction(async (tx) => {
        return recognizeApprovedCheckoutProPayment(tx, order.id, paymentId);
      });

      if (!recognized) {
        const currentOrder = await db.order.findUnique({
          where: { id: order.id },
          select: {
            mercadoPagoPaymentId: true,
          },
        });

        if (currentOrder?.mercadoPagoPaymentId !== paymentId) {
          console.warn(
            `Pedido ${order.id}: pagamento aprovado não vinculado (${paymentId}). Necessária conciliação financeira.`,
          );

          return NextResponse.json({
            received: true,
            reconciliationRequired: true,
            paymentStatus: payment.status,
          });
        }
      }

      return NextResponse.json({
        received: true,
        paymentStatus: payment.status,
        paymentRecognized: recognized,
      });
    }

    // Tentativas recusadas ou canceladas.
    // Não cancelam automaticamente a comissão.

    if (["rejected", "cancelled"].includes(payment.status)) {
      await db.order.updateMany({
        where: {
          id: order.id,
          status: OrderStatus.PENDING,
          mercadoPagoPaymentId: null,

          paymentIntegration: PaymentIntegration.CHECKOUT_PRO,

          paymentMethod: {
            in: [OrderPaymentMethod.PIX, OrderPaymentMethod.CARD],
          },
        },

        data: {
          status: OrderStatus.PAYMENT_FAILED,
        },
      });
    }

    // Estornos e chargebacks exigem tratamento financeiro
    // específico. Não devem ser confundidos com recusas.

    if (["refunded", "charged_back"].includes(payment.status)) {
      console.warn(
        `Pedido ${order.id}: evento financeiro ${payment.status} no pagamento ${paymentId}. Necessária conciliação financeira.`,
      );

      return NextResponse.json({
        received: true,
        paymentStatus: payment.status,
        reconciliationRequired: true,
      });
    }

    return NextResponse.json({
      received: true,
      paymentStatus: payment.status,
    });
  } catch (error) {
    console.error("Erro no webhook Mercado Pago:", error);

    return NextResponse.json(
      {
        error: "Erro ao processar notificação.",
      },
      { status: 500 },
    );
  }
}
