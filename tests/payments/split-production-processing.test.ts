import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSplitChargeAllowed,
  assertSplitFinancialOperationAllowed,
  matchesSplitRuntimeCredential,
  matchesProviderEnvironment,
  matchesSplitCredentialPrefix,
  readMercadoPagoOAuthConfig,
  selectSplitCheckoutPublicKey,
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

const integratorPublicKey = "APP_USR-00000000-0000-4000-8000-000000000001";

const pilot: Env = {
  ...production,
  ORDERS_ENABLED: "true",
  MP_SPLIT_PAYMENTS_ENABLED: "true",
  MP_TRANSPARENT_ENABLED: "true",
  MP_SPLIT_WEBHOOK_ENABLED: "true",
  MP_SPLIT_PRODUCTION_CHARGES_ENABLED: "true",
  MP_SPLIT_PRODUCTION_MAX_PAYMENT_IN_CENTS: "10000",
  MP_SPLIT_PRODUCTION_PUBLIC_KEY: integratorPublicKey,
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

const sellerCredential = {
  environment: "PRODUCTION" as const,
  publicKey: "APP_USR-00000000-0000-4000-8000-000000000002",
  accessToken: "APP_USR-fixture-seller-access-token",
};

test("checkout TEST conserva a Public Key OAuth homologada", () => {
  const credential = {
    environment: "TEST" as const,
    publicKey: "TEST-fixture-public",
    accessToken: "TEST-fixture-access",
  };
  assert.equal(selectSplitCheckoutPublicKey(credential, {
    MP_SPLIT_ENVIRONMENT: "TEST",
    MP_SPLIT_PRODUCTION_PUBLIC_KEY: integratorPublicKey,
  }), credential.publicKey);
});

test("checkout de producao utiliza Public Key do integrador e nao a do vendedor", () => {
  assert.equal(selectSplitCheckoutPublicKey(sellerCredential, pilot), integratorPublicKey);
  assert.notEqual(selectSplitCheckoutPublicKey(sellerCredential, pilot), sellerCredential.publicKey);
});

test("checkout bloqueia ambiente divergente ou credencial OAuth incompatível", () => {
  assert.equal(selectSplitCheckoutPublicKey(sellerCredential, {
    ...pilot, MP_SPLIT_ENVIRONMENT: "TEST",
  }), null);
  assert.equal(selectSplitCheckoutPublicKey(sellerCredential, {}), null);
  assert.equal(selectSplitCheckoutPublicKey({
    ...sellerCredential, publicKey: "TEST-fixture",
  }, pilot), null);
});

test("checkout de producao nunca recorre a chave do vendedor quando config falha", () => {
  for (const value of [
    undefined, "", "TEST-00000000-0000-4000-8000-000000000001",
    "APP_USR-", "APP_USR-123456789-123456-aaaaaaaaaaaaaaaaaaaa-123456789",
    " " + integratorPublicKey, integratorPublicKey + "\n",
  ]) {
    const invalid = { ...pilot, MP_SPLIT_PRODUCTION_PUBLIC_KEY: value };
    assert.equal(selectSplitCheckoutPublicKey(sellerCredential, invalid), null);
    assert.throws(() => assertSplitChargeAllowed(invalid, 1680), /Public Key Split/);
  }
});

test("checkout nao expõe credencial privada configurada como Public Key", () => {
  assert.equal(selectSplitCheckoutPublicKey({
    ...sellerCredential, accessToken: integratorPublicKey,
  }, pilot), null);
  assert.equal(selectSplitCheckoutPublicKey(sellerCredential, {
    ...pilot, MP_SPLIT_PRODUCTION_CLIENT_SECRET: integratorPublicKey,
  }), null);
});

test("ausencia da Public Key do integrador nao bloqueia conciliacao ou operacoes de saida", () => {
  assert.equal(readMercadoPagoOAuthConfig(production, "processing").environment, "PRODUCTION");
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed({
    ...production, MP_SPLIT_REFUNDS_ENABLED: "true",
    MP_SPLIT_PRODUCTION_REFUNDS_ENABLED: "true",
    MP_SPLIT_WEBHOOK_ENABLED: "true",
  }, "refund"));
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed({
    ...production, MP_SPLIT_PIX_CANCEL_ENABLED: "true",
    MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED: "true",
    MP_SPLIT_WEBHOOK_ENABLED: "true",
  }, "pixCancel"));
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

const reversal = {
  ...production,
  MP_SPLIT_WEBHOOK_ENABLED: "true",
  MP_SPLIT_PRODUCTION_REFUNDS_ENABLED: "true",
  MP_SPLIT_REFUNDS_ENABLED: "true",
};
const pixCancel = {
  ...production,
  MP_SPLIT_WEBHOOK_ENABLED: "true",
  MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED: "true",
  MP_SPLIT_PIX_CANCEL_ENABLED: "true",
};

test("estorno produtivo requer autorizacao dupla sem depender de vendas ativas", () => {
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed(reversal, "refund"));
  assert.throws(() => assertSplitFinancialOperationAllowed(reversal, "pixCancel"));
  assert.throws(() => assertSplitChargeAllowed(reversal, 1680));
});

