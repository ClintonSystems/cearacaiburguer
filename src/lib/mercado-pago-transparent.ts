import "server-only";

import { isValidCardInstallments } from "@/lib/card-installments";

const ORDERS_API_URL =
  "https://api.mercadopago.com/v1/orders";

interface CreatePixInput {
  paymentId: string;
  amountInCents: number;
  idempotencyKey: string;
  payerEmail: string;
}

export interface MercadoPagoOrderResponse {
  id?: string;
  type?: string;
  status?: string;
  status_detail?: string;
  external_reference?: string;
  total_amount?: string;
  total_paid_amount?: string;
  country_code?: string;

  transactions?: {
    refunds?: Array<{
      id?: string;
      transaction_id?: string;
      amount?: string;
      status?: string;
    }>;

    payments?: Array<{
      id?: string;
      amount?: string;
      paid_amount?: string;
      refunded_amount?: string;
      status?: string;
      status_detail?: string;
      date_of_expiration?: string;

      payment_method?: {
        id?: string;
        type?: string;
        qr_code?: string;
        qr_code_base64?: string;
        ticket_url?: string;
      };
    }>;
  };
}

export class MercadoPagoOrdersError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number | null = null,
  ) {
    super(message);
    this.name = "MercadoPagoOrdersError";
  }
}

function getAccessToken() {
  const token =
    process.env.MP_TRANSPARENT_ACCESS_TOKEN?.trim();

  if (!token) {
    throw new MercadoPagoOrdersError(
      "Credencial do Checkout Transparente não configurada.",
    );
  }

  return token;
}

function validateUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function validateEmail(value: string) {
  return (
    value.length <= 128 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

function formatAmount(amountInCents: number) {
  if (
    !Number.isSafeInteger(amountInCents) ||
    amountInCents <= 0 ||
    amountInCents > 2147483647
  ) {
    throw new MercadoPagoOrdersError(
      "Valor financeiro inválido.",
    );
  }

  return (amountInCents / 100).toFixed(2);
}

async function ordersRequest(
  url: string,
  options: RequestInit,
): Promise<MercadoPagoOrderResponse> {
  let response: Response;

  try {
    response = await fetch(url, {
      ...options,

      cache: "no-store",

      redirect: "error",

      signal: AbortSignal.timeout(15000),

      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${getAccessToken()}`,
        ...options.headers,
      },
    });
  } catch {
    throw new MercadoPagoOrdersError(
      "Não foi possível confirmar a resposta do Mercado Pago.",
    );
  }

  if (!response.ok) {
    throw new MercadoPagoOrdersError(
      "O Mercado Pago não confirmou a operação.",
      response.status,
    );
  }

  const data = await response.json().catch(() => null);

  if (
    !data ||
    typeof data !== "object" ||
    typeof data.id !== "string" ||
    !data.id
  ) {
    throw new MercadoPagoOrdersError(
      "Resposta financeira inválida do Mercado Pago.",
      response.status,
    );
  }

  return data as MercadoPagoOrderResponse;
}


export function buildMercadoPagoPixPayer(email: string) {
  if (process.env.MP_PIX_TEST_APPROVAL !== "true") {
    return { email };
  }

  if (
    process.env.NODE_ENV !== "development" ||
    process.env.MP_ACCESS_TOKEN !== "disabled-for-sandbox"
  ) {
    throw new MercadoPagoOrdersError(
      "Simulação Pix não autorizada neste ambiente."
    );
  }

  const database = new URL(process.env.DATABASE_URL ?? "");
  const direct = new URL(process.env.DIRECT_URL ?? "");

  if (
    database.hostname !==
      "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech" ||
    direct.hostname !==
      "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech" ||
    database.pathname !== "/neondb" ||
    direct.pathname !== "/neondb"
  ) {
    throw new MercadoPagoOrdersError(
      "Banco de homologação não confirmado."
    );
  }

  if (email !== "test_payer@example.com") {
    throw new MercadoPagoOrdersError(
      "Utilize o e-mail oficial de teste."
    );
  }

  return {
    email,
    first_name: "APRO",
  };
}

export async function createMercadoPagoPixOrder(
  input: CreatePixInput,
) {
  // Bloqueio preventivo durante o desenvolvimento.

  if (
    process.env.MP_TRANSPARENT_ENABLED !== "true"
  ) {
    throw new MercadoPagoOrdersError(
      "A criação de pagamentos transparentes está desativada.",
    );
  }

  if (
    !validateUuid(input.paymentId) ||
    !validateUuid(input.idempotencyKey)
  ) {
    throw new MercadoPagoOrdersError(
      "Identificador financeiro inválido.",
    );
  }

  const email = input.payerEmail.trim();

  if (!validateEmail(email)) {
    throw new MercadoPagoOrdersError(
      "E-mail do pagador inválido.",
    );
  }

  const amount = formatAmount(input.amountInCents);

  const payload = {
    type: "online",

    processing_mode: "automatic",

    external_reference: input.paymentId,

    total_amount: amount,

    payer: buildMercadoPagoPixPayer(email),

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

  return ordersRequest(ORDERS_API_URL, {
    method: "POST",

    headers: {
      "X-Idempotency-Key": input.idempotencyKey,
    },

    body: JSON.stringify(payload),
  });
}

export async function getMercadoPagoTransparentOrder(
  providerOrderId: string,
) {
  if (
    typeof providerOrderId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(providerOrderId)
  ) {
    throw new MercadoPagoOrdersError(
      "Identificador da order inválido.",
    );
  }

  return ordersRequest(
    `${ORDERS_API_URL}/${encodeURIComponent(providerOrderId)}`,
    {
      method: "GET",
    },
  );
}


// Recupera o identificador externo sem emitir nova cobrança.
export async function findMercadoPagoOrderByReference(
  paymentId: string,
  submissionStartedAt: Date,
): Promise<string | null> {
  if (!validateUuid(paymentId)) {
    return null;
  }

  const started = submissionStartedAt.getTime();
  const now = Date.now();

  if (!Number.isFinite(started) || started > now) {
    return null;
  }

  const url = new URL(ORDERS_API_URL);

  url.searchParams.set(
    "external_reference",
    paymentId,
  );

  url.searchParams.set(
    "begin_date",
    new Date(started - 5 * 60 * 1000).toISOString(),
  );

  url.searchParams.set(
    "end_date",
    new Date(
      Math.min(now, started + 24 * 60 * 60 * 1000)
    ).toISOString(),
  );

  url.searchParams.set("page", "1");
  url.searchParams.set("page_size", "2");

  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${getAccessToken()}`,
    },
  });

  if (!response.ok) {
    throw new MercadoPagoOrdersError(
      "Consulta por referência indisponível.",
      response.status,
    );
  }

  const result = (await response.json()) as {
    data?: MercadoPagoOrderResponse[];
    paging?: { total?: number | string };
  } | null;

  if (
    !result ||
    !Array.isArray(result.data) ||
    result.data.length !== 1 ||
    (
      result.paging?.total !== 1 &&
      result.paging?.total !== "1"
    )
  ) {
    return null;
  }

  const order = result.data[0];

  if (
    order?.external_reference !== paymentId ||
    typeof order.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(order.id)
  ) {
    return null;
  }

  return order.id;
}

interface CreateCardInput {
  paymentId: string;
  amountInCents: number;
  idempotencyKey: string;
  payerEmail: string;
  cardToken: string;
  paymentMethodId: string;
  paymentType: "credit_card" | "debit_card";
  installments: number;
}

export async function createMercadoPagoCardOrder(
  input: CreateCardInput,
) {
  if (
    process.env.MP_TRANSPARENT_ENABLED !== "true" ||
    process.env.MP_TRANSPARENT_CARD_ENABLED !== "true"
  ) {
    throw new MercadoPagoOrdersError(
      "A criação de pagamentos transparentes está desativada.",
    );
  }

  if (
    !validateUuid(input.paymentId) ||
    !validateUuid(input.idempotencyKey)
  ) {
    throw new MercadoPagoOrdersError(
      "Identificador financeiro inválido.",
    );
  }

  const email = input.payerEmail.trim();

  if (!validateEmail(email)) {
    throw new MercadoPagoOrdersError(
      "E-mail do pagador inválido.",
    );
  }

  if (
    typeof input.cardToken !== "string" ||
    !/^[a-zA-Z0-9_-]{32,33}$/.test(input.cardToken)
  ) {
    throw new MercadoPagoOrdersError(
      "Token do cartão inválido.",
    );
  }

  if (
    typeof input.paymentMethodId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(
      input.paymentMethodId,
    )
  ) {
    throw new MercadoPagoOrdersError(
      "Bandeira do cartão inválida.",
    );
  }

  if (
    input.paymentType !== "credit_card" &&
    input.paymentType !== "debit_card"
  ) {
    throw new MercadoPagoOrdersError(
      "Tipo de cartão inválido.",
    );
  }

  if (
    !isValidCardInstallments(input.paymentType, input.installments)
  ) {
    throw new MercadoPagoOrdersError(
      "Quantidade de parcelas inválida para este cartão.",
    );
  }

  const amount = formatAmount(
    input.amountInCents,
  );

  const payload = {
    type: "online",

    processing_mode: "automatic",

    external_reference: input.paymentId,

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
            token: input.cardToken,
            installments: input.installments,
          },
        },
      ],
    },
  };

  return ordersRequest(ORDERS_API_URL, {
    method: "POST",

    headers: {
      "X-Idempotency-Key": input.idempotencyKey,
    },

    body: JSON.stringify(payload),
  });
}

