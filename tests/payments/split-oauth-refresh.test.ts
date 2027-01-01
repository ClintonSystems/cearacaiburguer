import assert from "node:assert/strict";
import test from "node:test";

import {
  isAuthorizedOAuthRefreshCron,
  type ProductionOAuthConfig,
  readProductionOAuthRefreshConfig,
  REFRESH_WINDOW_MS,
  type RefreshConnection,
  type RefreshDependencies,
  requestProductionOAuthRefresh,
  runProductionOAuthRefresh,
} from "../../src/lib/mercado-pago-oauth-refresh-core";

const now = Date.parse("2026-12-31T01:00:00Z");
const cron = "fixture-cron-secret-000000000000000000000000";
const env = {
  NODE_ENV: "production",
  VERCEL_ENV: "production",
  MP_SPLIT_ENVIRONMENT: "PRODUCTION",
  MP_SPLIT_OAUTH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "false",
  MP_SPLIT_PRODUCTION_PROCESSING_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CHARGES_ENABLED: "false",
  MP_SPLIT_PRODUCTION_REFRESH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CLIENT_ID: "5678",
  MP_SPLIT_PRODUCTION_CLIENT_SECRET: "fixture-production-client-secret",
  MP_SPLIT_PRODUCTION_ORIGIN: "https://cearacaiburguer.com.br",
  MP_SPLIT_PRODUCTION_REDIRECT_URI: "https://cearacaiburguer.com.br/api/mercado-pago/oauth/callback",
  MP_SPLIT_PRODUCTION_RESTAURANT_SLUG: "ceara-acai-burguer",
  MP_SPLIT_PRODUCTION_SELLER_ID: "456",
  MP_SPLIT_TEST_SELLER_ID: "123",
  MP_SPLIT_PRODUCTION_DATABASE_HOST: "ep-example-prod-pooler.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DIRECT_HOST: "ep-example-prod.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DATABASE_NAME: "neondb",
  DATABASE_URL: "postgresql://fixture:fixture@ep-example-prod-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  DIRECT_URL: "postgresql://fixture:fixture@ep-example-prod.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64url"),
  MP_OAUTH_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString("base64url"),
  MP_SPLIT_PRODUCTION_WEBHOOK_SECRET: "production-fixture-only-not-a-real-secret",
  MP_SPLIT_WEBHOOK_SECRET: "test-fixture-only-not-a-real-secret",
  MP_ACCESS_TOKEN: "disabled-for-split-production",
  MP_TRANSPARENT_ACCESS_TOKEN: "disabled-for-split-production",
  ORDERS_ENABLED: "false",
  MP_SPLIT_PAYMENTS_ENABLED: "false",
  MP_SPLIT_REFUNDS_ENABLED: "false",
  MP_SPLIT_PIX_CANCEL_ENABLED: "false",
  MP_REFUNDS_ENABLED: "false",
  MP_PIX_CANCEL_ENABLED: "false",
  MP_PIX_TEST_APPROVAL: "false",
  WHATSAPP_ENABLED: "false",
  CRON_SECRET: cron,
};
const config = readProductionOAuthRefreshConfig(env);
const old = { accessToken: "APP_USR-old-fixture", refreshToken: "TG-old-fixture" };
const next = {
  user_id: 456,
  access_token: "APP_USR-new-fixture",
  refresh_token: "TG-new-fixture",
  token_type: "bearer",
  scope: "read write offline_access",
  expires_in: 15552000,
  live_mode: true,
};
const initial: RefreshConnection = {
  id: "fixture-connection",
  restaurantId: "fixture-restaurant",
  restaurantSlug: config.restaurantSlug,
  environment: "PRODUCTION",
  applicationId: config.applicationId,
  sellerUserId: config.expectedSellerUserId,
  status: "CONNECTED",
  accessTokenEncrypted: "fixture-encrypted-access",
  refreshTokenEncrypted: "fixture-encrypted-refresh",
  testPublicKey: null,
  productionPublicKey: "APP_USR-fixture-public",
  tokenExpiresAt: new Date(now + REFRESH_WINDOW_MS),
  scopes: ["read", "write", "offline_access"],
  refreshAttemptId: null,
  refreshStartedAt: null,
  updatedAt: new Date(now - 1000),
};

