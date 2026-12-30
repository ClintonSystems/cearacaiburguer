import "server-only";

export interface MercadoPagoOAuthConfig {
  environment: "TEST";
  applicationId: string;
  clientSecret: string;
  redirectUri: string;
  restaurantSlug: string;
  expectedSellerUserId: string;
}

export function getMercadoPagoOAuthConfig(): MercadoPagoOAuthConfig {
  if (
    process.env.MP_SPLIT_OAUTH_ENABLED !== "true" ||
    process.env.MP_SPLIT_ENVIRONMENT !== "TEST"
  ) {
    throw new Error("OAuth de homologação desativado.");
  }

  const applicationId =
    process.env.MP_SPLIT_CLIENT_ID?.trim() ?? "";

  const clientSecret =
    process.env.MP_SPLIT_CLIENT_SECRET?.trim() ?? "";

  const redirectUri =
    process.env.MP_SPLIT_REDIRECT_URI?.trim() ?? "";

  const restaurantSlug =
    process.env.MP_SPLIT_RESTAURANT_SLUG?.trim() ?? "";

  const expectedSellerUserId =
    process.env.MP_SPLIT_TEST_SELLER_ID?.trim() ?? "";

  if (
    !/^[0-9]{1,32}$/.test(applicationId) ||
    !/^[^\s]{16,512}$/.test(clientSecret) ||
    !/^[a-z0-9-]{1,100}$/.test(restaurantSlug) ||
    !/^[0-9]{1,32}$/.test(expectedSellerUserId)
  ) {
    throw new Error("Configuração OAuth incompleta ou inválida.");
  }

  const url = new URL(redirectUri);

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("URL de retorno OAuth inválida.");
  }

  return {
    environment: "TEST",
    applicationId,
    clientSecret,
    redirectUri,
    restaurantSlug,
    expectedSellerUserId,
  };
}

export function buildMercadoPagoAuthorizationUrl(
  config: MercadoPagoOAuthConfig,
  state: string,
  challenge: string,
): string {
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge)
  ) {
    throw new Error("Parâmetros OAuth inválidos.");
  }

  const url = new URL(
    "https://auth.mercadopago.com.br/authorization",
  );

  url.search = new URLSearchParams({
    client_id: config.applicationId,
    response_type: "code",
    platform_id: "mp",
    redirect_uri: config.redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();

  return url.toString();
}

function isCredential(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 8192 &&
    !/\s/.test(value)
  );
}

export function parseMercadoPagoOAuthResponse(
  data: unknown,
  config: MercadoPagoOAuthConfig,
) {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data)
  ) {
    throw new Error("Resposta OAuth inválida.");
  }

  const response = data as Record<string, unknown>;

  const sellerUserId =
    typeof response.user_id === "number" &&
    Number.isSafeInteger(response.user_id)
      ? String(response.user_id)
      : response.user_id;

  const scopes =
    typeof response.scope === "string"
      ? [...new Set(response.scope.trim().split(/\s+/))]
      : [];

  const expiresIn = response.expires_in;

  // Algumas respostas sandbox omitem live_mode.
  // Exigimos credenciais TEST e bloqueamos indicação de produção.
  const sandboxCredentials =
    config.environment === "TEST" &&
    isCredential(response.access_token) &&
    response.access_token.startsWith("TEST-") &&
    response.access_token.length > 5 &&
    isCredential(response.public_key) &&
    response.public_key.startsWith("TEST-") &&
    response.public_key.length > 5 &&
    (
      response.live_mode === false ||
      response.live_mode === undefined
    );

  if (
    !isCredential(response.access_token) ||
    !isCredential(response.refresh_token) ||
    !isCredential(response.public_key) ||
    typeof response.token_type !== "string" ||
    response.token_type.toLowerCase() !== "bearer" ||
    !sandboxCredentials ||
    sellerUserId !== config.expectedSellerUserId ||
    !scopes.includes("read") ||
    !scopes.includes("write") ||
    !scopes.includes("offline_access") ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0 ||
    expiresIn > 366 * 24 * 60 * 60
  ) {
    if (
      process.env.NODE_ENV === "development" &&
      process.env.MP_SPLIT_ENVIRONMENT === "TEST" &&
      process.env.MP_ACCESS_TOKEN === "disabled-for-sandbox"
    ) {
      console.warn("[OAuth TEST] Resposta incompatível:", {
        accessTokenValid: isCredential(response.access_token),
        refreshTokenValid: isCredential(response.refresh_token),
        bearer:
          typeof response.token_type === "string" &&
          response.token_type.toLowerCase() === "bearer",
        testMode: sandboxCredentials,
        liveModeValue:
          typeof response.live_mode === "boolean"
            ? response.live_mode
            : response.live_mode === undefined
              ? "AUSENTE"
              : "FORMATO_DIFERENTE",
        accessTokenPrefix:
          typeof response.access_token !== "string"
            ? "AUSENTE"
            : response.access_token.startsWith("TEST-")
              ? "TEST"
              : response.access_token.startsWith("APP_USR-")
                ? "APP_USR"
                : "OUTRO",
        publicKeyPrefix:
          typeof response.public_key !== "string"
            ? "AUSENTE"
            : response.public_key.startsWith("TEST-")
              ? "TEST"
              : response.public_key.startsWith("APP_USR-")
                ? "APP_USR"
                : "OUTRO",
        sellerMatches: sellerUserId === config.expectedSellerUserId,
        read: scopes.includes("read"),
        write: scopes.includes("write"),
        offlineAccess: scopes.includes("offline_access"),
        expirationValid:
          typeof expiresIn === "number" &&
          Number.isSafeInteger(expiresIn) &&
          expiresIn > 0 &&
          expiresIn <= 366 * 24 * 60 * 60,
      });
    }

    throw new Error(
      "Credenciais OAuth incompatíveis com a homologação.",
    );
  }

  return {
    sellerUserId: config.expectedSellerUserId,
    accessToken: response.access_token,
    publicKey: response.public_key,
    refreshToken: response.refresh_token,
    expiresAt: new Date(Date.now() + expiresIn * 1000),
    scopes,
  };
}

export async function exchangeMercadoPagoAuthorizationCode(
  config: MercadoPagoOAuthConfig,
  code: string,
  codeVerifier: string,
) {
  if (
    config.environment !== "TEST" ||
    !isCredential(code) ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
  ) {
    throw new Error("Código de autorização inválido.");
  }

  const response = await fetch(
    "https://api.mercadopago.com/oauth/token",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: config.applicationId,
        client_secret: config.clientSecret,
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: config.redirectUri,
        test_token: "true",
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );

  if (!response.ok) {
    if (
      process.env.NODE_ENV === "development" &&
      process.env.MP_SPLIT_ENVIRONMENT === "TEST" &&
      process.env.MP_ACCESS_TOKEN === "disabled-for-sandbox"
    ) {
      console.warn("[OAuth TEST] Troca recusada:", {
        httpStatus: response.status,
      });
    }

    throw new Error(
      `Autorização recusada pelo Mercado Pago: HTTP ${response.status}.`,
    );
  }

  const data: unknown = await response.json();

  const tokens = parseMercadoPagoOAuthResponse(data, config);

  if (
    process.env.NODE_ENV === "development" &&
    process.env.MP_SPLIT_ENVIRONMENT === "TEST" &&
    process.env.MP_ACCESS_TOKEN === "disabled-for-sandbox"
  ) {
    console.info("[OAuth TEST] Resposta do provedor validada.");
  }

  return tokens;
}
