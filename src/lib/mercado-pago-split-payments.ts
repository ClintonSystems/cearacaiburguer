import "server-only";

import { isValidCardInstallments } from "@/lib/card-installments";
import { getSplitSellerCredential } from "@/lib/mercado-pago-split-connection";
import { requireSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { db } from "@/lib/prisma";

interface PayerIdentification {
  type: "CPF" | "CNPJ";
  number: string;
}

type SplitPaymentInput = {
  paymentId: string;
  submissionStartedAt: Date;
  identification: PayerIdentification;
} & (
  | {
      method: "PIX";
    }
  | {
      method: "CARD";
      cardToken: string;
      paymentMethodId: string;
      paymentType: "credit_card" | "debit_card";
      installments: number;
      issuerId?: string;
    }
);

export async function createMercadoPagoSplitPayment(
  input: SplitPaymentInput,
): Promise<unknown> {
  const config = requireSplitCharge();

  const payment = await db.payment.findUnique({
    where: {
      id: input.paymentId,
    },
    include: {
      order: {
        select: {
          status: true,
          paymentIntegration: true,
          paymentMethod: true,
          restaurant: {
            select: {
              id: true,
            },
          },
        },
      },
    },
  });

  if (
    !payment ||
    payment.status !== "PROCESSING" ||
    payment.method !== input.method ||
    payment.order.paymentMethod !== input.method ||
    payment.order.status !== "PENDING" ||
    payment.order.paymentIntegration !==
      "CHECKOUT_TRANSPARENT_SPLIT" ||
    payment.currency !== "BRL" ||
    payment.providerOrderId ||
    payment.providerPaymentId ||
    !payment.submissionStartedAt ||
    payment.submissionStartedAt.getTime() !==
      input.submissionStartedAt.getTime() ||
    !payment.payerEmail ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payment.payerEmail) ||
    !payment.splitConnectionId ||
    !payment.splitApplicationId ||
    !payment.splitSellerUserId ||
    payment.splitEnvironment !== config.environment
  ) {
    throw new Error("Reserva Split invalida.");
  }

  const fee = payment.splitFeeInCents;

  if (
    !Number.isSafeInteger(payment.amountInCents) ||
    payment.amountInCents <= 0 ||
    fee === null ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    fee >= payment.amountInCents
  ) {
    throw new Error("Valores Split inconsistentes.");
  }

  requireSplitCharge(payment.amountInCents);

  const credential = await getSplitSellerCredential(
    payment.order.restaurant.id,
    payment.splitEnvironment,
  );

  if (
    credential.connectionId !== payment.splitConnectionId ||
    credential.applicationId !== payment.splitApplicationId ||
    credential.sellerUserId !== payment.splitSellerUserId ||
    credential.environment !== payment.splitEnvironment
  ) {
    throw new Error("Vendedor Split divergente.");
  }

  const identification = input.identification;

  if (
    !identification ||
    !(
      (
        identification.type === "CPF" &&
        /^\d{11}$/.test(identification.number)
      ) ||
      (
        identification.type === "CNPJ" &&
        /^\d{14}$/.test(identification.number)
      )
    )
  ) {
    throw new Error("Identificacao do pagador invalida.");
  }

  const payload = {
    transaction_amount: payment.amountInCents / 100,
    application_fee: fee / 100,
    external_reference: payment.id,
    description: "Pedido de restaurante",
    payer: {
      email: payment.payerEmail,
      identification: {
        type: identification.type,
        number: identification.number,
      },
    },
  };

  let methodPayload: Record<string, unknown>;

  if (input.method === "PIX") {
    const started = payment.submissionStartedAt.getTime();

    if (Date.now() - started > 120000) {
      throw new Error("Reserva Pix antiga demais.");
    }

    methodPayload = {
      payment_method_id: "pix",
      date_of_expiration: new Date(
        started + 35 * 60 * 1000,
      ).toISOString(),
    };
  } else {
    if (
      !/^[a-zA-Z0-9_-]{32,33}$/.test(input.cardToken) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(input.paymentMethodId) ||
      input.paymentMethodId === "pix" ||
      !isValidCardInstallments(
        input.paymentType,
        input.installments,
      )
    ) {
      throw new Error("Dados do cartao invalidos.");
    }

    if (
      input.issuerId !== undefined &&
      !/^\d{1,12}$/.test(input.issuerId)
    ) {
      throw new Error("Emissor invalido.");
    }

    methodPayload = {
      token: input.cardToken,
      payment_method_id: input.paymentMethodId,
      installments: input.installments,
      ...(input.issuerId
        ? { issuer_id: Number(input.issuerId) }
        : {}),
    };
  }

  console.info(`[Split ${credential.environment}] Enviando pagamento:`, {
    method: input.method,
    amountInCents: payment.amountInCents,
    feeInCents: fee,
  });

  // Ultima barreira antes de qualquer efeito externo.
  requireSplitCharge(payment.amountInCents);
  const response = await fetch(
    "https://api.mercadopago.com/v1/payments",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Idempotency-Key": payment.idempotencyKey,
      },
      body: JSON.stringify({
        ...payload,
        ...methodPayload,
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );

  const data: unknown =
    await response.json().catch(() => null);

  function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object"
      ? value as Record<string, unknown>
      : {};
  }

  function safeCode(value: unknown) {
    const text =
      typeof value === "string" ||
      typeof value === "number"
        ? String(value)
        : "";

    return /^[A-Za-z0-9_.-]{1,80}$/.test(text)
      ? text
      : null;
  }

  const body = asRecord(data);

  console.info(`[Split ${credential.environment}] Resposta API:`, {
    http: response.status,
    error: safeCode(body.error),
    status: safeCode(body.status),
    statusDetail: safeCode(body.status_detail),
    possuiId: body.id != null,
    ambiente:
      body.live_mode === false
        ? "TEST"
        : body.live_mode === true
          ? "PRODUCAO"
          : "NAO INFORMADO",
    applicationFeePresente: body.application_fee != null,
    causas: Array.isArray(body.cause)
      ? body.cause.slice(0, 8).map(
          item => safeCode(asRecord(item).code),
        )
      : [],
  });

  if (!response.ok) {
    throw new Error(
      `Mercado Pago Split: HTTP ${response.status}.`,
    );
  }

  return data;
}
