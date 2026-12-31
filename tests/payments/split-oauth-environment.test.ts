import assert from "node:assert/strict";
import test from "node:test";

import {
  readMercadoPagoOAuthConfig,
  validateOAuthResponse,
} from "../../src/lib/mercado-pago-oauth-environment";

type Env = Record<string, string | undefined>;
const key = Buffer.alloc(32, 1).toString("base64url");
const testKey = Buffer.alloc(32, 2).toString("base64url");
const sandbox: Env = {
  MP_SPLIT_ENVIRONMENT: "TEST",
  MP_SPLIT_OAUTH_ENABLED: "true",
  MP_SPLIT_CLIENT_ID: "1234",
  MP_SPLIT_CLIENT_SECRET: "sandbox-secret-example",
  MP_SPLIT_REDIRECT_URI: "https://sandbox.example.com/api/mercado-pago/oauth/callback",
  MP_SPLIT_RESTAURANT_SLUG: "ceara-acai-burguer",
  MP_SPLIT_TEST_SELLER_ID: "123",
};
const production: Env = {
  ...sandbox,
  NODE_ENV: "production",
  MP_SPLIT_ENVIRONMENT: "PRODUCTION",
  MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CLIENT_ID: "5678",
  MP_SPLIT_PRODUCTION_CLIENT_SECRET: "production-secret-example",
  MP_SPLIT_PRODUCTION_ORIGIN: "https://cearacaiburguer.com.br",
  MP_SPLIT_PRODUCTION_REDIRECT_URI: "https://cearacaiburguer.com.br/api/mercado-pago/oauth/callback",
  MP_SPLIT_PRODUCTION_RESTAURANT_SLUG: "ceara-acai-burguer",
  MP_SPLIT_PRODUCTION_SELLER_ID: "456",
  MP_SPLIT_PRODUCTION_DATABASE_HOST: "ep-example-prod-pooler.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DIRECT_HOST: "ep-example-prod.sa-east-1.aws.neon.tech",
  MP_SPLIT_PRODUCTION_DATABASE_NAME: "neondb",
  DATABASE_URL: "postgresql://fixture:fixture@ep-example-prod-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  DIRECT_URL: "postgresql://fixture:fixture@ep-example-prod.sa-east-1.aws.neon.tech/neondb?sslmode=require",
  MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: key,
  MP_OAUTH_ENCRYPTION_KEY: testKey,
  MP_ACCESS_TOKEN: "disabled-for-oauth-enrollment",
  MP_TRANSPARENT_ACCESS_TOKEN: "disabled-for-oauth-enrollment",
  ORDERS_ENABLED: "false",
  MP_SPLIT_PAYMENTS_ENABLED: "false",
  MP_SPLIT_WEBHOOK_ENABLED: "false",
  MP_SPLIT_REFUNDS_ENABLED: "false",
  MP_SPLIT_PIX_CANCEL_ENABLED: "false",
  MP_TRANSPARENT_ENABLED: "false",
  MP_TRANSPARENT_CARD_ENABLED: "false",
  MP_REFUNDS_ENABLED: "false",
  MP_PIX_CANCEL_ENABLED: "false",
  MP_PIX_TEST_APPROVAL: "false",
  WHATSAPP_ENABLED: "false",
};

function rejectsConfig(changes: Env) {
  assert.throws(() => readMercadoPagoOAuthConfig({ ...production, ...changes }));
}

test("mantem as credenciais de TEST existentes", () => {
  const config = readMercadoPagoOAuthConfig(sandbox);
  assert.equal(config.environment, "TEST");
  assert.equal(config.applicationId, "1234");
  assert.equal(config.expectedSellerUserId, "123");
});

test("cadastro produtivo usa exclusivamente configuracao de producao", () => {
  const config = readMercadoPagoOAuthConfig(production);
  assert.equal(config.environment, "PRODUCTION");
  assert.equal(config.applicationId, "5678");
  assert.equal(config.expectedSellerUserId, "456");
  assert.equal(config.clientSecret, production.MP_SPLIT_PRODUCTION_CLIENT_SECRET);
});

test("ambiente ausente ou desconhecido e bloqueado", () => {
  rejectsConfig({ MP_SPLIT_ENVIRONMENT: undefined });
  rejectsConfig({ MP_SPLIT_ENVIRONMENT: "production" });
});

test("cadastro produtivo exige as duas flags OAuth", () => {
  rejectsConfig({ MP_SPLIT_OAUTH_ENABLED: "false" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "false" });
});

test("cadastro produtivo exige NODE_ENV production", () => {
  rejectsConfig({ NODE_ENV: "development" });
  rejectsConfig({ NODE_ENV: "test" });
});

for (const name of [
  "ORDERS_ENABLED", "MP_SPLIT_PAYMENTS_ENABLED", "MP_SPLIT_WEBHOOK_ENABLED",
  "MP_SPLIT_REFUNDS_ENABLED", "MP_SPLIT_PIX_CANCEL_ENABLED",
  "MP_TRANSPARENT_ENABLED", "MP_TRANSPARENT_CARD_ENABLED", "MP_REFUNDS_ENABLED",
  "MP_PIX_CANCEL_ENABLED", "MP_PIX_TEST_APPROVAL", "WHATSAPP_ENABLED",
]) {
  test("cadastro produtivo bloqueia flag ativa ou ausente: " + name, () => {
    rejectsConfig({ [name]: "true" });
    rejectsConfig({ [name]: undefined });
  });
}

test("bloqueia credenciais convencionais ativas durante cadastro", () => {
  rejectsConfig({ MP_ACCESS_TOKEN: "APP_USR-fixture" });
  rejectsConfig({ MP_TRANSPARENT_ACCESS_TOKEN: "APP_USR-fixture" });
});

