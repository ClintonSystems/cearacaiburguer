import { createHmac, timingSafeEqual } from "node:crypto";

import { matchesProviderEnvironment, type MercadoPagoEnvironment } from "./mercado-pago-oauth-environment";

const MAX_BODY_BYTES = 16 * 1024;
const PAYMENT_ID = /^[1-9]\d{0,31}$/;

type WebhookDependencies = {
  enabled: boolean;
  secret: string | undefined;
  reconcile: (providerId: string) => Promise<{
    recognized: boolean;
    reconciliationRequired?: boolean;
  }>;
  now?: () => number;
};

function json(data: Record<string, unknown>, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function validateSplitWebhookSignature(
  request: Request,
  dataId: string,
  secret: string,
  now = Date.now(),
): boolean {
  const signature = request.headers.get("x-signature");
  const requestId = request.headers.get("x-request-id");

  if (
    !PAYMENT_ID.test(dataId) ||
    !signature || signature.length > 512 ||
    !requestId || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)
  ) {
    return false;
  }

  const timestamps: string[] = [];
  const hashes: string[] = [];

  for (const part of signature.split(",")) {
    const match = /^\s*(ts|v1)\s*=\s*([^\s,]+)\s*$/.exec(part);
    if (!match) return false;
    (match[1] === "ts" ? timestamps : hashes).push(match[2]);
  }

  if (timestamps.length !== 1 || hashes.length !== 1) return false;

  const timestamp = timestamps[0];
  const hash = hashes[0];

  if (!/^(?:\d{10}|\d{13})$/.test(timestamp) ||
      !/^[a-fA-F0-9]{64}$/.test(hash)) {
    return false;
  }

  const timestampMs = Number(timestamp) * (timestamp.length === 10 ? 1000 : 1);

  // Rejeita datas futuras. Nao expira notificacoes antigas: o provedor
  // pode reenviar um evento atrasado. Replays nao criam pagamentos:
  // o estado atual e consultado e a conciliacao e idempotente.
  if (!Number.isFinite(now) || timestampMs > now + 5 * 60 * 1000) return false;

  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  const expected = createHmac("sha256", secret).update(manifest).digest();

  return timingSafeEqual(expected, Buffer.from(hash, "hex"));
}

class WebhookBodyTooLarge extends Error {}

async function readJson(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > MAX_BODY_BYTES) {
    throw new WebhookBodyTooLarge();
  }

  const reader = request.body?.getReader();
  if (!reader) throw new Error("Corpo ausente.");

  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new WebhookBodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

// Valida a resposta autenticada de GET /v1/payments/{id}.
// O resultado nao usa dados de identificacao enviados no corpo do webhook.
export function readSplitWebhookReference(
  response: unknown,
  providerId: string,
  sellerUserId: string,
  environment: MercadoPagoEnvironment = "TEST",
): string | null {
  const provider = asRecord(response);
  const id = provider.id;
  const actualId = typeof id === "string" ||
    (typeof id === "number" && Number.isSafeInteger(id))
    ? String(id)
    : null;

  if (
    !PAYMENT_ID.test(providerId) ||
    actualId !== providerId ||
    !matchesProviderEnvironment(provider.live_mode, environment) ||
    String(provider.collector_id) !== sellerUserId ||
    provider.currency_id !== "BRL"
  ) {
    throw new Error("Identidade Split divergente.");
  }

  const reference = provider.external_reference;
  return typeof reference === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reference)
    ? reference
    : null;
}

export async function handleSplitWebhook(
  request: Request,
  dependencies: WebhookDependencies,
): Promise<Response> {
  const secret = dependencies.secret?.trim();
  if (!dependencies.enabled || !secret) {
    return json({ error: "Webhook Split indisponivel." }, 503);
  }

  const url = new URL(request.url);
  const ids = url.searchParams.getAll("data.id");
  const providerId = ids[0];

  if (ids.length !== 1 || !providerId || !PAYMENT_ID.test(providerId)) {
    return json({ error: "Identificador invalido." }, 400);
  }

  if (!validateSplitWebhookSignature(request, providerId, secret, dependencies.now?.())) {
    return json({ error: "Assinatura invalida." }, 401);
  }

  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return json({ error: "Formato invalido." }, 415);
  }

  let body: Record<string, unknown>;
  try {
    body = asRecord(await readJson(request));
  } catch (error) {
    return json({ error: "Notificacao invalida." },
      error instanceof WebhookBodyTooLarge ? 413 : 400);
  }

  const data = asRecord(body.data);
  const id = data.id;
  const bodyId = typeof id === "string" ||
    (typeof id === "number" && Number.isSafeInteger(id))
    ? String(id)
    : null;

  if (bodyId !== providerId || typeof body.type !== "string") {
    return json({ error: "Notificacao inconsistente." }, 400);
  }

  if (body.type !== "payment") {
    return json({ received: true, ignored: true });
  }

  // O corpo nao e fonte de verdade (nem status, nem user_id, nem live_mode).
  try {
    const result = await dependencies.reconcile(providerId);
    if (result.reconciliationRequired) {
      return json({ received: true, reconciliationRequired: true }, 503);
    }
    return json({ received: true, recognized: result.recognized });
  } catch {
    // Nao registrar corpo, assinatura, credenciais ou resposta bruta.
    return json({ error: "Falha na conciliacao Split." }, 503);
  }
}
