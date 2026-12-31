import "server-only";

import { isValidCardInstallments } from "@/lib/card-installments";
import {
  createMercadoPagoSplitPayment,
} from "@/lib/mercado-pago-split-payments";
import {
  readSplitProviderId,
  reconcileSplitPayment,
} from "@/lib/mercado-pago-split-reconciliation";
import { reserveSplitPayment } from "@/lib/payment-reservation";
import { canStartSplitCharge } from "@/lib/mercado-pago-split-runtime";
import { db } from "@/lib/prisma";

export class SplitCheckoutPaymentError extends Error {
  constructor(
    message: string,
    public readonly status = 409,
  ) {
    super(message);
    this.name = "SplitCheckoutPaymentError";
  }
}

type SplitCheckoutInput = {
  slug: string;
  token: string;
  payerEmail: string;
  identification: unknown;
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
      issuerId?: unknown;
    }
);

const publicPaymentSelect = {
  id: true,
  status: true,
  amountInCents: true,
  currency: true,
  approvedAt: true,
  pixQrCode: true,
  pixQrCodeBase64: true,
  expiresAt: true,
} as const;

function parseIdentification(value: unknown) {
  if (!value || typeof value !== "object") {
    throw new SplitCheckoutPaymentError(
      "Informe o documento do pagador.",
      400,
    );
  }

  const data = value as Record<string, unknown>;

  const number = typeof data.number === "string"
    ? data.number.replace(/[.\-/\s]/g, "")
    : "";

  if (data.type === "CPF" && /^\d{11}$/.test(number)) {
    return { type: "CPF" as const, number };
  }

  if (data.type === "CNPJ" && /^\d{14}$/.test(number)) {
    return { type: "CNPJ" as const, number };
  }

  throw new SplitCheckoutPaymentError(
    "Documento do pagador invalido.",
    400,
  );
}