test("nenhum fallback para Client ID, Secret ou vendedor TEST", () => {
  rejectsConfig({ MP_SPLIT_PRODUCTION_CLIENT_ID: undefined });
  rejectsConfig({ MP_SPLIT_PRODUCTION_CLIENT_SECRET: undefined });
  rejectsConfig({ MP_SPLIT_PRODUCTION_SELLER_ID: undefined });
  rejectsConfig({ MP_SPLIT_PRODUCTION_SELLER_ID: "123" });
});

test("chave de criptografia produtiva valida e distinta", () => {
  rejectsConfig({ MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: undefined });
  rejectsConfig({ MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: "invalid" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY: testKey });
});

test("retorno em HTTPS e origem real explicitamente fixada", () => {
  rejectsConfig({ MP_SPLIT_PRODUCTION_REDIRECT_URI: "http://cearacaiburguer.com.br/api/mercado-pago/oauth/callback" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_REDIRECT_URI: "https://other.example.com/api/mercado-pago/oauth/callback" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_REDIRECT_URI: "https://cearacaiburguer.com.br/wrong" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_REDIRECT_URI: production.MP_SPLIT_PRODUCTION_REDIRECT_URI + "?foo=bar" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_ORIGIN: "https://sandbox.trycloudflare.com",
    MP_SPLIT_PRODUCTION_REDIRECT_URI: "https://sandbox.trycloudflare.com/api/mercado-pago/oauth/callback" });
});

test("rejeita host de banco divergente ou nao configurado", () => {
  rejectsConfig({ MP_SPLIT_PRODUCTION_DATABASE_HOST: undefined });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL!.replace("ep-example-prod-pooler", "ep-another-pooler") });
});

test("bloqueia bancos de homologacao mesmo se declarados como producao", () => {
  for (const host of [
    "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech",
    "ep-soft-leaf-acsnan7l-pooler.sa-east-1.aws.neon.tech",
  ]) {
    rejectsConfig({ MP_SPLIT_PRODUCTION_DATABASE_HOST: host,
      DATABASE_URL: "postgresql://fixture:fixture@" + host + "/neondb?sslmode=require" });
  }
});

test("rejeita banco errado, schema diferente, protocolos e portas indevidas", () => {
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL!.replace("/neondb", "/other") });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL + "&schema=other" });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL!.replace("postgresql:", "http:") });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL!.replace("/neondb", ":5433/neondb") });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL!.replace("sslmode=require", "sslmode=disable") });
  rejectsConfig({ DATABASE_URL: production.DATABASE_URL + "&host=another" });
});

test("pooler e direct devem pertencer ao mesmo endpoint produtivo", () => {
  rejectsConfig({
    MP_SPLIT_PRODUCTION_DIRECT_HOST: "ep-other.sa-east-1.aws.neon.tech",
    DIRECT_URL: production.DIRECT_URL!.replace("ep-example-prod", "ep-other"),
  });
});

const config = readMercadoPagoOAuthConfig(production);
const testConfig = readMercadoPagoOAuthConfig(sandbox);
const response = {
  access_token: "APP_USR-fixture-access",
  public_key: "APP_USR-fixture-public",
  refresh_token: "fixture-refresh",
  token_type: "bearer",
  scope: "read write offline_access",
  expires_in: 3600,
  user_id: 456,
  live_mode: true,
};
const testResponse = {
  ...response, access_token: "TEST-fixture-access", public_key: "TEST-fixture-public",
  user_id: 123, live_mode: false,
};

test("aceita resposta OAuth produtiva com vendedor e modo confirmados", () => {
  const tokens = validateOAuthResponse(response, config, 0);
  assert.equal(tokens.sellerUserId, "456");
  assert.equal(tokens.expiresAt.getTime(), 3600000);
});

test("aceita resposta TEST anterior inclusive sem live_mode", () => {
  assert.equal(validateOAuthResponse(testResponse, testConfig).sellerUserId, "123");
  validateOAuthResponse({ ...testResponse, live_mode: undefined }, testConfig);
});

test("rejeita chave de TEST em producao e inverso", () => {
  assert.throws(() => validateOAuthResponse({ ...response, access_token: "TEST-fixture" }, config));
  assert.throws(() => validateOAuthResponse({ ...response, public_key: "TEST-fixture" }, config));
  assert.throws(() => validateOAuthResponse({ ...testResponse, public_key: "APP_USR-fixture" }, testConfig));
});

test("producao exige live_mode true e TEST rejeita true", () => {
  for (const mode of [false, undefined, "true", null]) {
    assert.throws(() => validateOAuthResponse({ ...response, live_mode: mode }, config));
  }
  assert.throws(() => validateOAuthResponse({ ...testResponse, live_mode: true }, testConfig));
});

test("rejeita outro vendedor ou identificador inseguro", () => {
  for (const user_id of [123, 456.1, Number.MAX_SAFE_INTEGER + 1, null]) {
    assert.throws(() => validateOAuthResponse({ ...response, user_id }, config));
  }
});

test("rejeita credenciais vazias, permissao incompleta e expiracao invalida", () => {
  for (const changes of [
    { refresh_token: "" }, { scope: "read write" }, { token_type: "other" },
    { expires_in: 0 }, { expires_in: 1.5 }, { expires_in: 400 * 86400 },
    { public_key: "APP_USR-" }, { access_token: "APP_USR-bad value" },
  ]) {
    assert.throws(() => validateOAuthResponse({ ...response, ...changes }, config));
  }
});

test("cadastro OAuth produtivo nao permite flags dedicadas de saida", () => {
  rejectsConfig({ MP_SPLIT_PRODUCTION_REFUNDS_ENABLED: "true" });
  rejectsConfig({ MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED: "true" });
});
