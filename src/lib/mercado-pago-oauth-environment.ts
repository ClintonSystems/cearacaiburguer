export type MercadoPagoEnvironment = "TEST" | "PRODUCTION";

type EnvironmentVariables = Readonly<Record<string, string | undefined>>;

interface OAuthConfigBase {
  applicationId: string;
  clientSecret: string;
  redirectUri: string;
  restaurantSlug: string;
  expectedSellerUserId: string;
}

export type MercadoPagoOAuthConfig =
  | (OAuthConfigBase & { environment: "TEST" })
  | (OAuthConfigBase & { environment: "PRODUCTION" });

const CALLBACK_PATH = "/api/mercado-pago/oauth/callback";

// Bancos conhecidos de homologacao e dos testes de reserva.
const NON_PRODUCTION_HOSTS = new Set([
  "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech",
  "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech",
  "ep-soft-leaf-acsnan7l-pooler.sa-east-1.aws.neon.tech",
  "ep-soft-leaf-acsnan7l.sa-east-1.aws.neon.tech",
]);

// Nesta etapa apenas o cadastro OAuth e permitido. O processamento de
// pagamentos sera habilitado separadamente, depois de homologado.
const DISABLED_DURING_ENROLLMENT = [
  "ORDERS_ENABLED",
  "MP_SPLIT_PAYMENTS_ENABLED",
  "MP_SPLIT_WEBHOOK_ENABLED",
  "MP_SPLIT_REFUNDS_ENABLED",
  "MP_SPLIT_PIX_CANCEL_ENABLED",
  "MP_TRANSPARENT_ENABLED",
  "MP_TRANSPARENT_CARD_ENABLED",
  "MP_REFUNDS_ENABLED",
  "MP_PIX_CANCEL_ENABLED",
  "MP_PIX_TEST_APPROVAL",
  "WHATSAPP_ENABLED",
] as const;

function validEncryptionKey(value: string | undefined): boolean {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const key = Buffer.from(value, "base64url");
  return key.length === 32 && key.toString("base64url") === value;
}

function assertProductionDatabase(
  env: EnvironmentVariables,
  variable: "DATABASE_URL" | "DIRECT_URL",
  expectedHostVariable: string,
) {
  const expectedHost = env[expectedHostVariable] ?? "";
  const expectedName = env.MP_SPLIT_PRODUCTION_DATABASE_NAME ?? "";
  const url = new URL(env[variable] ?? "");

  if (
    !/^[a-z0-9.-]+\.neon\.tech$/.test(expectedHost) ||
    NON_PRODUCTION_HOSTS.has(expectedHost) ||
    !/^[a-zA-Z0-9_-]{1,63}$/.test(expectedName) ||
    url.protocol !== "postgresql:" ||
    url.hostname !== expectedHost ||
    url.pathname !== "/" + expectedName ||
    !url.username ||
    !url.password ||
    (url.port !== "" && url.port !== "5432") ||
    url.hash ||
    url.searchParams.getAll("schema").length > 1 ||
    (url.searchParams.get("schema") ?? "public") !== "public" ||
    url.searchParams.getAll("sslmode").length !== 1 ||
    !["require", "verify-ca", "verify-full"].includes(
      url.searchParams.get("sslmode") ?? "",
    ) ||
    [...url.searchParams.keys()].some((key) =>
      ["host", "hostaddr", "port", "dbname", "database", "service",
        "user", "password"].includes(key.toLowerCase()),
    )
  ) {
    throw new Error("Banco de producao OAuth nao autorizado.");
  }
}

// A validacao de banco, identidade e criptografia vale tanto para o
// cadastro quanto para a operacao. As portas de entrada sao independentes.
function assertProductionBase(env: EnvironmentVariables) {
  if (
    env.NODE_ENV !== "production" ||
    !validEncryptionKey(env.MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY) ||
    env.MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY === env.MP_OAUTH_ENCRYPTION_KEY
  ) {
    throw new Error("Ambiente OAuth de producao bloqueado.");
  }

  assertProductionDatabase(env, "DATABASE_URL", "MP_SPLIT_PRODUCTION_DATABASE_HOST");
  assertProductionDatabase(env, "DIRECT_URL", "MP_SPLIT_PRODUCTION_DIRECT_HOST");

  const pooler = new URL(env.DATABASE_URL!);
  const direct = new URL(env.DIRECT_URL!);
  if (
    !pooler.hostname.includes("-pooler.") ||
    direct.hostname.includes("-pooler.") ||
    pooler.hostname.replace("-pooler.", ".") !== direct.hostname
  ) {
    throw new Error("Conexoes de producao OAuth divergentes.");
  }
}

