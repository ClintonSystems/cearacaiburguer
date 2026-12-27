import "server-only";

import {
  OrderPaymentMethod,
  PaymentStatus,
} from "@prisma/client";

import {
  buildMercadoPagoPixPayer,
  createMercadoPagoPixOrder,
} from "@/lib/mercado-pago-transparent";
import { reconcileCreatedTransparentPayment } from "@/lib/payment-reconciliation";
import { reservePayment } from "@/lib/payment-reservation";
import { db } from "@/lib/prisma";

interface CreatePixPaymentInput {
  slug: string;
  token: string;
  payerEmail: string;
}

const publicPaymentSelect = {
  id: true,
  status: true,
  amountInCents: true,
  currency: true,
  pixQrCode: true,
  pixQrCodeBase64: true,
  expiresAt: true,
} as const;

export class PixPaymentError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "PixPaymentError";
  }
}

export async function createPixPayment(
  input: CreatePixPaymentInput,
) {
  // Nenhuma reserva ou cobrança enquanto desativado.

  if (process.env.MP_TRANSPARENT_ENABLED !== "true") {
    throw new PixPaymentError(
      "O pagamento Pix transparente está desativado.",
      503,
    );
  }

  if (!process.env.MP_TRANSPARENT_ACCESS_TOKEN?.trim()) {
    throw new PixPaymentError(
      "O serviço de pagamento está indisponível.",
      503,
    );
  }

  if (typeof input.payerEmail !== "string") {
    throw new PixPaymentError("Informe um e-mail válido.");
  }

  const email = input.payerEmail.trim();

  if (
    email.length > 128 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new PixPaymentError("Informe um e-mail válido.");
  }

  // Reserva financeira protegida contra concorrência.

  const payer = buildMercadoPagoPixPayer(email);

  const reservation = await reservePayment({
    slug: input.slug,
    token: input.token,
    method: OrderPaymentMethod.PIX,
  });

  const payment = reservation.payment;

  const existing = await db.payment.findUniqueOrThrow({
    where: {
      id: payment.id,
    },

    select: {
      ...publicPaymentSelect,
      payerEmail: true,
      submissionStartedAt: true,
      providerOrderId: true,
      providerPaymentId: true,
    },
  });

  // Recuperar um Pix já gerado, sem criar nova cobrança.

  if (
    existing.status === PaymentStatus.PENDING &&
    existing.providerOrderId &&
    existing.providerPaymentId &&
    existing.pixQrCode &&
    existing.expiresAt &&
    existing.expiresAt.getTime() > Date.now()
  ) {
    if (existing.payerEmail !== email) {
      throw new PixPaymentError(
        "O e-mail não corresponde à solicitação original.",
        409,
      );
    }

    const savedPayment =
      await db.payment.findUniqueOrThrow({
        where: {
          id: payment.id,
        },

        select: publicPaymentSelect,
      });

    return {
      created: false,
      payment: savedPayment,
    };
  }

  // Não reenviar solicitações iniciadas ou desconhecidas.

  if (
    existing.submissionStartedAt ||
    existing.providerOrderId ||
    existing.providerPaymentId ||
    existing.status !== PaymentStatus.PENDING
  ) {
    throw new PixPaymentError(
      "O pagamento existente precisa ser consultado antes de uma nova tentativa.",
      409,
    );
  }

  const amount =
    (payment.amountInCents / 100).toFixed(2);

  const payload = {
    type: "online",
    processing_mode: "automatic",
    external_reference: payment.id,
    total_amount: amount,

    payer,

    transactions: {
      payments: [
        {
          amount,

          payment_method: {
            id: "pix",
            type: "bank_transfer",
          },

          expiration_time: "PT30M",
        },
      ],
    },
  };

  // Somente uma requisição pode conquistar
  // o direito de enviar este pagamento.

  const submissionStartedAt = new Date();

  const claimed = await db.payment.updateMany({
    where: {
      id: payment.id,
      status: PaymentStatus.PENDING,
      submissionStartedAt: null,
      providerOrderId: null,
      providerPaymentId: null,
      payerEmail: null,

      order: {
        status: "PENDING",
        paymentMethod: "PIX",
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
    throw new PixPaymentError(
      "Este pagamento já está sendo processado.",
      409,
    );
  }

  try {
    // Nenhuma transação do banco permanece aberta
    // durante a comunicação externa.

    const providerOrder =
      await createMercadoPagoPixOrder({
        paymentId: payment.id,
        amountInCents: payment.amountInCents,
        idempotencyKey: payment.idempotencyKey,
        payerEmail: email,
      });

    await reconcileCreatedTransparentPayment(
      payment.id,
      providerOrder,
      submissionStartedAt,
    );

    const savedPayment = await db.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: publicPaymentSelect,
    });

    return {
      created: true,
      payment: savedPayment,
    };
  } catch {
    // Uma falha de comunicação não significa
    // que a cobrança deixou de ser criada.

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
      // PROCESSING também impede novos envios.

      console.error(
        "Não foi possível atualizar o estado financeiro:",
        payment.id,
      );
    }

    throw new PixPaymentError(
      "Não foi possível confirmar a criação do Pix. O pagamento precisa ser conciliado.",
      409,
    );
  }
}
