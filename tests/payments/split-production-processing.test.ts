import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSplitChargeAllowed,
  matchesProviderEnvironment,
  matchesSplitCredentialPrefix,
  readMercadoPagoOAuthConfig,
  selectSplitPublicKey,
} from "../../src/lib/mercado-pago-oauth-environment";
import { readSplitWebhookReference } from "../../src/lib/mercado-pago-split-webhook";

type Env = Record<string, string | undefined>;
const production: Env = {
  NODE_ENV: "production",
  MP_SPLIT_ENVIRONMENT: "PRODUCTION",
  MP_SPLIT_OAUTH_ENABLED: "true",
  MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "false",
  MP_SPLIT_PRODUCTION_PROCESSING_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CHARGES_ENABLED: "false",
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
  MP_SPLIT_REFUNDS_ENABLED: "false",
  MP_SPLIT_PIX_CANCEL_ENABLED: "false",
  MP_REFUNDS_ENABLED: "false",
  MP_PIX_CANCEL_ENABLED: "false",
  MP_PIX_TEST_APPROVAL: "false",
  WHATSAPP_ENABLED: "false",
};

const pilot: Env = {
  ...production,
  ORDERS_ENABLED: "true",
  MP_SPLIT_PAYMENTS_ENABLED: "true",
  MP_TRANSPARENT_ENABLED: "true",
  MP_SPLIT_WEBHOOK_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CHARGES_ENABLED: "true",
  MP_SPLIT_PRODUCTION_MAX_PAYMENT_IN_CENTS: "10000",
};

test("configuracao de operacao aceita leitura produtiva sem cobranca", () => {
  const config = readMercadoPagoOAuthConfig(production, "processing");
  assert.equal(config.environment, "PRODUCTION");
  assert.equal(config.applicationId, "5678");
  assert.equal(config.expectedSellerUserId, "456");
  assert.throws(() => readMercadoPagoOAuthConfig(production));
});

for (const [key, value] of [
  ["MP_SPLIT_PRODUCTION_PROCESSING_ENABLED", "false"],
  ["MP_SPLIT_PRODUCTION_OAUTH_ENABLED", "true"],
  ["MP_SPLIT_PRODUCTION_CHARGES_ENABLED", undefined],
  ["MP_SPLIT_PRODUCTION_WEBHOOK_SECRET", undefined],
  ["MP_SPLIT_PRODUCTION_WEBHOOK_SECRET", "short"],
  ["MP_SPLIT_PRODUCTION_WEBHOOK_SECRET", production.MP_SPLIT_WEBHOOK_SECRET],
  ["MP_ACCESS_TOKEN", "APP_USR-fixture"],
  ["MP_TRANSPARENT_ACCESS_TOKEN", "TEST-fixture"],
  ["MP_PIX_TEST_APPROVAL", "true"],
  ["MP_SPLIT_REFUNDS_ENABLED", "true"],
  ["MP_SPLIT_PIX_CANCEL_ENABLED", "true"],
  ["MP_REFUNDS_ENABLED", "true"],
  ["MP_PIX_CANCEL_ENABLED", "true"],
  ["WHATSAPP_ENABLED", "true"],
  ["NODE_ENV", "development"],
  ["MP_SPLIT_PRODUCTION_CLIENT_ID", undefined],
  ["MP_SPLIT_PRODUCTION_SELLER_ID", "123"],
  ["MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY", production.MP_OAUTH_ENCRYPTION_KEY],
  ["DATABASE_URL", "postgresql://fixture:fixture@ep-other-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require"],
] as const) {
  test("operacao bloqueia configuracao divergente: " + key + " (" + (value === undefined ? "ausente" : "alterada") + ")", () => {
    assert.throws(() => readMercadoPagoOAuthConfig({ ...production, [key]: value }, "processing"));
  });
}

test("cobrancas reais permanecem bloqueadas inclusive com todas as flags de piloto", () => {
  assert.throws(() => assertSplitChargeAllowed(pilot, 1680), /bloqueadas nesta etapa/);
  assert.throws(() => assertSplitChargeAllowed(pilot), /bloqueadas nesta etapa/);
});

for (const key of ["ORDERS_ENABLED", "MP_SPLIT_PAYMENTS_ENABLED", "MP_TRANSPARENT_ENABLED", "MP_SPLIT_WEBHOOK_ENABLED", "MP_SPLIT_PRODUCTION_CHARGES_ENABLED"]) {
  test("cobranca bloqueia flag ausente ou desligada: " + key, () => {
    for (const value of [undefined, "false"]) {
      assert.throws(() => assertSplitChargeAllowed({ ...pilot, [key]: value }, 1680), /desativados|acima do teto|Processamento Split de producao bloqueado/);
    }
  });
}