const FINANCIAL_OPERATIONS = {
  refund: ["MP_SPLIT_REFUNDS_ENABLED", "MP_SPLIT_PRODUCTION_REFUNDS_ENABLED"],
  pixCancel: ["MP_SPLIT_PIX_CANCEL_ENABLED", "MP_SPLIT_PRODUCTION_PIX_CANCEL_ENABLED"],
} as const;

export type SplitFinancialOperation = keyof typeof FINANCIAL_OPERATIONS;

function validProductionFinancialFlags(env: EnvironmentVariables): boolean {
  return Object.values(FINANCIAL_OPERATIONS).every(([base, production]) =>
    (env[base] === "false" || env[base] === "true") &&
    (env[production] === undefined || env[production] === "false" ||
      env[production] === "true") &&
    (env[base] !== "true" || env[production] === "true"),
  );
}

function assertProductionEnrollment(env: EnvironmentVariables) {
  if (
    env.MP_SPLIT_PRODUCTION_OAUTH_ENABLED !== "true" ||
    env.MP_SPLIT_PRODUCTION_REFRESH_ENABLED === "true" ||
    env.MP_SPLIT_PRODUCTION_PROCESSING_ENABLED === "true" ||
    env.MP_SPLIT_PRODUCTION_CHARGES_ENABLED === "true" ||
    Object.values(FINANCIAL_OPERATIONS).some(([, flag]) => env[flag] === "true") ||
    env.MP_ACCESS_TOKEN !== "disabled-for-oauth-enrollment" ||
    (env.MP_TRANSPARENT_ACCESS_TOKEN &&
      env.MP_TRANSPARENT_ACCESS_TOKEN !== "disabled-for-oauth-enrollment") ||
    DISABLED_DURING_ENROLLMENT.some((key) => env[key] !== "false")
  ) {
    throw new Error("Cadastro OAuth de producao bloqueado.");
  }
  assertProductionBase(env);
}

function assertProductionProcessing(env: EnvironmentVariables) {
  const secret = env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET;
  if (
    env.MP_SPLIT_PRODUCTION_PROCESSING_ENABLED !== "true" ||
    env.MP_SPLIT_PRODUCTION_OAUTH_ENABLED !== "false" ||
    (env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED !== undefined &&
      env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED !== "false") ||
    !["true", "false"].includes(env.MP_SPLIT_PRODUCTION_CHARGES_ENABLED ?? "") ||
    env.MP_ACCESS_TOKEN !== "disabled-for-split-production" ||
    (env.MP_TRANSPARENT_ACCESS_TOKEN &&
      env.MP_TRANSPARENT_ACCESS_TOKEN !== "disabled-for-split-production") ||
    env.MP_REFUNDS_ENABLED !== "false" ||
    env.MP_PIX_CANCEL_ENABLED !== "false" ||
    env.MP_PIX_TEST_APPROVAL !== "false" ||
    !validProductionFinancialFlags(env) ||
    env.WHATSAPP_ENABLED !== "false" ||
    !secret || !/^[^\s]{32,512}$/.test(secret) ||
    secret === env.MP_SPLIT_WEBHOOK_SECRET
  ) {
    throw new Error("Processamento Split de producao bloqueado.");
  }
  assertProductionBase(env);
}

export function readMercadoPagoOAuthConfig(
  env: EnvironmentVariables,
  purpose: "enrollment" | "processing" = "enrollment",
): MercadoPagoOAuthConfig {
  const environment = env.MP_SPLIT_ENVIRONMENT;

  if (
    env.MP_SPLIT_OAUTH_ENABLED !== "true" ||
    (environment !== "TEST" && environment !== "PRODUCTION")
  ) {
    throw new Error("OAuth desativado.");
  }

  const production = environment === "PRODUCTION";
  if (production) {
    if (purpose === "enrollment") assertProductionEnrollment(env);
    else if (purpose === "processing") assertProductionProcessing(env);
    else throw new Error("Finalidade OAuth invalida.");
  }

  const prefix = production ? "MP_SPLIT_PRODUCTION_" : "MP_SPLIT_";
  const applicationId = env[prefix + "CLIENT_ID"]?.trim() ?? "";
  const clientSecret = env[prefix + "CLIENT_SECRET"]?.trim() ?? "";
  const redirectUri = env[prefix + "REDIRECT_URI"]?.trim() ?? "";
  const restaurantSlug = env[prefix + "RESTAURANT_SLUG"]?.trim() ?? "";
  const expectedSellerUserId = env[production
    ? "MP_SPLIT_PRODUCTION_SELLER_ID"
    : "MP_SPLIT_TEST_SELLER_ID"]?.trim() ?? "";

  if (
    !/^[0-9]{1,32}$/.test(applicationId) ||
    !/^[^\s]{16,512}$/.test(clientSecret) ||
    !/^[a-z0-9-]{1,100}$/.test(restaurantSlug) ||
    !/^[0-9]{1,32}$/.test(expectedSellerUserId)
  ) {
    throw new Error("Configuracao OAuth incompleta ou invalida.");
  }

  const url = new URL(redirectUri);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("URL de retorno OAuth invalida.");
  }

  if (production) {
    const origin = new URL(env.MP_SPLIT_PRODUCTION_ORIGIN ?? "");
    if (
      origin.protocol !== "https:" ||
      origin.port ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      !["cearacaiburguer.com.br", "www.cearacaiburguer.com.br"].includes(
        origin.hostname,
      ) ||
      url.origin !== origin.origin ||
      url.pathname !== CALLBACK_PATH ||
      (env.MP_SPLIT_TEST_SELLER_ID && expectedSellerUserId === env.MP_SPLIT_TEST_SELLER_ID)
    ) {
      throw new Error("Identidade ou retorno OAuth de producao invalido.");
    }
  }

  return {
    environment,
    applicationId,
    clientSecret,
    redirectUri,
    restaurantSlug,
    expectedSellerUserId,
  };
}