export async function createSplitCheckoutPayment(
  input: SplitCheckoutInput,
) {
  if (
    !canStartSplitCharge()
  ) {
    throw new SplitCheckoutPaymentError(
      "Pagamentos Split indisponiveis.",
      503,
    );
  }

  const email = input.payerEmail.trim();

  if (
    email.length > 128 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new SplitCheckoutPaymentError("E-mail invalido.", 400);
  }

  const identification = parseIdentification(
    input.identification,
  );

  let issuerId: string | undefined;

  if (input.method === "CARD") {
    if (
      process.env.MP_TRANSPARENT_CARD_ENABLED !== "true" ||
      !/^[a-zA-Z0-9_-]{32,33}$/.test(input.cardToken) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(input.paymentMethodId) ||
      input.paymentMethodId === "pix" ||
      !isValidCardInstallments(
        input.paymentType,
        input.installments,
      )
    ) {
      throw new SplitCheckoutPaymentError(
        "Dados do cartao invalidos.",
        400,
      );
    }

    if (
      input.issuerId !== undefined &&
      input.issuerId !== null &&
      input.issuerId !== ""
    ) {
      issuerId = String(input.issuerId);

      if (!/^\d{1,12}$/.test(issuerId)) {
        throw new SplitCheckoutPaymentError(
          "Emissor invalido.",
          400,
        );
      }
    }
  }

  const reservation = await reserveSplitPayment({
    slug: input.slug,
    token: input.token,
    method: input.method,
  });

  const payment = reservation.payment;

  const existing = await db.payment.findUniqueOrThrow({
    where: { id: payment.id },
    select: {
      ...publicPaymentSelect,
      providerPaymentId: true,
      providerOrderId: true,
      payerEmail: true,
      submissionStartedAt: true,
    },
  });

  if (
    input.method === "PIX" &&
    existing.status === "PENDING" &&
    existing.providerPaymentId &&
    existing.payerEmail === email &&
    existing.pixQrCode &&
    existing.expiresAt &&
    existing.expiresAt > new Date()
  ) {
    return {
      created: false,
      payment: await db.payment.findUniqueOrThrow({
        where: { id: payment.id },
        select: publicPaymentSelect,
      }),
    };
  }

  if (
    existing.status !== "PENDING" ||
    existing.providerPaymentId ||
    existing.providerOrderId ||
    existing.submissionStartedAt ||
    existing.payerEmail
  ) {
    throw new SplitCheckoutPaymentError(
      "O pagamento existente precisa ser consultado.",
    );
  }

  const payload = {
    external_reference: payment.id,
    transaction_amount: payment.amountInCents / 100,
    application_fee: (payment.splitFeeInCents ?? 0) / 100,

    ...(input.method === "PIX"
      ? {
          payment_method_id: "pix",
          payment_type_id: "bank_transfer",
        }
      : {
          payment_method_id: input.paymentMethodId,
          payment_type_id: input.paymentType,
          installments: input.installments,
        }),
  };

  // Nunca persistir token do cartao ou documento do pagador.
  const submissionStartedAt = new Date();

  const claimed = await db.payment.updateMany({
    where: {
      id: payment.id,
      status: "PENDING",
      submissionStartedAt: null,
      providerOrderId: null,
      providerPaymentId: null,
      payerEmail: null,
      splitConnectionId: payment.splitConnectionId,
      splitApplicationId: payment.splitApplicationId,
      splitSellerUserId: payment.splitSellerUserId,
      splitEnvironment: payment.splitEnvironment,
      splitFeeInCents: payment.splitFeeInCents,
      order: {
        status: "PENDING",
        paymentMethod: input.method,
        paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT",
      },
    },

    data: {
      status: "PROCESSING",
      payerEmail: email,
      providerRequestPayload: payload,
      submissionStartedAt,
    },
  });

  if (claimed.count !== 1) {
    throw new SplitCheckoutPaymentError(
      "Este pagamento ja foi iniciado.",
    );
  }

  let stage = "CRIACAO";

  try {
    const base = {
      paymentId: payment.id,
      submissionStartedAt,
      identification,
    };

    const provider = await createMercadoPagoSplitPayment(
      input.method === "PIX"
        ? {
            ...base,
            method: "PIX",
          }
        : {
            ...base,
            method: "CARD",
            cardToken: input.cardToken,
            paymentMethodId: input.paymentMethodId,
            paymentType: input.paymentType,
            installments: input.installments,
            issuerId,
          },
    );

    stage = "IDENTIFICADOR_EXTERNO";

    const providerId = readSplitProviderId(provider);

    stage = "CONCILIACAO";

    await reconcileSplitPayment(payment.id, providerId);

    stage = "CONSULTA_LOCAL";

    return {
      created: true,
      payment: await db.payment.findUniqueOrThrow({
        where: { id: payment.id },
        select: publicPaymentSelect,
      }),
    };
  } catch (error) {
    const knownMessages = [
      "Reserva Split invalida.",
      "Valores Split inconsistentes.",
      "Vendedor Split divergente.",
      "Identificacao do pagador invalida.",
      "Dados do cartao invalidos.",
      "Emissor invalido.",
      "Divergencia financeira Split.",
      "Reserva financeira divergente.",
      "Identificador Split invalido.",
      "Identidade Split divergente.",
      "Conexao Split indisponivel ou invalida.",
      "Credencial incompativel com o ambiente Split.",
      "fetch failed",
    ];

    const message =
      error instanceof Error ? error.message : "";

    const safeReason =
      knownMessages.includes(message) ||
      /^(Mercado Pago Split: HTTP|Consulta Split HTTP) \d{3}\.$/.test(message)
        ? message
        : "Detalhe interno omitido";

    console.warn(`[Split ${payment.splitEnvironment}] Falha:`, {
      etapa: stage,
      tipo: error instanceof Error ? error.name : "Desconhecido",
      motivo: safeReason,
    });

    try {
      await db.payment.updateMany({
        where: {
          id: payment.id,
          status: "PROCESSING",
          submissionStartedAt,
          providerPaymentId: null,
        },
        data: {
          status: "UNKNOWN",
        },
      });
    } catch {
      console.error("Falha na atualizacao da reserva Split.");
    }

    throw new SplitCheckoutPaymentError(
      "Pagamento precisa ser conciliado antes de nova tentativa.",
    );
  }
}

const recentRefreshes = new Map<string, number>();
const activeRefreshes = new Set<string>();

export async function refreshPendingSplitCheckoutPayment(
  orderId: number,
  method: "PIX" | "CARD",
): Promise<boolean> {
  const payment = await db.payment.findFirst({
    where: {
      orderId,
      method,
      status: {
        in: ["PENDING", "PROCESSING", "UNKNOWN"],
      },
      submissionStartedAt: { not: null },
      order: {
        status: "PENDING",
        paymentIntegration: "CHECKOUT_TRANSPARENT_SPLIT",
      },
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      providerResponseAt: true,
    },
  });

  if (!payment) return false;

  const now = Date.now();

  for (const [key, timestamp] of recentRefreshes) {
    if (now - timestamp >= 15000) {
      recentRefreshes.delete(key);
    }
  }

  if (
    activeRefreshes.has(payment.id) ||
    recentRefreshes.has(payment.id) ||
    activeRefreshes.size >= 10 ||
    recentRefreshes.size >= 1000 ||
    (
      payment.providerResponseAt &&
      now - payment.providerResponseAt.getTime() < 15000
    )
  ) {
    return false;
  }

  activeRefreshes.add(payment.id);
  recentRefreshes.set(payment.id, now);

  try {
    await reconcileSplitPayment(payment.id);
    return true;
  } catch {
    return false;
  } finally {
    activeRefreshes.delete(payment.id);
  }
}
