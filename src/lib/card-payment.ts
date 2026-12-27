import "server-only";

import {
  OrderPaymentMethod,
  PaymentStatus,
} from "@prisma/client";

import { isValidCardInstallments } from "@/lib/card-installments";
import { createMercadoPagoCardOrder } from "@/lib/mercado-pago-transparent";
import { reconcileCreatedTransparentPayment } from "@/lib/payment-reconciliation";
import { reservePayment } from "@/lib/payment-reservation";
import { db } from "@/lib/prisma";

interface CardPaymentInput {
  slug: string;
  token: string;
  payerEmail: string;
  cardToken: string;
  paymentMethodId: string;
  paymentType: "credit_card" | "debit_card";
  installments: number;
}

export class CardPaymentError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "CardPaymentError";
  }
}

const publicPaymentSelect = {
  id: true,
  status: true,
  amountInCents: true,
  currency: true,
  approvedAt: true,
} as const;

export async function createCardPayment(
  input: CardPaymentInput,
) {
  if (
    process.env.MP_TRANSPARENT_ENABLED !== "true" ||
    process.env.MP_TRANSPARENT_CARD_ENABLED !== "true"
  ) {
    throw new CardPaymentError(
      "O pagamento com cartão está desativado.",
      503,
    );
  }

  if (!process.env.MP_TRANSPARENT_ACCESS_TOKEN?.trim()) {
    throw new CardPaymentError(
      "Serviço de pagamento indisponível.",
      503,
    );
  }

  const email = input.payerEmail.trim();

  if (
    email.length > 128 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new CardPaymentError("E-mail inválido.");
  }

  if (
    !/^[a-zA-Z0-9_-]{32,33}$/.test(input.cardToken) ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(input.paymentMethodId) ||
    !["credit_card", "debit_card"].includes(
      input.paymentType,
    ) ||
    !isValidCardInstallments(input.paymentType, input.installments)
  ) {
    throw new CardPaymentError(
      "Dados do pagamento inválidos.",
    );
  }

  const reservation = await reservePayment({
    slug: input.slug,
    token: input.token,
    method: OrderPaymentMethod.CARD,
  });

  const payment = reservation.payment;

  if (payment.status !== PaymentStatus.PENDING) {
    throw new CardPaymentError(
      "Já existe um pagamento que precisa ser consultado.",
      409,
    );
  }

  const amount =
    (payment.amountInCents / 100).toFixed(2);

  // Armazenar somente os dados não sensíveis.
  // O token do cartão não será persistido.

  const payload = {
    type: "online",
    processing_mode: "automatic",
    external_reference: payment.id,
    total_amount: amount,

    payer: {
      email,
    },

    transactions: {
      payments: [
        {
          amount,

          payment_method: {
            id: input.paymentMethodId,
            type: input.paymentType,
            installments: input.installments,
          },
        },
      ],
    },
  };

  const submissionStartedAt = new Date();

  // Apenas uma requisição pode enviar o pagamento.

  const claimed = await db.payment.updateMany({
    where: {
      id: payment.id,
      method: OrderPaymentMethod.CARD,
      status: PaymentStatus.PENDING,
      submissionStartedAt: null,
      providerOrderId: null,
      providerPaymentId: null,
      payerEmail: null,

      order: {
        status: "PENDING",
        paymentMethod: "CARD",
        paymentIntegration: "CHECKOUT_TRANSPARENT",
        mercadoPagoPreferenceId: null,
        mercadoPagoPaymentId: null,
      },
    },

    data: {
      status: PaymentStatus.PROCESSING,
      payerEmail: email,
      providerRequestPayload: payload,
      submissionStartedAt,
    },
  });

  if (claimed.count !== 1) {
    throw new CardPaymentError(
      "Este pagamento já foi iniciado.",
      409,
    );
  }

  try {
    const providerOrder =
      await createMercadoPagoCardOrder({
        paymentId: payment.id,
        amountInCents: payment.amountInCents,
        idempotencyKey: payment.idempotencyKey,
        payerEmail: email,
        cardToken: input.cardToken,
        paymentMethodId: input.paymentMethodId,
        paymentType: input.paymentType,
        installments: input.installments,
      });

    await reconcileCreatedTransparentPayment(
      payment.id,
      providerOrder,
      submissionStartedAt,
    );

    return db.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: publicPaymentSelect,
    });
  } catch {
    try {
      await db.payment.updateMany({
        where: {
          id: payment.id,
          status: PaymentStatus.PROCESSING,
          submissionStartedAt,
          providerOrderId: null,
          providerPaymentId: null,
        },

        data: {
          status: PaymentStatus.UNKNOWN,
        },
      });
    } catch {
      console.error(
        "Falha ao atualizar estado financeiro:",
        payment.id,
      );
    }

    throw new CardPaymentError(
      "Não foi possível confirmar o pagamento. Consulte a situação antes de tentar novamente.",
      409,
    );
  }
}