export function isOAuthCredential(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= 8192 && !/\s/.test(value);
}

export function matchesOAuthCredentialEnvironment(
  response: Record<string, unknown>,
  environment: MercadoPagoEnvironment,
): boolean {
  const prefix = environment === "TEST" ? "TEST-" : "APP_USR-";
  const valid = (value: unknown): value is string =>
    isOAuthCredential(value) && value.startsWith(prefix) &&
    value.length > prefix.length;

  return valid(response.access_token) && valid(response.public_key) &&
    (environment === "TEST"
      ? response.live_mode === false || response.live_mode === undefined
      : response.live_mode === true);
}

export function validateOAuthResponse(
  data: unknown,
  config: MercadoPagoOAuthConfig,
  now = Date.now(),
) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Resposta OAuth invalida.");
  }

  const response = data as Record<string, unknown>;
  const sellerUserId = typeof response.user_id === "number" &&
    Number.isSafeInteger(response.user_id)
    ? String(response.user_id)
    : response.user_id;
  const scopes = typeof response.scope === "string"
    ? [...new Set(response.scope.trim().split(/\s+/))]
    : [];
  const expiresIn = response.expires_in;

  if (
    !isOAuthCredential(response.access_token) ||
    !isOAuthCredential(response.refresh_token) ||
    !isOAuthCredential(response.public_key) ||
    typeof response.token_type !== "string" ||
    response.token_type.toLowerCase() !== "bearer" ||
    !matchesOAuthCredentialEnvironment(response, config.environment) ||
    sellerUserId !== config.expectedSellerUserId ||
    !scopes.includes("read") ||
    !scopes.includes("write") ||
    !scopes.includes("offline_access") ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > 366 * 24 * 60 * 60
  ) {
    throw new Error("Credenciais OAuth incompativeis com o ambiente.");
  }

  return {
    sellerUserId: config.expectedSellerUserId,
    accessToken: response.access_token,
    publicKey: response.public_key,
    refreshToken: response.refresh_token,
    expiresAt: new Date(now + expiresIn * 1000),
    scopes,
  };
}


// O teto protege a primeira homologacao real; nao libere o ambiente ao
// publico com esta flag sem concluir a proxima etapa e os testes reais.
export const MAX_PRODUCTION_PILOT_CENTS = 10000;

export function assertSplitChargeAllowed(
  env: EnvironmentVariables,
  amountInCents?: number,
): void {
  if (
    env.ORDERS_ENABLED !== "true" ||
    env.MP_SPLIT_PAYMENTS_ENABLED !== "true" ||
    env.MP_TRANSPARENT_ENABLED !== "true"
  ) {
    throw new Error("Pagamentos Split desativados.");
  }

  if (env.MP_SPLIT_ENVIRONMENT === "TEST") return;

  const config = readMercadoPagoOAuthConfig(env, "processing");
  const rawLimit = env.MP_SPLIT_PRODUCTION_MAX_PAYMENT_IN_CENTS ?? "";
  const limit = Number(rawLimit);

  if (
    config.environment !== "PRODUCTION" ||
    env.MP_SPLIT_PRODUCTION_CHARGES_ENABLED !== "true" ||
    env.MP_SPLIT_WEBHOOK_ENABLED !== "true" ||
    !/^[1-9]\d{0,4}$/.test(rawLimit) ||
    !Number.isSafeInteger(limit) || limit > MAX_PRODUCTION_PILOT_CENTS ||
    (amountInCents !== undefined &&
      (!Number.isSafeInteger(amountInCents) || amountInCents <= 0 || amountInCents > limit))
  ) {
    throw new Error("Cobrancas Split de producao bloqueadas ou acima do teto piloto.");
  }

  // Novas vendas exigem a chave publica do integrador configurada.
  // Consultas, estornos, cancelamentos e o cadastro OAuth nao dependem dela.
  if (!readProductionSplitCheckoutPublicKey(env)) {
    throw new Error("Public Key Split de producao ausente ou invalida.");
  }

  // Barreira intencional da etapa 2: a etapa seguinte precisa homologar
  // estornos e cancelamentos produtivos antes de permitir movimentacao real.
  throw new Error("Cobrancas reais bloqueadas nesta etapa.");
}