function harness(options: {
  connection?: RefreshConnection | null;
  response?: unknown;
  failRequest?: boolean;
  failPersist?: boolean;
  failReview?: boolean;
  failClaim?: boolean;
  failDecrypt?: boolean;
} = {}) {
  let row = options.connection === undefined ? { ...initial } : options.connection;
  const log = { decrypt: 0, claim: 0, request: 0, persist: 0, review: 0 };
  let stored: Parameters<RefreshDependencies["persist"]>[2] | undefined;
  const deps: RefreshDependencies = {
    now: () => now,
    async load() { return row ? { ...row } : null; },
    decrypt() {
      log.decrypt++;
      if (options.failDecrypt) throw new Error("fixture");
      return old;
    },
    async claim(snapshot, attempt) {
      log.claim++;
      if (options.failClaim || !row || row.refreshAttemptId || row.updatedAt !== snapshot.updatedAt) return false;
      row = { ...row, refreshAttemptId: attempt.id, refreshStartedAt: attempt.startedAt, updatedAt: new Date(now) };
      return true;
    },
    async request(_config, refreshToken) {
      log.request++;
      assert.equal(refreshToken, old.refreshToken);
      assert.ok(row?.refreshAttemptId);
      if (options.failRequest) throw new Error("fixture timeout");
      return options.response === undefined ? next : options.response;
    },
    async persist(_snapshot, attempt, tokens) {
      log.persist++;
      if (options.failPersist || !row || row.refreshAttemptId !== attempt.id) return false;
      stored = tokens;
      row = { ...row, tokenExpiresAt: tokens.expiresAt, refreshAttemptId: null, refreshStartedAt: null };
      return true;
    },
    async markReview(_snapshot, attempt) {
      log.review++;
      if (options.failReview) throw new Error("fixture unavailable");
      if (row?.refreshAttemptId === attempt.id) {
        row = { ...row, status: "REAUTHORIZATION_REQUIRED" };
      }
    },
  };

  return { run: () => runProductionOAuthRefresh(config, deps), log, row: () => row, stored: () => stored };
}

test("cron exige segredo distinto e Bearer exato", () => {
  assert.equal(isAuthorizedOAuthRefreshCron(env, "Bearer " + cron), true);
  for (const header of [null, cron, "bearer " + cron, "Bearer wrong", "Bearer " + cron + " "]) {
    assert.equal(isAuthorizedOAuthRefreshCron(env, header), false);
  }
  assert.equal(isAuthorizedOAuthRefreshCron({ ...env, CRON_SECRET: undefined }, "Bearer undefined"), false);
  assert.equal(isAuthorizedOAuthRefreshCron({ ...env, CRON_SECRET: env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET }, "Bearer " + env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET), false);
});

test("renovacao produtiva independente de novas vendas e da Public Key do checkout", () => {
  assert.equal(config.environment, "PRODUCTION");
  assert.equal(config.expectedSellerUserId, "456");
});

test("renovacao bloqueada sem flag, em preview, TEST, cadastro ou banco divergente", () => {
  for (const overrides of [
    { MP_SPLIT_PRODUCTION_REFRESH_ENABLED: undefined },
    { MP_SPLIT_PRODUCTION_REFRESH_ENABLED: "false" },
    { MP_SPLIT_PRODUCTION_REFRESH_ENABLED: "TRUE" },
    { MP_SPLIT_ENVIRONMENT: "TEST" },
    { NODE_ENV: "development" },
    { VERCEL_ENV: "preview" },
    { MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "true" },
    { MP_SPLIT_PRODUCTION_PROCESSING_ENABLED: "false" },
    { DATABASE_URL: "postgresql://fixture:fixture@ep-other-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require" },
  ]) {
    assert.throws(() => readProductionOAuthRefreshConfig({ ...env, ...overrides }));
  }
});

test("renova os dois tokens com reserva persistente e conserva public_key ausente", async () => {
  const h = harness();
  assert.equal(await h.run(), "REFRESHED");
  assert.equal(h.stored()?.accessToken, next.access_token);
  assert.equal(h.stored()?.refreshToken, next.refresh_token);
  assert.equal(h.stored()?.publicKey, initial.productionPublicKey);
  assert.equal(h.row()?.refreshAttemptId, null);
  assert.equal(await h.run(), "NOT_DUE");
  assert.deepEqual(h.log, { decrypt: 1, claim: 1, request: 1, persist: 1, review: 0 });
});

test("aceita public_key produtiva explicita da resposta", async () => {
  const h = harness({ response: { ...next, public_key: "APP_USR-nova-public" } });
  assert.equal(await h.run(), "REFRESHED");
  assert.equal(h.stored()?.publicKey, "APP_USR-nova-public");
});

test("nao renova antes da janela de quatorze dias", async () => {
  const h = harness({ connection: { ...initial, tokenExpiresAt: new Date(now + REFRESH_WINDOW_MS + 1) } });
  assert.equal(await h.run(), "NOT_DUE");
  assert.equal(h.log.decrypt, 0);
  assert.equal(h.log.claim, 0);
  assert.equal(h.log.request, 0);
});

test("nao renova conexao inexistente, expirada ou identidade divergente", async () => {
  const missing = harness({ connection: null });
  assert.equal(await missing.run(), "NOT_CONNECTED");
  for (const change of [
    { tokenExpiresAt: new Date(now) }, { tokenExpiresAt: null },
    { sellerUserId: "999" }, { applicationId: "999" }, { restaurantSlug: "outro" },
    { environment: "TEST" as const }, { status: "DISCONNECTED" },
    { status: "REAUTHORIZATION_REQUIRED" }, { refreshTokenEncrypted: null },
    { scopes: ["read", "write"] }, { productionPublicKey: "TEST-fixture" },
  ]) {
    const h = harness({ connection: { ...initial, ...change } });
    assert.equal(await h.run(), "REVIEW_REQUIRED");
    assert.equal(h.log.request, 0);
    assert.equal(h.log.claim, 0);
  }
});

