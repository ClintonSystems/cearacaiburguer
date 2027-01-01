import assert from "node:assert/strict";
import test from "node:test";

import {
  type MercadoPagoOAuthConfig,
  readMercadoPagoOAuthConfig,
  validateOAuthResponse,
} from "../../src/lib/mercado-pago-oauth-environment";
import {
  assertOAuthInvitationMode,
  assertReconnectBinding,
  decodeOAuthInvitationPayload,
  encodeOAuthInvitationPayload,
  getReconnectBinding,
  parseOAuthInvitationMode,
  RECONNECT_COOLDOWN_MS,
  reconnectCompletionWhere,
  reconnectReservationWhere,
  type RecoveryConnection,
} from "../../src/lib/mercado-pago-oauth-reconnect";

const now = Date.parse("2026-12-31T12:00:00Z");
const verifier = "v".repeat(43);
const id = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const config: MercadoPagoOAuthConfig = {
  environment: "PRODUCTION",
  applicationId: "5678",
  clientSecret: "fixture-production-client-secret",
  redirectUri: "https://cearacaiburguer.com.br/api/mercado-pago/oauth/callback",
  restaurantSlug: "ceara-acai-burguer",
  expectedSellerUserId: "456",
};
const connection: RecoveryConnection = {
  id,
  restaurantId: "restaurant-fixture",
  environment: "PRODUCTION",
  applicationId: config.applicationId,
  sellerUserId: config.expectedSellerUserId,
  status: "REAUTHORIZATION_REQUIRED",
  disconnectedAt: null,
  tokenExpiresAt: new Date(now - 1000),
  refreshAttemptId: null,
  refreshStartedAt: null,
  updatedAt: new Date(now - 2000),
  accessTokenEncrypted: "encrypted-fixture-1",
  refreshTokenEncrypted: "encrypted-fixture-2",
};
type Env = Record<string, string | undefined>;
const env: Env = {
  NODE_ENV: "production",
  VERCEL_ENV: "production",
  MP_SPLIT_ENVIRONMENT: "PRODUCTION",
  MP_SPLIT_OAUTH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_RECONNECT_ENABLED: "true",
  MP_SPLIT_PRODUCTION_REFRESH_ENABLED: "false",
  MP_SPLIT_PRODUCTION_PROCESSING_ENABLED: "false",
  MP_SPLIT_PRODUCTION_CHARGES_ENABLED: "false",
  ORDERS_ENABLED: "false",
  MP_SPLIT_PAYMENTS_ENABLED: "false",
  MP_SPLIT_WEBHOOK_ENABLED: "false",
  MP_SPLIT_REFUNDS_ENABLED: "false",
  MP_SPLIT_PIX_CANCEL_ENABLED: "false",
  MP_SPLIT_PRODUCTION_REFUNDS_ENABLED: "false",
  MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED: "false",
  MP_TRANSPARENT_ENABLED: "false",
  MP_TRANSPARENT_CARD_ENABLED: "false",
  MP_REFUNDS_ENABLED: "false",
  MP_PIX_CANCEL_ENABLED: "false",
  MP_PIX_TEST_APPROVAL: "false",
  WHATSAPP_ENABLED: "false",
  MP_ACCESS_TOKEN: "disabled-for-oauth-enrollment",
  MP_SPLIT_PRODUCTION_CLIENT_ID: config.applicationId,
  MP_SPLIT_PRODUCTION_CLIENT_SECRET: config.clientSecret,
  MP_SPLIT_PRODUCTION_ORIGIN: "https://cearacaiburguer.com.br",
  MP_SPLIT_PRODUCTION_REDIRECT_URI: config.redirectUri,
  MP_SPLIT_PRODUCTION_RESTAURANT_SLUG: config.restaurantSlug,
  MP_SPLIT_PRODUCTION_SELLER_ID: config.expectedSellerUserId,
  MP_SPLIT_PRODUCTION_DATABASE_HOST: "ep-example-prod-pooler.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DIRECT_HOST: "ep-example-prod.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DATABASE_NAME: "neondb",
  DATABASE_URL: "postgresql://fixture:fixture@ep-example-prod-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  DIRECT_URL: "postgresql://fixture:fixture@ep-example-prod.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64url"),
};
const binding = { connectionId: id, updatedAtMs: connection.updatedAt.getTime() };
const payload = { mode: "RECONNECT" as const, verifier, ...binding };
const readBinding = (candidate: RecoveryConnection | null) =>
  getReconnectBinding(candidate, config, connection.restaurantId, now);

test("modo inicial e retrocompativel e recuperacao exige escolha explicita", () => {
  assert.equal(parseOAuthInvitationMode(undefined), "CONNECT");
  assert.equal(parseOAuthInvitationMode("CONNECT"), "CONNECT");
  assert.equal(parseOAuthInvitationMode("RECONNECT"), "RECONNECT");
  for (const value of [null, "", "reconnect", "RESET", true, {}]) {
    assert.throws(() => parseOAuthInvitationMode(value));
  }
});

