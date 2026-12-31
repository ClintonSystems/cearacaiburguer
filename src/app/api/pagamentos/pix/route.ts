import {
  OrderPaymentMethod,
  PaymentIntegration,
  PaymentStatus,
} from "@prisma/client";
import { NextResponse } from "next/server";

import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";
import { canStartSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { refreshPendingTransparentPayment } from "@/lib/payment-reconciliation";
import {
  createPixPayment,
  PixPaymentError,
} from "@/lib/pix-payment";
import { db } from "@/lib/prisma";
import {
  createSplitCheckoutPayment,
  refreshPendingSplitCheckoutPayment,
  SplitCheckoutPaymentError,
} from "@/lib/split-checkout-payment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,

    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function validSlug(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 150 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

function validToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_REGEX.test(value)
  );
}

async function findPixOrder(
  slug: string,
  token: string,
) {
  return db.order.findFirst({
    where: {
      accessToken: token,

      restaurant: {
        slug,
      },

      paymentMethod: OrderPaymentMethod.PIX,

      paymentIntegration: {
        in: [
          PaymentIntegration.CHECKOUT_TRANSPARENT,
          PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT,
        ],
      },

      mercadoPagoPreferenceId: null,
      mercadoPagoPaymentId: null,
    },

    select: {
      id: true,
      status: true,
      paymentIntegration: true,
      total: true,
    },
  });
}

// Consultar o pagamento existente.
// Esta operação não cria cobranças.

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);

    const slug = url.searchParams.get("slug");
    const token = url.searchParams.get("token");

    if (!validSlug(slug) || !validToken(token)) {
      return json(
        { error: "Dados do pedido inválidos." },
        400,
      );
    }

    let order = await findPixOrder(slug, token);

    if (!order) {
      return json(
        { error: "Pedido não encontrado." },
        404,
      );
    }

    if (
      order.status === "PENDING" &&
      (order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT ||
        process.env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION") &&
      await (
        order.paymentIntegration ===
          PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
          ? refreshPendingSplitCheckoutPayment(
              order.id,
              "PIX",
            )
          : refreshPendingTransparentPayment(
              order.id,
              OrderPaymentMethod.PIX,
            )
      )
    ) {
      order = await findPixOrder(slug, token);

      if (!order) {
        return json(
          { error: "Pedido não encontrado." },
          404,
        );
      }
    }

    const payment = await db.payment.findFirst({
      where: {
        orderId: order.id,
        method: OrderPaymentMethod.PIX,
      },

      orderBy: {
        createdAt: "desc",
      },

      select: {
        id: true,
        status: true,
        amountInCents: true,
        currency: true,
        splitEnvironment: true,
        pixQrCode: true,
        pixQrCodeBase64: true,
        expiresAt: true,
      },
    });

    if (!payment) {
      return json({
        orderStatus: order.status,
        payment: null,
        canStartPayment:
          order.status === "PENDING" &&
          process.env.MP_TRANSPARENT_ENABLED === "true" &&
          (
            order.paymentIntegration ===
              PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
              ? canStartSplitCharge(Math.round(order.total * 100))
              : process.env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION"
          ),
      });
    }

    const { splitEnvironment, ...publicPayment } = payment;
    const canDisplayPix =
      (order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
        ? splitEnvironment === process.env.MP_SPLIT_ENVIRONMENT
        : process.env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION") &&
      order.status === "PENDING" &&
      payment.status === PaymentStatus.PENDING &&
      Boolean(payment.pixQrCode) &&
      Boolean(
        payment.expiresAt &&
        payment.expiresAt.getTime() > Date.now(),
      );

    return json({
      orderStatus: order.status,

      canStartPayment: false,

      payment: {
        ...publicPayment,

        pixQrCode: canDisplayPix
          ? payment.pixQrCode
          : null,

        pixQrCodeBase64: canDisplayPix
          ? payment.pixQrCodeBase64
          : null,
      },
    });
  } catch {
    console.error(
      "Erro interno ao consultar pagamento Pix.",
    );

    return json(
      {
        error:
          "Não foi possível consultar o pagamento.",
      },
      500,
    );
  }
}

// Solicitar a geração de um pagamento Pix.

export async function POST(request: Request) {
  if (process.env.ORDERS_ENABLED !== "true") {
    return json(
      { error: "Novos pagamentos temporariamente indisponíveis." },
      503,
    );
  }

  if (
    process.env.MP_TRANSPARENT_ENABLED !== "true"
  ) {
    return json(
      {
        error:
          "O pagamento Pix transparente está desativado.",
      },
      503,
    );
  }

  const origin = request.headers.get("origin");

  if (
    (!origin || origin !== new URL(request.url).origin) &&
    !isCheckoutSandboxOrigin(request)
  ) {
    return json(
      { error: "Origem da requisição inválida." },
      403,
    );
  }

  const contentType =
    request.headers.get("content-type") || "";

  if (
    !contentType
      .toLowerCase()
      .startsWith("application/json")
  ) {
    return json(
      { error: "Formato de requisição inválido." },
      415,
    );
  }

  try {
    const body = await request.json().catch(() => null);

    if (
      !body ||
      !validSlug(body.slug) ||
      !validToken(body.token) ||
      typeof body.payerEmail !== "string" ||
      body.payerEmail.length > 128
    ) {
      return json(
        { error: "Dados de pagamento inválidos." },
        400,
      );
    }

    const payerEmail = body.payerEmail.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) {
      return json(
        { error: "Informe um e-mail válido." },
        400,
      );
    }

    const order = await findPixOrder(
      body.slug,
      body.token,
    );

    if (!order) {
      return json(
        { error: "Pedido não encontrado." },
        404,
      );
    }

    if (order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
      ? !canStartSplitCharge(Math.round(order.total * 100))
      : process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION") {
      return json({ error: "Pagamentos online indisponiveis." }, 503);
    }

    if (order.status !== "PENDING") {
      return json(
        {
          error:
            "Este pedido não está disponível para pagamento.",
        },
        409,
      );
    }

    const result =
      order.paymentIntegration ===
        PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
        ? await createSplitCheckoutPayment({
            method: "PIX",
            slug: body.slug,
            token: body.token,
            payerEmail,
            identification: body.identification,
          })
        : await createPixPayment({
            slug: body.slug,
            token: body.token,
            payerEmail,
          });

    const payment = result.payment;

    const currentOrder = await findPixOrder(
      body.slug,
      body.token,
    );

    const canDisplayPix =
      currentOrder?.status === "PENDING" &&
      payment.status === PaymentStatus.PENDING &&
      Boolean(payment.pixQrCode) &&
      Boolean(
        payment.expiresAt &&
        payment.expiresAt.getTime() > Date.now(),
      );

    return json(
      {
        message: result.created
          ? "Pagamento Pix criado."
          : "Pagamento existente recuperado.",

        created: result.created,

        payment: {
          ...payment,

          pixQrCode: canDisplayPix
            ? payment.pixQrCode
            : null,

          pixQrCodeBase64: canDisplayPix
            ? payment.pixQrCodeBase64
            : null,
        },
      },
      result.created ? 201 : 200,
    );
  } catch (error) {
    if (
      error instanceof PixPaymentError ||
      error instanceof SplitCheckoutPaymentError
    ) {
      return json(
        { error: error.message },
        error.status,
      );
    }

    console.error(
      "Erro interno ao solicitar pagamento Pix.",
    );

    return json(
      {
        error:
          "Não foi possível iniciar o pagamento. Consulte a situação do pedido antes de tentar novamente.",
      },
      500,
    );
  }
}
