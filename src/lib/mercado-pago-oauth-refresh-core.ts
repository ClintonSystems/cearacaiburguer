import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import {
  isOAuthCredential,
  matchesSplitCredentialPrefix,
  type MercadoPagoOAuthConfig,
  readMercadoPagoOAuthConfig,
  selectSplitPublicKey,
  validateOAuthResponse,
} from "./mercado-pago-oauth-environment";

type Env = Readonly<Record<string, string | undefined>>;
export type ProductionOAuthConfig = Extract<MercadoPagoOAuthConfig, { environment: "PRODUCTION" }>;

export const REFRESH_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const ATTEMPT_ACTIVE_MS = 5 * 60 * 1000;

export function isAuthorizedOAuthRefreshCron(env: Env, authorization: string | null): boolean {
  const secret = env.CRON_SECRET;
  if (
    !secret || !/^[A-Za-z0-9_-]{32,128}$/.test(secret) ||
    !authorization || authorization.length > 160 ||
    [
      env.MP_SPLIT_PRODUCTION_CLIENT_SECRET,
      env.MP_SPLIT_PRODUCTION_PUBLIC_KEY,
      env.MP_ACCESS_TOKEN,
      env.MP_TRANSPARENT_ACCESS_TOKEN,
      env.MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY,
      env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET,
      env.MP_OAUTH_ENCRYPTION_KEY,
      env.MP_SPLIT_WEBHOOK_SECRET,
      env.ADMIN_SESSION_SECRET,
      env.ADMIN_PASSWORD,
      env.FINANCE_ADMIN_PASSWORD,
    ].includes(secret)
  ) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(authorization), digest("Bearer " + secret));
}

export function readProductionOAuthRefreshConfig(env: Env): ProductionOAuthConfig {
  if (
    env.MP_SPLIT_PRODUCTION_REFRESH_ENABLED !== "true" ||
    env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION" ||
    (env.VERCEL_ENV !== undefined && env.VERCEL_ENV !== "production")
  ) throw new Error("Renovacao OAuth produtiva desativada.");

  const config = readMercadoPagoOAuthConfig(env, "processing");
  if (config.environment !== "PRODUCTION") {
    throw new Error("Ambiente de renovacao divergente.");
  }
  return config;
}

export type RefreshConnection = {
  id: string;
  restaurantId: string;
  restaurantSlug: string;
  environment: "TEST" | "PRODUCTION";
  applicationId: string;
  sellerUserId: string;
  status: string;
  accessTokenEncrypted: string | null;
  refreshTokenEncrypted: string | null;
  testPublicKey: string | null;
  productionPublicKey: string | null;
  tokenExpiresAt: Date | null;
  scopes: string[];
  refreshAttemptId: string | null;
  refreshStartedAt: Date | null;
  updatedAt: Date;
};

export type RefreshTokens = ReturnType<typeof validateOAuthResponse>;
export type RefreshAttempt = { id: string; startedAt: Date };
export type RefreshResult =
  | "NOT_CONNECTED"
  | "NOT_DUE"
  | "IN_PROGRESS"
  | "REVIEW_REQUIRED"
  | "REFRESHED";

export type RefreshDependencies = {
  load(config: ProductionOAuthConfig): Promise<RefreshConnection | null>;
  decrypt(connection: RefreshConnection): { accessToken: string; refreshToken: string };
  claim(connection: RefreshConnection, attempt: RefreshAttempt): Promise<boolean>;
  request(config: ProductionOAuthConfig, refreshToken: string): Promise<unknown>;
  persist(connection: RefreshConnection, attempt: RefreshAttempt, tokens: RefreshTokens): Promise<boolean>;
  markReview(connection: RefreshConnection, attempt: RefreshAttempt): Promise<void>;
  now?: () => number;
};

// A API usa um refresh_token de uso unico. Nao ha retry automatico.
export async function requestProductionOAuthRefresh(
  config: ProductionOAuthConfig,
  refreshToken: string,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  if (config.environment !== "PRODUCTION" || !isOAuthCredential(refreshToken)) {
    throw new Error("Credencial de renovacao invalida.");
  }
  const response = await fetcher("https://api.mercadopago.com/oauth/token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.applicationId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Renovacao OAuth nao confirmada.");
  return response.json();
}