test("teto piloto recusa limite invalido e valor fora dos limites", () => {
  for (const limit of [undefined, "0", "10001", "1e4", "10.5", "-1"]) {
    assert.throws(() => assertSplitChargeAllowed({ ...pilot, MP_SPLIT_PRODUCTION_MAX_PAYMENT_IN_CENTS: limit }, 1680), /acima do teto/);
  }
  for (const amount of [0, -1, NaN, Infinity, 0.5, 10001]) {
    assert.throws(() => assertSplitChargeAllowed(pilot, amount), /acima do teto/);
  }
});

test("TEST preserva o fluxo de cobranca com flags autorizadas", () => {
  const env = { MP_SPLIT_ENVIRONMENT: "TEST", ORDERS_ENABLED: "true", MP_SPLIT_PAYMENTS_ENABLED: "true", MP_TRANSPARENT_ENABLED: "true" };
  assert.doesNotThrow(() => assertSplitChargeAllowed(env, 1680));
  assert.throws(() => assertSplitChargeAllowed({ ...env, ORDERS_ENABLED: "false" }));
  assert.throws(() => assertSplitChargeAllowed({ ...env, MP_SPLIT_ENVIRONMENT: "unknown" }));
});

test("live_mode exige booleano correspondente ao ambiente", () => {
  assert.equal(matchesProviderEnvironment(false, "TEST"), true);
  assert.equal(matchesProviderEnvironment(true, "PRODUCTION"), true);
  for (const value of [undefined, null, "false", "true", 0, 1]) {
    assert.equal(matchesProviderEnvironment(value, "TEST"), false);
    assert.equal(matchesProviderEnvironment(value, "PRODUCTION"), false);
  }
  assert.equal(matchesProviderEnvironment(true, "TEST"), false);
  assert.equal(matchesProviderEnvironment(false, "PRODUCTION"), false);
});

test("credenciais sem prefixo ou de outro ambiente sao rejeitadas", () => {
  assert.equal(matchesSplitCredentialPrefix("TEST-fixture", "TEST"), true);
  assert.equal(matchesSplitCredentialPrefix("APP_USR-fixture", "PRODUCTION"), true);
  assert.equal(matchesSplitCredentialPrefix("TEST-fixture", "PRODUCTION"), false);
  assert.equal(matchesSplitCredentialPrefix("APP_USR-fixture", "TEST"), false);
  for (const key of ["TEST-", "APP_USR-", "", "APP_USR-bad key", null]) {
    assert.equal(matchesSplitCredentialPrefix(key, "PRODUCTION"), false);
    assert.equal(matchesSplitCredentialPrefix(key, "TEST"), false);
  }
});

test("public key exclusiva do ambiente congelado", () => {
  const testConnection = { environment: "TEST", testPublicKey: "TEST-fixture", productionPublicKey: null };
  const prodConnection = { environment: "PRODUCTION", testPublicKey: null, productionPublicKey: "APP_USR-fixture" };
  assert.equal(selectSplitPublicKey(testConnection, "TEST"), "TEST-fixture");
  assert.equal(selectSplitPublicKey(prodConnection, "PRODUCTION"), "APP_USR-fixture");
  assert.equal(selectSplitPublicKey(testConnection, "PRODUCTION"), null);
  assert.equal(selectSplitPublicKey(prodConnection, "TEST"), null);
  assert.equal(selectSplitPublicKey({ ...prodConnection, testPublicKey: "TEST-fixture" }, "PRODUCTION"), null);
  assert.equal(selectSplitPublicKey({ ...prodConnection, productionPublicKey: "TEST-fixture" }, "PRODUCTION"), null);
  assert.equal(selectSplitPublicKey({ ...prodConnection, productionPublicKey: null }, "PRODUCTION"), null);
});

test("webhook de producao exige pagamento real, identidade e moeda corretas", () => {
  const ref = "ed73aecd-d0e4-4d57-8568-b8c6c06f11ea";
  const provider = { id: 12345, collector_id: 456, external_reference: ref, currency_id: "BRL", live_mode: true };
  assert.equal(readSplitWebhookReference(provider, "12345", "456", "PRODUCTION"), ref);
  for (const changes of [{ live_mode: false }, { live_mode: undefined }, { live_mode: "true" }, { collector_id: 123 }, { currency_id: "USD" }, { id: 12346 }]) {
    assert.throws(() => readSplitWebhookReference({ ...provider, ...changes }, "12345", "456", "PRODUCTION"));
  }
  assert.throws(() => readSplitWebhookReference(provider, "12345", "456", "TEST"));
});
