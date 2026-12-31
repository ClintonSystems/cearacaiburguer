import {
  OrderPaymentMethod,
  PaymentIntegration,
} from "@prisma/client";
import { NextResponse } from "next/server";

import { isValidCardInstallments } from "@/lib/card-installments";
import {
  CardPaymentError,
  createCardPayment,
} from "@/lib/card-payment";
import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";
import { canStartSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { refreshPendingTransparentPayment } from "@/lib/payment-reconciliation";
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

function cardEnabled() {
  return (
    process.env.MP_TRANSPARENT_ENABLED === "true" &&
    process.env.MP_TRANSPARENT_CARD_ENABLED === "true"
  );
}

async function findCardOrder(
  slug: string,
  token: string,
) {
  return db.order.findFirst({
    where: {
      accessToken: token,

      restaurant: {
        slug,
      },

      paymentMethod: OrderPaymentMethod.CARD,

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

    let order = await findCardOrder(slug, token);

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
              "CARD",
            )
          : refreshPendingTransparentPayment(
              order.id,
              OrderPaymentMethod.CARD,
            )
      )
    ) {
      order = await findCardOrder(slug, token);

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
        method: OrderPaymentMethod.CARD,
      },

      orderBy: {
        createdAt: "desc",
      },

      select: {
        id: true,
        status: true,
        amountInCents: true,
        currency: true,
        approvedAt: true,
      },
    });

    return json({
      orderStatus: order.status,
      amountInCents: Math.round(order.total * 100),

      canStartPayment:
        cardEnabled() &&
        order.status === "PENDING" &&
        (
          order.paymentIntegration ===
            PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
            ? canStartSplitCharge(Math.round(order.total * 100))
            : process.env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION"
        ) &&
        !payment,

      payment,
    });
  } catch {
    console.error(
      "Erro ao consultar pagamento com cartão.",
    );

    return json(
      { error: "Não foi possível consultar o pagamento." },
      500,
    );
  }
}

export async function POST(request: Request) {
  if (process.env.ORDERS_ENABLED !== "true") {
    return json(
      { error: "Novos pagamentos temporariamente indisponíveis." },
      503,
    );
  }

  if (!cardEnabled()) {
    return json(
      { error: "Pagamento com cartão desativado." },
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
    contentType.split(";")[0].trim().toLowerCase() !==
    "application/json"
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
      body.payerEmail.length > 128 ||
      typeof body.cardToken !== "string" ||
      !/^[a-zA-Z0-9_-]{32,33}$/.test(body.cardToken) ||
      typeof body.paymentMethodId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(
        body.paymentMethodId,
      ) ||
      (
        body.paymentType !== "credit_card" &&
        body.paymentType !== "debit_card"
      ) ||
       !isValidCardInstallments(body.paymentType, body.installments)
    ) {
      return json(
        { error: "Dados de pagamento inválidos." },
        400,
      );
    }

    const order = await findCardOrder(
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
        { error: "Pedido indisponível para pagamento." },
        409,
      );
    }

    const input = {
      slug: body.slug,
      token: body.token,
      payerEmail: body.payerEmail,
      cardToken: body.cardToken,
      paymentMethodId: body.paymentMethodId,
      paymentType: body.paymentType,
      installments: body.installments,
    };

    const payment =
      order.paymentIntegration ===
        PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT
        ? (
            await createSplitCheckoutPayment({
              ...input,
              method: "CARD",
              identification: body.identification,
              issuerId: body.issuerId,
            })
          ).payment
        : await createCardPayment(input);

    return json(
      {
        message:
          "Solicitação recebida. Aguarde a confirmação do pagamento.",
        payment,
      },
      202,
    );
  } catch (error) {
    if (
      error instanceof CardPaymentError ||
      error instanceof SplitCheckoutPaymentError
    ) {
      return json(
        { error: error.message },
        error.status,
      );
    }

    // Nunca registrar o corpo da requisição
    // ou o token do cartão nos logs.

    console.error(
      "Erro interno ao solicitar pagamento com cartão.",
    );

    return json(
      {
        error:
          "Não foi possível confirmar a operação. Consulte o pagamento antes de tentar novamente.",
      },
      500,
    );
  }
}