test("cancelamento Pix produtivo requer autorizacao dupla independente", () => {
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed(pixCancel, "pixCancel"));
  assert.throws(() => assertSplitFinancialOperationAllowed(pixCancel, "refund"));
  assert.throws(() => assertSplitChargeAllowed(pixCancel, 1680));
});

test("estorno e cancelamento habilitados nao removem trava de novas cobrancas", () => {
  const both = {...pilot,
    MP_SPLIT_PRODUCTION_REFUNDS_ENABLED: "true", MP_SPLIT_REFUNDS_ENABLED: "true",
    MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED: "true", MP_SPLIT_PIX_CANCEL_ENABLED: "true",
  };
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed(both, "refund"));
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed(both, "pixCancel"));
  assert.throws(() => assertSplitChargeAllowed(both, 1680), /bloqueadas nesta etapa/);
});

for (const [operation, env, base, productionFlag] of [
  ["refund", reversal, "MP_SPLIT_REFUNDS_ENABLED", "MP_SPLIT_PRODUCTION_REFUNDS_ENABLED"],
  ["pixCancel", pixCancel, "MP_SPLIT_PIX_CANCEL_ENABLED", "MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED"],
] as const) {
  test(operation + ": bloqueia as flags ausentes, falsas ou invalidas", () => {
    for (const key of [base, productionFlag, "MP_SPLIT_WEBHOOK_ENABLED", "MP_SPLIT_PRODUCTION_PROCESSING_ENABLED"]) {
      for (const value of [undefined, "false", "TRUE"]) {
        assert.throws(() => assertSplitFinancialOperationAllowed({...env, [key]: value}, operation));
      }
    }
  });

  test(operation + ": permite consulta depois de desligar mutacoes", () => {
    const stopped = {...env, [base]: "false"};
    assert.equal(readMercadoPagoOAuthConfig(stopped, "processing").environment, "PRODUCTION");
    assert.throws(() => assertSplitFinancialOperationAllowed(stopped, operation));
  });

  test(operation + ": bloqueia OAuth de cadastro, flags legadas e banco errado", () => {
    for (const changes of [
      {MP_SPLIT_PRODUCTION_OAUTH_ENABLED: "true"},
      {MP_REFUNDS_ENABLED: "true"},
      {MP_PIX_CANCEL_ENABLED: "true"},
      {MP_PIX_TEST_APPROVAL: "true"},
      {DATABASE_URL: "postgresql://fixture:fixture@ep-other-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require"},
    ]) {
      assert.throws(() => assertSplitFinancialOperationAllowed({...env, ...changes}, operation));
    }
  });
}

test("TEST conserva as flags de operacao existentes", () => {
  const sandbox = { MP_SPLIT_ENVIRONMENT: "TEST", MP_SPLIT_REFUNDS_ENABLED: "true", MP_SPLIT_PIX_CANCEL_ENABLED: "false" };
  assert.doesNotThrow(() => assertSplitFinancialOperationAllowed(sandbox, "refund"));
  assert.throws(() => assertSplitFinancialOperationAllowed(sandbox, "pixCancel"));
  assert.throws(() => assertSplitFinancialOperationAllowed({...sandbox, MP_SPLIT_ENVIRONMENT: "OTHER"}, "refund"));
});

test("credencial remota precisa corresponder ao ambiente, aplicacao e vendedor configurados", () => {
  const config = readMercadoPagoOAuthConfig(reversal, "processing");
  const credential = { environment: "PRODUCTION", applicationId: config.applicationId,
    sellerUserId: config.expectedSellerUserId, accessToken: "APP_USR-fixture" };
  assert.equal(matchesSplitRuntimeCredential(config, credential), true);
  for (const changes of [
    {environment: "TEST"}, {environment: "other"}, {applicationId: "1234"},
    {sellerUserId: "123"}, {accessToken: "TEST-fixture"}, {accessToken: null},
  ]) {
    assert.equal(matchesSplitRuntimeCredential(config, {...credential, ...changes}), false);
  }
});
