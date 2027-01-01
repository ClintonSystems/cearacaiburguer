import type { MercadoPagoOAuthConfig } from "./mercado-pago-oauth-environment";

type Env = Readonly<Record<string, string | undefined>>;
export type OAuthInvitationMode = "CONNECT" | "RECONNECT";

const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Uma tentativa possivelmente interrompida nunca e reutilizada.
// Antes da recuperacao, a operacao e o cron devem estar desativados.
export const RECONNECT_COOLDOWN_MS = 30 * 60 * 1000;

export type ReconnectBinding = {
  connectionId: string;
  updatedAtMs: number;
};
export type InvitationPayload =
  | { mode: "CONNECT"; verifier: string }
  | ({ mode: "RECONNECT"; verifier: string } & ReconnectBinding);

export type RecoveryConnection = {
  id: string;
  restaurantId: string;
  environment: "TEST" | "PRODUCTION";
  applicationId: string;
  sellerUserId: string;
  status: "CONNECTED" | "REAUTHORIZATION_REQUIRED" | "DISCONNECTED";
  disconnectedAt: Date | null;
  tokenExpiresAt: Date | null;
  refreshAttemptId: string | null;
  refreshStartedAt: Date | null;
  updatedAt: Date;
  accessTokenEncrypted: string | null;
  refreshTokenEncrypted: string | null;
};

export function parseOAuthInvitationMode(value: unknown): OAuthInvitationMode {
  if (value === undefined || value === "CONNECT") return "CONNECT";
  if (value === "RECONNECT") return value;
  throw new Error("Modalidade de convite OAuth invalida.");
}

export function assertOAuthInvitationMode(
  mode: OAuthInvitationMode,
  config: MercadoPagoOAuthConfig,
  env: Env,
) {
  if (mode === "CONNECT") {
    if (
      config.environment === "PRODUCTION" &&
      env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED === "true"
    ) throw new Error("Cadastro inicial bloqueado durante recuperacao.");
    return;
  }

  // O chamador tambem exige a configuracao completa de cadastro OAuth
  // (banco, origem, criptografia, flags legadas e identidade).
  if (
    mode !== "RECONNECT" ||
    config.environment !== "PRODUCTION" ||
    env.NODE_ENV !== "production" ||
    env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION" ||
    (env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== "production") ||
    env.MP_SPLIT_OAUTH_ENABLED !== "true" ||
    env.MP_SPLIT_PRODUCTION_OAUTH_ENABLED !== "true" ||
    env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED !== "true" ||
    env.MP_SPLIT_PRODUCTION_REFRESH_ENABLED !== "false" ||
    env.MP_SPLIT_PRODUCTION_PROCESSING_ENABLED !== "false" ||
    env.MP_SPLIT_PRODUCTION_CHARGES_ENABLED !== "false" ||
    env.ORDERS_ENABLED !== "false" ||
    env.MP_SPLIT_PAYMENTS_ENABLED !== "false" ||
    env.MP_SPLIT_WEBHOOK_ENABLED !== "false" ||
    env.MP_SPLIT_REFUNDS_ENABLED !== "false" ||
    env.MP_SPLIT_PIX_CANCEL_ENABLED !== "false" ||
    env.MP_SPLIT_PRODUCTION_REFUNDS_ENABLED === "true" ||
    env.MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED === "true"
  ) throw new Error("Recuperacao OAuth produtiva bloqueada.");
}

function validBinding(binding: ReconnectBinding): boolean {
  return UUID.test(binding.connectionId) && Number.isSafeInteger(binding.updatedAtMs) &&
    binding.updatedAtMs > 0 && binding.updatedAtMs <= 8640000000000000;
}

// O campo existente codeVerifierEncrypted ja e autenticado por AES-GCM e
// vinculado ao stateHash, restaurante, aplicacao e ambiente. Nao migra o banco.
// Convites iniciais antigos conservam o formato de verifier simples.
export function encodeOAuthInvitationPayload(payload: InvitationPayload): string {
  if (!VERIFIER.test(payload.verifier)) throw new Error("Verifier OAuth invalido.");
  if (payload.mode === "CONNECT") return payload.verifier;
  if (payload.mode !== "RECONNECT" || !validBinding(payload)) {
    throw new Error("Vinculo de reconexao invalido.");
  }
  return JSON.stringify({
    v: 1,
    mode: "RECONNECT",
    verifier: payload.verifier,
    connectionId: payload.connectionId,
    updatedAtMs: payload.updatedAtMs,
  });
}