test("verifier legado nao se transforma em convite de recuperacao", () => {
  assert.equal(encodeOAuthInvitationPayload({ mode: "CONNECT", verifier }), verifier);
  assert.deepEqual(decodeOAuthInvitationPayload(verifier), { mode: "CONNECT", verifier });
});

test("convite de recuperacao preserva id e versao vinculados ao verifier", () => {
  assert.deepEqual(decodeOAuthInvitationPayload(encodeOAuthInvitationPayload(payload)), payload);
  assert.throws(() => encodeOAuthInvitationPayload({ ...payload, connectionId: "wrong" }));
  assert.throws(() => encodeOAuthInvitationPayload({ ...payload, updatedAtMs: NaN }));
});

test("convites com conteudo malformado ou versao desconhecida sao bloqueados", () => {
  const base = JSON.parse(encodeOAuthInvitationPayload(payload));
  for (const data of [
    null, [], {}, { ...base, v: 2 }, { ...base, mode: "CONNECT" },
    { ...base, verifier: "short" }, { ...base, connectionId: "invalid" },
    { ...base, updatedAtMs: "1" }, { ...base, updatedAtMs: -1 },
    { ...base, updatedAtMs: 1.5 }, { ...base, updatedAtMs: Number.MAX_SAFE_INTEGER },
    { ...base, extra: true },
  ]) {
    assert.throws(() => decodeOAuthInvitationPayload(JSON.stringify(data)));
  }
  assert.throws(() => decodeOAuthInvitationPayload("not-json"));
});

test("recuperacao somente em modo de manutencao produtiva autorizado", () => {
  assert.deepEqual(readMercadoPagoOAuthConfig(env), config);
  assert.doesNotThrow(() => assertOAuthInvitationMode("RECONNECT", config, env));
  assert.throws(() => assertOAuthInvitationMode("CONNECT", config, env));
  assert.doesNotThrow(() => assertOAuthInvitationMode("CONNECT", config, {
    ...env, MP_SPLIT_PRODUCTION_RECONNECT_ENABLED: "false",
  }));
  const sandbox = { ...config, environment: "TEST" as const };
  assert.throws(() => assertOAuthInvitationMode("RECONNECT", sandbox, env));
  assert.doesNotThrow(() => assertOAuthInvitationMode("CONNECT", sandbox, {}));
});

for (const [key, value] of [
  ["NODE_ENV", "development"], ["VERCEL_ENV", "preview"],
  ["MP_SPLIT_ENVIRONMENT", "TEST"], ["MP_SPLIT_OAUTH_ENABLED", "false"],
  ["MP_SPLIT_PRODUCTION_OAUTH_ENABLED", "false"],
  ["MP_SPLIT_PRODUCTION_RECONNECT_ENABLED", "false"],
  ["MP_SPLIT_PRODUCTION_REFRESH_ENABLED", "true"],
  ["MP_SPLIT_PRODUCTION_REFRESH_ENABLED", undefined],
  ["MP_SPLIT_PRODUCTION_PROCESSING_ENABLED", "true"],
  ["MP_SPLIT_PRODUCTION_CHARGES_ENABLED", "true"],
  ["ORDERS_ENABLED", "true"], ["MP_SPLIT_PAYMENTS_ENABLED", "true"],
  ["MP_SPLIT_WEBHOOK_ENABLED", "true"], ["MP_SPLIT_REFUNDS_ENABLED", "true"],
  ["MP_SPLIT_PIX_CANCEL_ENABLED", "true"],
  ["MP_SPLIT_PRODUCTION_REFUNDS_ENABLED", "true"],
  ["MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED", "true"],
] as const) {
  test("recuperacao bloqueada com flag divergente: " + key + "=" + value, () => {
    assert.throws(() => assertOAuthInvitationMode("RECONNECT", config, { ...env, [key]: value }));
  });
}

test("cadastro inicial tambem bloqueia renovacao automatica concorrente", () => {
  assert.throws(() => readMercadoPagoOAuthConfig({
    ...env, MP_SPLIT_PRODUCTION_RECONNECT_ENABLED: "false",
    MP_SPLIT_PRODUCTION_REFRESH_ENABLED: "true",
  }));
});

test("modo de recuperacao impede processamento mesmo com flags de operacao", () => {
  const processing = {
    ...env,
    MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "false",
    MP_SPLIT_PRODUCTION_PROCESSING_ENABLED: "true",
    MP_ACCESS_TOKEN: "disabled-for-split-production",
    MP_SPLIT_PRODUCTION_WEBHOOK_SECRET: "fixture-only-not-a-real-webhook-secret",
    MP_SPLIT_PRODUCTION_RECONNECT_ENABLED: "false",
  };
  assert.equal(readMercadoPagoOAuthConfig(processing, "processing").environment, "PRODUCTION");
  for (const value of ["true", "invalid", "TRUE"]) {
    assert.throws(() => readMercadoPagoOAuthConfig({
      ...processing, MP_SPLIT_PRODUCTION_RECONNECT_ENABLED: value,
    }, "processing"));
  }
});