export function validateOAuthRefreshResponse(
  raw: unknown,
  config: ProductionOAuthConfig,
  connection: RefreshConnection,
  previous: { accessToken: string; refreshToken: string },
  now: number,
): RefreshTokens {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Resposta de renovacao invalida.");
  }
  const data = raw as Record<string, unknown>;
  // O exemplo da API de refresh pode omitir public_key. Nesse caso,
  // conserva exclusivamente a chave OAuth anteriormente validada.
  const previousKey = selectSplitPublicKey(connection, "PRODUCTION");
  if (!previousKey) throw new Error("Public Key OAuth anterior invalida.");
  const tokens = validateOAuthResponse({
    ...data,
    public_key: Object.prototype.hasOwnProperty.call(data, "public_key")
      ? data.public_key
      : previousKey,
  }, config, now);

  if (
    tokens.accessToken === previous.accessToken ||
    tokens.refreshToken === previous.refreshToken ||
    tokens.accessToken === previous.refreshToken ||
    tokens.refreshToken === previous.accessToken ||
    tokens.accessToken === tokens.refreshToken ||
    tokens.expiresAt.getTime() <= now + REFRESH_WINDOW_MS ||
    !connection.tokenExpiresAt ||
    tokens.expiresAt.getTime() <= connection.tokenExpiresAt.getTime()
  ) {
    throw new Error("Rotacao OAuth nao comprovada.");
  }

  return tokens;
}

// Nenhum efeito remoto antes de reservar; nenhum desbloqueio automatico
// apos uma tentativa possivelmente consumida.
export async function runProductionOAuthRefresh(
  config: ProductionOAuthConfig,
  deps: RefreshDependencies,
): Promise<RefreshResult> {
  if (config.environment !== "PRODUCTION") throw new Error("Ambiente divergente.");
  const connection = await deps.load(config);
  if (!connection) return "NOT_CONNECTED";
  const now = (deps.now ?? Date.now)();
  if (
    !Number.isFinite(now) ||
    connection.environment !== "PRODUCTION" ||
    connection.status !== "CONNECTED" ||
    connection.restaurantSlug !== config.restaurantSlug ||
    connection.applicationId !== config.applicationId ||
    connection.sellerUserId !== config.expectedSellerUserId ||
    !selectSplitPublicKey(connection, "PRODUCTION") ||
    !connection.accessTokenEncrypted ||
    !connection.refreshTokenEncrypted ||
    !connection.tokenExpiresAt ||
    !connection.scopes.includes("read") ||
    !connection.scopes.includes("write") ||
    !connection.scopes.includes("offline_access")
  ) return "REVIEW_REQUIRED";

  if (connection.refreshAttemptId || connection.refreshStartedAt) {
    const started = connection.refreshStartedAt?.getTime() ?? NaN;
    return connection.refreshAttemptId && Number.isFinite(started) &&
      started <= now && now - started < ATTEMPT_ACTIVE_MS
      ? "IN_PROGRESS" : "REVIEW_REQUIRED";
  }

  const expires = connection.tokenExpiresAt.getTime();
  if (!Number.isFinite(expires) || expires <= now) return "REVIEW_REQUIRED";
  if (expires > now + REFRESH_WINDOW_MS) return "NOT_DUE";

  let previous: ReturnType<RefreshDependencies["decrypt"]>;
  try {
    previous = deps.decrypt(connection);
    if (
      !matchesSplitCredentialPrefix(previous.accessToken, "PRODUCTION") ||
      !isOAuthCredential(previous.refreshToken) ||
      previous.accessToken === previous.refreshToken
    ) return "REVIEW_REQUIRED";
  } catch {
    return "REVIEW_REQUIRED";
  }

  const attempt = { id: randomUUID(), startedAt: new Date(now) };
  if (!await deps.claim(connection, attempt)) return "IN_PROGRESS";

  try {
    const raw = await deps.request(config, previous.refreshToken);
    const tokens = validateOAuthRefreshResponse(raw, config, connection, previous, now);
    if (!await deps.persist(connection, attempt, tokens)) {
      throw new Error("Reserva de renovacao divergente.");
    }
    return "REFRESHED";
  } catch {
    // Tambem cobre 4xx/5xx, timeout, resposta invalida e falha de persistencia.
    // Se a marcacao falhar, a reserva persistente continua bloqueando reenvio.
    await deps.markReview(connection, attempt).catch(() => undefined);
    return "REVIEW_REQUIRED";
  }
}