export function decodeOAuthInvitationPayload(value: string): InvitationPayload {
  if (VERIFIER.test(value)) return { mode: "CONNECT", verifier: value };
  const decoded: unknown = JSON.parse(value);
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new Error("Conteudo do convite invalido.");
  }
  const data = decoded as Record<string, unknown>;
  if (
    Object.keys(data).length !== 5 || data.v !== 1 || data.mode !== "RECONNECT" ||
    typeof data.verifier !== "string" || !VERIFIER.test(data.verifier) ||
    typeof data.connectionId !== "string" || typeof data.updatedAtMs !== "number"
  ) throw new Error("Conteudo do convite invalido.");

  const binding = { connectionId: data.connectionId, updatedAtMs: data.updatedAtMs };
  if (!validBinding(binding)) throw new Error("Vinculo de reconexao invalido.");
  return { mode: "RECONNECT", verifier: data.verifier, ...binding };
}

export function getReconnectBinding(
  connection: RecoveryConnection | null,
  config: MercadoPagoOAuthConfig,
  restaurantId: string,
  now: number,
): ReconnectBinding {
  if (
    !connection || config.environment !== "PRODUCTION" ||
    connection.environment !== "PRODUCTION" ||
    connection.restaurantId !== restaurantId ||
    connection.applicationId !== config.applicationId ||
    connection.sellerUserId !== config.expectedSellerUserId ||
    connection.disconnectedAt !== null ||
    !["CONNECTED", "REAUTHORIZATION_REQUIRED"].includes(connection.status) ||
    !Number.isFinite(now)
  ) throw new Error("Conexao nao elegivel para recuperacao.");

  const hasId = connection.refreshAttemptId !== null;
  const hasStarted = connection.refreshStartedAt !== null;
  if (hasId !== hasStarted || (hasId && !connection.refreshAttemptId)) {
    throw new Error("Reserva incompleta exige investigacao.");
  }
  if (hasStarted) {
    const started = connection.refreshStartedAt?.getTime() ?? NaN;
    if (!Number.isFinite(started) || started > now || now - started < RECONNECT_COOLDOWN_MS) {
      throw new Error("Aguarde a conclusao da tentativa anterior.");
    }
  }

  const expires = connection.tokenExpiresAt?.getTime() ?? NaN;
  if (
    connection.status === "CONNECTED" && !hasId &&
    Number.isFinite(expires) && expires > now
  ) throw new Error("A conexao ainda esta ativa; reconexao nao autorizada.");

  const binding = { connectionId: connection.id, updatedAtMs: connection.updatedAt.getTime() };
  if (!validBinding(binding)) throw new Error("Versao de conexao invalida.");
  return binding;
}

export function assertReconnectBinding(
  expected: ReconnectBinding,
  connection: RecoveryConnection | null,
  config: MercadoPagoOAuthConfig,
  restaurantId: string,
  now: number,
) {
  const current = getReconnectBinding(connection, config, restaurantId, now);
  if (current.connectionId !== expected.connectionId || current.updatedAtMs !== expected.updatedAtMs) {
    throw new Error("Conexao alterada apos a emissao do convite.");
  }
}

// Identidade e credenciais antigas permanecem imutaveis no CAS ate finalizar.
function reconnectIdentity(connection: RecoveryConnection, slug: string) {
  return {
    id: connection.id,
    restaurantId: connection.restaurantId,
    restaurant: { slug },
    environment: connection.environment,
    applicationId: connection.applicationId,
    sellerUserId: connection.sellerUserId,
    disconnectedAt: null,
    accessTokenEncrypted: connection.accessTokenEncrypted,
    refreshTokenEncrypted: connection.refreshTokenEncrypted,
    tokenExpiresAt: connection.tokenExpiresAt,
  };
}

export function reconnectReservationWhere(connection: RecoveryConnection, slug: string) {
  return {
    ...reconnectIdentity(connection, slug),
    updatedAt: connection.updatedAt,
    status: connection.status,
    refreshAttemptId: connection.refreshAttemptId,
    refreshStartedAt: connection.refreshStartedAt,
  };
}

export function reconnectCompletionWhere(
  connection: RecoveryConnection,
  slug: string,
  reservationId: string,
  startedAt: Date,
) {
  return {
    ...reconnectIdentity(connection, slug),
    status: "REAUTHORIZATION_REQUIRED" as const,
    refreshAttemptId: reservationId,
    refreshStartedAt: startedAt,
  };
}