test("recupera mesma conexao que exige reautorizacao ou expirou", () => {
  assert.deepEqual(readBinding(connection), binding);
  assert.deepEqual(readBinding({ ...connection, status: "CONNECTED" }), binding);
  assert.deepEqual(readBinding({
    ...connection, tokenExpiresAt: new Date(now + 1000),
  }), binding);
});

test("conexao ativa sem problema nao pode ser substituida", () => {
  assert.throws(() => readBinding({
    ...connection, status: "CONNECTED", tokenExpiresAt: new Date(now + 1000),
  }));
});

test("identidades diferentes e conexao desconectada sao bloqueadas", () => {
  assert.throws(() => readBinding(null));
  for (const change of [
    { restaurantId: "another" }, { environment: "TEST" as const },
    { applicationId: "99" }, { sellerUserId: "999" },
    { disconnectedAt: new Date(now - 1000) }, { status: "DISCONNECTED" as const },
    { updatedAt: new Date(NaN) },
  ]) {
    assert.throws(() => readBinding({ ...connection, ...change }));
  }
});

test("reserva ativa futura ou incompleta bloqueia reconexao", () => {
  for (const time of [now + 1, now, now - RECONNECT_COOLDOWN_MS + 1, NaN]) {
    assert.throws(() => readBinding({
      ...connection, refreshAttemptId: secondId, refreshStartedAt: new Date(time),
    }));
  }
  assert.throws(() => readBinding({ ...connection, refreshAttemptId: secondId }));
  assert.throws(() => readBinding({ ...connection, refreshStartedAt: new Date(now) }));
});

test("reserva antiga permite novo convite explicito sem reutilizar token anterior", () => {
  assert.deepEqual(readBinding({
    ...connection, refreshAttemptId: secondId,
    refreshStartedAt: new Date(now - RECONNECT_COOLDOWN_MS),
  }), binding);
});

test("alteracao de id ou versao apos convite impede consumo", () => {
  assert.doesNotThrow(() => assertReconnectBinding(binding, connection, config, connection.restaurantId, now));
  for (const changed of [
    { ...connection, id: secondId },
    { ...connection, updatedAt: new Date(now) },
    { ...connection, sellerUserId: "999" },
  ]) {
    assert.throws(() => assertReconnectBinding(binding, changed, config, connection.restaurantId, now));
  }
});

test("CAS da reserva exige identidade versao credenciais e lock anteriores", () => {
  const where = reconnectReservationWhere(connection, config.restaurantSlug);
  assert.deepEqual(where, {
    id, restaurantId: connection.restaurantId,
    restaurant: { slug: config.restaurantSlug },
    environment: "PRODUCTION", applicationId: config.applicationId,
    sellerUserId: config.expectedSellerUserId, disconnectedAt: null,
    accessTokenEncrypted: connection.accessTokenEncrypted,
    refreshTokenEncrypted: connection.refreshTokenEncrypted,
    tokenExpiresAt: connection.tokenExpiresAt, updatedAt: connection.updatedAt,
    status: "REAUTHORIZATION_REQUIRED", refreshAttemptId: null, refreshStartedAt: null,
  });
  const reserved = {
    ...connection, refreshAttemptId: secondId,
    refreshStartedAt: new Date(now), updatedAt: new Date(now),
  };
  assert.notDeepEqual(reconnectReservationWhere(reserved, config.restaurantSlug), where);
});

test("CAS de conclusao nao permite outra tentativa nem outra identidade", () => {
  const started = new Date(now);
  const where = reconnectCompletionWhere(connection, config.restaurantSlug, secondId, started);
  assert.equal(where.id, id);
  assert.equal(where.sellerUserId, config.expectedSellerUserId);
  assert.equal(where.status, "REAUTHORIZATION_REQUIRED");
  assert.equal(where.refreshAttemptId, secondId);
  assert.equal(where.refreshStartedAt, started);
  assert.equal(where.accessTokenEncrypted, connection.accessTokenEncrypted);
  assert.equal(where.refreshTokenEncrypted, connection.refreshTokenEncrypted);
  assert.notDeepEqual(where, reconnectCompletionWhere(connection, config.restaurantSlug, id, started));
});

test("resposta OAuth de outro vendedor ou ambiente nao recupera a conexao", () => {
  const response = {
    access_token: "APP_USR-fixture-access", refresh_token: "fixture-refresh",
    public_key: "APP_USR-fixture-public", live_mode: true, user_id: 456,
    token_type: "bearer", scope: "read write offline_access", expires_in: 86400,
  };
  assert.equal(validateOAuthResponse(response, config, now).sellerUserId, "456");
  assert.throws(() => validateOAuthResponse({ ...response, user_id: 999 }, config, now));
  assert.throws(() => validateOAuthResponse({ ...response, live_mode: false }, config, now));
});