/** Reembolso total: não enviar valor nem dados do cartão. */
export async function refundMercadoPagoTransparentOrder(
  providerOrderId: string,
  idempotencyKey: string,
) {
  if (process.env.MP_REFUNDS_ENABLED !== "true") {
    throw new MercadoPagoOrdersError("Estornos online estão desativados.");
  }

  if (
    !/^[a-zA-Z0-9_-]{1,128}$/.test(providerOrderId) ||
    !validateUuid(idempotencyKey)
  ) {
    throw new MercadoPagoOrdersError("Identificador de estorno inválido.");
  }

  return ordersRequest(
    `${ORDERS_API_URL}/${encodeURIComponent(providerOrderId)}/refund`,
    {
      method: "POST",
      headers: { "X-Idempotency-Key": idempotencyKey },
    },
  );
}

/** Cancela uma order ainda não paga. Não executa reembolso. */
export async function cancelMercadoPagoTransparentOrder(
  providerOrderId: string,
  idempotencyKey: string,
) {
  if (process.env.MP_PIX_CANCEL_ENABLED !== "true") {
    throw new MercadoPagoOrdersError("Cancelamento de Pix desativado.");
  }

  if (
    !/^[a-zA-Z0-9_-]{1,128}$/.test(providerOrderId) ||
    !validateUuid(idempotencyKey)
  ) {
    throw new MercadoPagoOrdersError("Identificador de cancelamento inválido.");
  }

  return ordersRequest(
    `${ORDERS_API_URL}/${encodeURIComponent(providerOrderId)}/cancel`,
    {
      method: "POST",
      headers: { "X-Idempotency-Key": idempotencyKey },
    },
  );
}
