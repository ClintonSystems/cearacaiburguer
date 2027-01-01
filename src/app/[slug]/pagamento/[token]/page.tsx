import { PaymentIntegration } from "@prisma/client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { selectSplitCheckoutPublicKey } from "@/lib/mercado-pago-oauth-environment";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import { canStartSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { db } from "@/lib/prisma";

import CardPayment from "./components/CardPayment";
import PixPayment from "./components/PixPayment";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pagamento do pedido",
  robots: {
    index: false,
    follow: false,
  },
  referrer: "no-referrer",
};

interface PaymentPageProps {
  params: Promise<{
    slug: string;
    token: string;
  }>;
}

function formatCurrency(value: number) {
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export default async function PaymentPage({ params }: PaymentPageProps) {
  const { slug, token } = await params;

  // Validação do token individual do pedido.

  const validToken =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      token,
    );

  if (!validToken) {
    notFound();
  }

  // Consulta segura do pedido.

  const order = await db.order.findFirst({
    where: {
      accessToken: token,

      restaurant: {
        slug,
      },
    },

    select: {
      id: true,
      total: true,
      deliveryFee: true,
      status: true,
      paymentMethod: true,
      paymentIntegration: true,
      mercadoPagoPreferenceId: true,
      mercadoPagoPaymentId: true,

      restaurant: {
        select: {
          id: true,
          name: true,
        },
      },

      orderProducts: {
        select: {
          id: true,
          quantity: true,
          price: true,

          product: {
            select: {
              name: true,
            },
          },
        },
      },
    },
  });

  if (!order) {
    notFound();
  }

  const isSplitCheckout =
    order.paymentIntegration ===
    PaymentIntegration.CHECKOUT_TRANSPARENT_SPLIT;

  const paymentPublicKey = isSplitCheckout
    ? canStartSplitCharge(Math.round(order.total * 100))
      ? await getSplitSellerCredential(order.restaurant.id)
          .then(credential => selectSplitCheckoutPublicKey(credential, process.env))
          .catch(() => null)
      : null
    : process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION"
      ? null
      : process.env.NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY?.trim() || null;

  if (
    (
      order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT ||
      isSplitCheckout
    ) &&
    (
      order.status === "REFUND_PENDING" ||
      order.status === "CANCELED" ||
      order.status === "PAYMENT_FAILED"
    )
  ) {
    const failedPayment =
      order.status === "PAYMENT_FAILED"
        ? await db.payment.findFirst({
            where: { orderId: order.id },
            orderBy: { createdAt: "desc" },
            select: { status: true },
          })
        : null;

    const refunded = order.status === "CANCELED" && Boolean(
      await db.payment.findFirst({
        where: { orderId: order.id, status: "REFUNDED" },
        select: { id: true },
      }),
    );

    return (
      <main className="mx-auto max-w-lg space-y-4 px-4 py-12">
        <div className="rounded-2xl border bg-white p-6 text-center">
          <h1 className="text-xl font-bold">
            {order.status === "REFUND_PENDING"
              ? "Estorno em verificação"
              : order.status === "PAYMENT_FAILED"
                ? failedPayment?.status === "REJECTED"
                  ? "Pagamento recusado"
                  : failedPayment?.status === "EXPIRED"
                    ? "Prazo do pagamento encerrado"
                    : failedPayment?.status === "CANCELED"
                      ? "Pagamento cancelado"
                      : "Pagamento não concluído"
                : "Pedido cancelado"}
          </h1>
          <p className="mt-2 text-sm text-gray-600">Pedido #{order.id}</p>
          <p className="mt-4 text-sm text-gray-700">
            {refunded
              ? "O Mercado Pago confirmou o estorno. O crédito seguirá o prazo do meio de pagamento."
              : order.status === "REFUND_PENDING"
                ? "Aguarde a confirmação da devolução. Não faça outro pagamento."
                : order.status === "PAYMENT_FAILED"
                  ? "O pagamento não foi concluído. Não realize outra transferência para este pedido."
                  : "Este pedido foi cancelado."}
          </p>
          {order.status === "REFUND_PENDING" && (
            <p className="mt-4 text-xs text-gray-500">
              Atualize a página para consultar novamente.
            </p>
          )}
        </div>
      </main>
    );
  }


  const trackingUrl =
    `/${encodeURIComponent(slug)}/orders/` + encodeURIComponent(token);

  const isOnlinePayment =
    order.paymentMethod === "PIX" || order.paymentMethod === "CARD";

  const isTransparentCheckout =
    order.paymentIntegration === PaymentIntegration.CHECKOUT_TRANSPARENT ||
    isSplitCheckout;

  const hasLegacyCheckout =
    order.paymentIntegration === PaymentIntegration.CHECKOUT_PRO ||
    Boolean(order.mercadoPagoPreferenceId || order.mercadoPagoPaymentId);

  // Somente pedidos explicitamente vinculados ao Checkout
  // Transparente podem utilizar o novo fluxo de pagamento.

  const canStartPayment =
    isTransparentCheckout &&
    order.status === "PENDING" &&
    isOnlinePayment &&
    !hasLegacyCheckout;

  const subtotalInCents = order.orderProducts.reduce(
    (sum, item) => sum + Math.round(item.price * 100) * item.quantity,
    0,
  );

  const subtotal = subtotalInCents / 100;

  const paymentMethodLabel =
    order.paymentMethod === "PIX"
      ? "Pix"
      : order.paymentMethod === "CARD"
        ? "Cartão"
        : order.paymentMethod === "CASH_ON_DELIVERY"
          ? "Dinheiro"
          : "Não informado";

  return (
    <main className="min-h-dvh bg-gray-50 px-4 py-8">
      <div className="mx-auto max-w-lg space-y-5">
        {/* Cabeçalho */}

        <header className="space-y-2 text-center">
          <p className="text-sm font-medium text-muted-foreground">
            {order.restaurant.name}
          </p>

          <h1 className="text-2xl font-bold">Pagamento do pedido</h1>

          <p className="text-sm text-muted-foreground">Pedido #{order.id}</p>
        </header>

        {/* Resumo do pedido */}

        <section className="space-y-4 rounded-2xl border bg-white p-5 shadow-sm">
          <h2 className="font-semibold">Resumo do pedido</h2>

          <div className="space-y-3">
            {order.orderProducts.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 text-sm"
              >
                <span className="min-w-0 break-words">
                  {item.quantity}x {item.product.name}
                </span>

                <span className="shrink-0 font-medium">
                  {formatCurrency(
                    (Math.round(item.price * 100) * item.quantity) / 100,
                  )}
                </span>
              </div>
            ))}
          </div>

          <div className="space-y-3 border-t pt-4">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Subtotal</span>

              <span>{formatCurrency(subtotal)}</span>
            </div>

            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Taxa de entrega</span>

              <span>
                {order.deliveryFee === 0
                  ? "Grátis"
                  : formatCurrency(order.deliveryFee)}
              </span>
            </div>

            <div className="flex items-center justify-between border-t pt-3">
              <span className="font-semibold">Total do pedido</span>

              <span className="text-2xl font-bold text-red-600">
                {formatCurrency(order.total)}
              </span>
            </div>
          </div>
        </section>

        {/* Forma de pagamento */}

        <section className="space-y-4 rounded-2xl border bg-white p-5 shadow-sm">
          <h2 className="font-semibold">Forma de pagamento</h2>

          <div className="rounded-xl border border-red-200 bg-red-50 p-4">
            <p className="font-semibold text-red-800">{paymentMethodLabel}</p>
          </div>

          {isTransparentCheckout &&
          order.paymentMethod === "PIX" &&
          !hasLegacyCheckout ? (
            <PixPayment
              key={order.id}
              isSplit={isSplitCheckout}
              slug={slug}
              token={token}
              trackingUrl={trackingUrl}
            />
          ) : isTransparentCheckout &&
          order.paymentMethod === "CARD" &&
          !hasLegacyCheckout ? (
            <CardPayment
              key={order.id}
              isSplit={isSplitCheckout}
              publicKey={paymentPublicKey}
              slug={slug}
              token={token}
              trackingUrl={trackingUrl}
            />
          ) : canStartPayment ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-sm text-amber-800">
                O pagamento transparente está em desenvolvimento. Nenhuma
                cobrança será realizada nesta página por enquanto.
              </p>
            </div>
          ) : (
            <div className="rounded-xl border bg-gray-50 p-4">
              <p className="text-sm text-muted-foreground">
                {hasLegacyCheckout &&
                order.status === "PENDING" &&
                isOnlinePayment
                  ? "Este pedido já está vinculado à integração anterior de pagamento."
                  : "Este pedido não está disponível para iniciar um novo pagamento online."}
              </p>
            </div>
          )}
        </section>

        {/* Acompanhamento */}

        <Link
          href={trackingUrl}
          className="flex w-full items-center justify-center rounded-full border bg-white px-4 py-3 text-sm font-semibold transition-colors hover:bg-gray-100"
        >
          Acompanhar meu pedido
        </Link>
      </div>
    </main>
  );
}
