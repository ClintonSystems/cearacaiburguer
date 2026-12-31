import "server-only";

import {
  isOAuthCredential as isCredential,
  matchesOAuthCredentialEnvironment,
  readMercadoPagoOAuthConfig,
  validateOAuthResponse,
  type MercadoPagoOAuthConfig,
} from "./mercado-pago-oauth-environment";

export type { MercadoPagoOAuthConfig } from "./mercado-pago-oauth-environment";

export function getMercadoPagoOAuthConfig(): MercadoPagoOAuthConfig {
  return readMercadoPagoOAuthConfig(process.env);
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

export function parseMercadoPagoOAuthResponse(
  data: unknown,
  config: MercadoPagoOAuthConfig,
) {
  try {
    return validateOAuthResponse(data, config);
  } catch (error) {
    const response = data && typeof data === "object" && !Array.isArray(data)
      ? data as Record<string, unknown>
      : {};
    const sellerUserId = typeof response.user_id === "number" &&
      Number.isSafeInteger(response.user_id)
      ? String(response.user_id)
      : response.user_id;
    const scopes = typeof response.scope === "string"
      ? response.scope.trim().split(/\s+/)
      : [];
    const expiresIn = response.expires_in;
    const sandboxCredentials = config.environment === "TEST" &&
      matchesOAuthCredentialEnvironment(response, "TEST");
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

    throw error;
  }
}

export async function exchangeMercadoPagoAuthorizationCode(
  config: MercadoPagoOAuthConfig,
  code: string,
  codeVerifier: string,
) {
  if (
    !isCredential(code) ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)
  ) {
    throw new Error("Código de autorização inválido.");
  }

  // A troca de codigo produtiva tambem verifica a configuracao corrente.
  if (config.environment === "PRODUCTION") {
    const current = getMercadoPagoOAuthConfig();
    if (
      current.environment !== "PRODUCTION" ||
      current.applicationId !== config.applicationId ||
      current.clientSecret !== config.clientSecret ||
      current.redirectUri !== config.redirectUri ||
      current.restaurantSlug !== config.restaurantSlug ||
      current.expectedSellerUserId !== config.expectedSellerUserId
    ) {
      throw new Error("Configuracao OAuth de producao divergente.");
    }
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
        test_token: config.environment === "TEST" ? "true" : "false",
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