test("erro de decifragem nao reserva e nao envia", async () => {
  const h = harness({ failDecrypt: true });
  assert.equal(await h.run(), "REVIEW_REQUIRED");
  assert.equal(h.log.claim, 0);
  assert.equal(h.log.request, 0);
});

test("reserva em andamento, incompleta ou antiga nunca e reutilizada", async () => {
  for (const [change, result] of [
    [{ refreshAttemptId: "pending", refreshStartedAt: new Date(now - 1000) }, "IN_PROGRESS"],
    [{ refreshAttemptId: "stale", refreshStartedAt: new Date(now - 600_000) }, "REVIEW_REQUIRED"],
    [{ refreshAttemptId: "incomplete" }, "REVIEW_REQUIRED"],
    [{ refreshStartedAt: new Date(now - 1000) }, "REVIEW_REQUIRED"],
    [{ refreshAttemptId: "future", refreshStartedAt: new Date(now + 1000) }, "REVIEW_REQUIRED"],
  ] as const) {
    const h = harness({ connection: { ...initial, ...change } });
    assert.equal(await h.run(), result);
    assert.equal(h.log.request, 0);
    assert.equal(h.log.claim, 0);
  }
});

test("duas execucoes concorrentes enviam somente uma tentativa", async () => {
  const h = harness();
  const results = await Promise.all([h.run(), h.run()]);
  assert.ok(results.includes("REFRESHED"));
  assert.ok(results.includes("IN_PROGRESS"));
  assert.equal(h.log.request, 1);
  assert.equal(h.log.persist, 1);
});

test("reserva perdida nao aciona o provedor", async () => {
  const h = harness({ failClaim: true });
  assert.equal(await h.run(), "IN_PROGRESS");
  assert.equal(h.log.request, 0);
});

test("timeout conserva reserva para revisao e nao repete POST", async () => {
  const h = harness({ failRequest: true });
  assert.equal(await h.run(), "REVIEW_REQUIRED");
  assert.equal(h.row()?.status, "REAUTHORIZATION_REQUIRED");
  assert.ok(h.row()?.refreshAttemptId);
  assert.equal(await h.run(), "REVIEW_REQUIRED");
  assert.equal(h.log.request, 1);
  assert.equal(h.log.persist, 0);
});

test("falha de persistencia ou da propria marcacao nao permite segundo POST", async () => {
  for (const failReview of [false, true]) {
    const h = harness({ failPersist: true, failReview });
    assert.equal(await h.run(), "REVIEW_REQUIRED");
    assert.ok(h.row()?.refreshAttemptId);
    assert.equal(await h.run(), failReview ? "IN_PROGRESS" : "REVIEW_REQUIRED");
    assert.equal(h.log.request, 1);
  }
});

test("respostas divergentes sao bloqueadas sem persistir tokens", async () => {
  for (const change of [
    { user_id: 999 }, { live_mode: false }, { live_mode: undefined },
    { access_token: "TEST-wrong" }, { public_key: "TEST-wrong" }, { public_key: null },
    { refresh_token: old.refreshToken }, { access_token: old.accessToken },
    { refresh_token: next.access_token }, { scope: "read write" },
    { token_type: "other" }, { expires_in: 3600 }, { expires_in: 0 },
  ]) {
    const h = harness({ response: { ...next, ...change } });
    assert.equal(await h.run(), "REVIEW_REQUIRED");
    assert.equal(h.log.persist, 0);
    assert.equal(h.log.review, 1);
    assert.ok(h.row()?.refreshAttemptId);
  }
});

test("requisicao envia somente o refresh grant ao endpoint oficial sem retry", async () => {
  let calls = 0;
  const result = await requestProductionOAuthRefresh(config, old.refreshToken, async (url, options) => {
    calls++;
    assert.equal(url, "https://api.mercadopago.com/oauth/token");
    assert.equal(options?.method, "POST");
    assert.equal(options?.redirect, "error");
    assert.ok(options?.signal);
    assert.deepEqual(JSON.parse(String(options?.body)), {
      client_id: config.applicationId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token",
      refresh_token: old.refreshToken,
    });
    return Response.json(next);
  });
  assert.deepEqual(result, next);
  assert.equal(calls, 1);
  await assert.rejects(requestProductionOAuthRefresh(config, old.refreshToken, async () => {
    calls++;
    return new Response(null, { status: 500 });
  }));
  assert.equal(calls, 2);
  await assert.rejects(requestProductionOAuthRefresh({
    ...config, environment: "TEST",
  } as unknown as ProductionOAuthConfig, old.refreshToken, async () => {
    throw new Error("nao deve enviar");
  }));
});