export function matchesProviderEnvironment(
  liveMode: unknown,
  environment: MercadoPagoEnvironment,
): boolean {
  return (environment === "TEST" && liveMode === false) ||
    (environment === "PRODUCTION" && liveMode === true);
}

export function matchesSplitCredentialPrefix(
  value: unknown,
  environment: MercadoPagoEnvironment,
): value is string {
  if (environment !== "TEST" && environment !== "PRODUCTION") return false;
  const prefix = environment === "TEST" ? "TEST-" : "APP_USR-";
  return isOAuthCredential(value) && value.startsWith(prefix) &&
    value.length > prefix.length;
}

export function selectSplitPublicKey(
  connection: { environment: string; testPublicKey: string | null; productionPublicKey: string | null },
  environment: MercadoPagoEnvironment,
): string | null {
  if (connection.environment !== environment) return null;
  const key = environment === "TEST"
    ? connection.testPublicKey : connection.productionPublicKey;
  const other = environment === "TEST"
    ? connection.productionPublicKey : connection.testPublicKey;
  if (other !== null || !matchesSplitCredentialPrefix(key, environment)) return null;
  return key;
}


// Aceita o formato APP_USR seguido de UUID esperado para a Public Key.
// Nao basta validar o prefixo: o Access Token tambem pode usar APP_USR.
function readProductionSplitCheckoutPublicKey(
  env: EnvironmentVariables,
): string | null {
  const key = env.MP_SPLIT_PRODUCTION_PUBLIC_KEY;
  if (
    env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION" ||
    !key ||
    !/^APP_USR-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(key) ||
    [
      env.MP_SPLIT_PRODUCTION_CLIENT_SECRET,
      env.MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY,
      env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET,
      env.MP_ACCESS_TOKEN,
      env.MP_TRANSPARENT_ACCESS_TOKEN,
    ].includes(key)
  ) {
    return null;
  }
  return key;
}

// A credencial OAuth continua vinculada ao vendedor no servidor.
// Somente a chave entregue ao SDK do checkout muda em producao.
export function selectSplitCheckoutPublicKey(
  credential: {
    environment: MercadoPagoEnvironment;
    publicKey: string;
    accessToken: string;
  },
  env: EnvironmentVariables,
): string | null {
  if (
    credential.environment !== env.MP_SPLIT_ENVIRONMENT ||
    !matchesSplitCredentialPrefix(credential.publicKey, credential.environment)
  ) {
    return null;
  }

  if (credential.environment === "TEST") return credential.publicKey;

  const key = readProductionSplitCheckoutPublicKey(env);
  return key && key !== credential.accessToken ? key : null;
}


/** Operacoes de saida independentes da flag de novas cobrancas.
 * Uma parada de vendas nao deve impedir devolver valores ja recebidos. */
export function assertSplitFinancialOperationAllowed(
  env: EnvironmentVariables,
  operation: SplitFinancialOperation,
): void {
  if (operation !== "refund" && operation !== "pixCancel") {
    throw new Error("Operacao financeira Split invalida.");
  }
  const flags = FINANCIAL_OPERATIONS[operation];
  if (env[flags[0]] !== "true") {
    throw new Error("Operacao financeira Split desativada.");
  }
  if (env.MP_SPLIT_ENVIRONMENT === "TEST") return;

  const config = readMercadoPagoOAuthConfig(env, "processing");
  if (config.environment !== "PRODUCTION" ||
      env[flags[1]] !== "true" ||
      env.MP_SPLIT_WEBHOOK_ENABLED !== "true") {
    throw new Error("Operacao financeira Split de producao desativada.");
  }
}

export function matchesSplitRuntimeCredential(
  config: Pick<MercadoPagoOAuthConfig, "environment" | "applicationId" | "expectedSellerUserId">,
  credential: { environment: string; applicationId: string; sellerUserId: string; accessToken: unknown },
): boolean {
  return credential.environment === config.environment &&
    credential.applicationId === config.applicationId &&
    credential.sellerUserId === config.expectedSellerUserId &&
    matchesSplitCredentialPrefix(credential.accessToken, config.environment);
}
