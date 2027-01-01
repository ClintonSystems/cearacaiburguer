import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import {
  buildMercadoPagoAuthorizationUrl,
  exchangeMercadoPagoAuthorizationCode,
  getMercadoPagoOAuthConfig,
} from "@/lib/mercado-pago-oauth";
import {
  createOAuthPkce,
  decryptOAuthSecret,
  encryptOAuthSecret,
  generateOAuthNonce,
  hashOAuthNonce,
  matchesOAuthNonce,
} from "@/lib/mercado-pago-oauth-crypto";
import { isOAuthCredential } from "@/lib/mercado-pago-oauth-environment";
import {
  assertOAuthInvitationMode,
  assertReconnectBinding,
  decodeOAuthInvitationPayload,
  encodeOAuthInvitationPayload,
  getReconnectBinding,
  type OAuthInvitationMode,
  reconnectCompletionWhere,
  reconnectReservationWhere,
} from "@/lib/mercado-pago-oauth-reconnect";
import { db } from "@/lib/prisma";

const INVITATION_TTL_MS = 10 * 60 * 1000;

export const OAUTH_BROWSER_COOKIE = "__Host-mp-split-oauth";

export function getSandboxOAuthConfig() {
  const config = getMercadoPagoOAuthConfig();

  if (
    config.environment !== "TEST" ||
    process.env.NODE_ENV !== "development" ||
    process.env.MP_ACCESS_TOKEN !== "disabled-for-sandbox"
  ) {
    throw new Error("OAuth permitido somente na homologação.");
  }

  const database = new URL(process.env.DATABASE_URL ?? "");
  const direct = new URL(process.env.DIRECT_URL ?? "");

  if (
    database.hostname !==
      "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech" ||
    direct.hostname !==
      "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech" ||
    database.pathname !== "/neondb" ||
    direct.pathname !== "/neondb" ||
    database.protocol !== "postgresql:" ||
    direct.protocol !== "postgresql:" ||
    (database.searchParams.get("schema") || "public") !== "public" ||
    (direct.searchParams.get("schema") || "public") !== "public"
  ) {
    throw new Error("Banco OAuth não autorizado.");
  }

  if (
    new URL(config.redirectUri).pathname !==
    "/api/mercado-pago/oauth/callback"
  ) {
    throw new Error("Rota de retorno OAuth inválida.");
  }

  return config;
}

// Este seletor e exclusivo do cadastro OAuth. Os fluxos de cobranca
// continuam usando getSandboxOAuthConfig e nao aceitam producao.
export function getOAuthEnrollmentConfig() {
  return process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION"
    ? getMercadoPagoOAuthConfig()
    : getSandboxOAuthConfig();
}

export async function createMercadoPagoOAuthInvitation(
  mode: OAuthInvitationMode = "CONNECT",
) {
  const config = getOAuthEnrollmentConfig();
  assertOAuthInvitationMode(mode, config, process.env);

  const invitation = generateOAuthNonce();
  const stateHash = hashOAuthNonce(invitation);
  const pkce = createOAuthPkce();

  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + INVITATION_TTL_MS,
  );

  await db.$transaction(
    async (tx) => {
      const restaurant = await tx.restaurant.findUnique({
        where: { slug: config.restaurantSlug },
        select: { id: true },
      });

      if (!restaurant) {
        throw new Error("Restaurante não encontrado.");
      }

      const existing = await tx.mercadoPagoConnection.findUnique({
        where: {
          restaurantId_environment_applicationId: {
            restaurantId: restaurant.id,
            environment: config.environment,
            applicationId: config.applicationId,
          },
        },
      });

      if (mode === "CONNECT" && existing) {
        throw new Error("Já existe uma conexão para este restaurante.");
      }

      const encryptedPayload = encodeOAuthInvitationPayload(
        mode === "RECONNECT"
          ? {
              mode,
              verifier: pkce.verifier,
              ...getReconnectBinding(existing, config, restaurant.id, now.getTime()),
            }
          : { mode: "CONNECT", verifier: pkce.verifier },
      );

      const pending = await tx.mercadoPagoOAuthState.findFirst({
        where: {
          restaurantId: restaurant.id,
          environment: config.environment,
          applicationId: config.applicationId,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });

      if (pending) {
        throw new Error("Já existe um convite temporário.");
      }

      await tx.mercadoPagoOAuthState.create({
        data: {
          restaurantId: restaurant.id,
          environment: config.environment,
          applicationId: config.applicationId,
          stateHash,
          browserBindingHash: "",
          codeVerifierEncrypted: encryptOAuthSecret(
            encryptedPayload,
            {
              restaurantId: restaurant.id,
              applicationId: config.applicationId,
              environment: config.environment,
              purpose: "code_verifier",
              bindingId: stateHash,
            },
          ),
          redirectUri: config.redirectUri,
          expiresAt,
        },
      });
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    },
  );

  const url = new URL(
    "/api/mercado-pago/oauth/authorize",
    config.redirectUri,
  );

  // O fragmento não é enviado automaticamente ao servidor.
  url.hash = invitation;

  return {
    url: url.toString(),
    expiresAt,
  };
}

async function findOAuthAttempt(state: string) {
  const config = getOAuthEnrollmentConfig();
  const stateHash = hashOAuthNonce(state);

  const attempt = await db.mercadoPagoOAuthState.findUnique({
    where: { stateHash },
    include: {
      restaurant: {
        select: { slug: true },
      },
    },
  });

  if (
    !attempt ||
    attempt.environment !== config.environment ||
    attempt.applicationId !== config.applicationId ||
    attempt.restaurant.slug !== config.restaurantSlug ||
    attempt.redirectUri !== config.redirectUri ||
    attempt.consumedAt ||
    attempt.expiresAt.getTime() <= Date.now()
  ) {
    throw new Error("Convite OAuth inválido ou expirado.");
  }

  const payload = decodeOAuthInvitationPayload(decryptOAuthSecret(
    attempt.codeVerifierEncrypted,
    {
      restaurantId: attempt.restaurantId,
      applicationId: config.applicationId,
      environment: config.environment,
      purpose: "code_verifier",
      bindingId: attempt.stateHash,
    },
  ));
  assertOAuthInvitationMode(payload.mode, config, process.env);

  const recovery = payload.mode === "RECONNECT"
    ? await db.mercadoPagoConnection.findUnique({ where: { id: payload.connectionId } })
    : null;
  if (payload.mode === "RECONNECT") {
    assertReconnectBinding(payload, recovery, config, attempt.restaurantId, Date.now());
  }

  return { attempt, config, payload, recovery };
}

export async function acceptMercadoPagoOAuthInvitation(
  state: string,
) {
  const { attempt, config, payload } = await findOAuthAttempt(state);

  if (attempt.browserBindingHash !== "") {
    throw new Error("Convite já utilizado.");
  }

  const challenge = createHash("sha256")
    .update(payload.verifier, "ascii")
    .digest("base64url");

  const browserNonce = generateOAuthNonce();

  const claimed = await db.mercadoPagoOAuthState.updateMany({
    where: {
      id: attempt.id,
      browserBindingHash: "",
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    data: {
      browserBindingHash: hashOAuthNonce(browserNonce),
    },
  });

  if (claimed.count !== 1) {
    throw new Error("Convite não está mais disponível.");
  }

  return {
    authorizationUrl: buildMercadoPagoAuthorizationUrl(
      config,
      state,
      challenge,
    ),
    browserNonce,
    maxAge: Math.max(
      1,
      Math.ceil(
        (attempt.expiresAt.getTime() - Date.now()) / 1000,
      ),
    ),
  };
}

export async function completeMercadoPagoOAuth(
  state: string,
  browserNonce: string,
  code: string | null,
) {
  const { attempt, config, payload, recovery } = await findOAuthAttempt(state);

  if (
    !matchesOAuthNonce(
      browserNonce,
      attempt.browserBindingHash,
    )
  ) {
    throw new Error("Navegador OAuth divergente.");
  }

  if (code !== null && !isOAuthCredential(code)) {
    throw new Error("Codigo de autorizacao invalido.");
  }
  const reservedAt = new Date();

  // Consome o convite e, se for recuperacao, reserva a mesma conexao
  // na mesma transacao. Nao envia codigo ao provedor sem os dois CAS.
  await db.$transaction(async (tx) => {
    const claimed = await tx.mercadoPagoOAuthState.updateMany({
      where: {
        id: attempt.id,
        consumedAt: null,
        browserBindingHash: attempt.browserBindingHash,
        expiresAt: { gt: reservedAt },
      },
      data: { consumedAt: reservedAt },
    });
    if (claimed.count !== 1) throw new Error("Autorização já utilizada.");

    if (code && payload.mode === "RECONNECT") {
      if (!recovery) throw new Error("Conexao a recuperar ausente.");
      assertReconnectBinding(
        payload, recovery, config, attempt.restaurantId, reservedAt.getTime(),
      );
      const claimedConnection = await tx.mercadoPagoConnection.updateMany({
        where: reconnectReservationWhere(recovery, config.restaurantSlug),
        data: {
          status: "REAUTHORIZATION_REQUIRED",
          refreshAttemptId: attempt.id,
          refreshStartedAt: reservedAt,
        },
      });
      if (claimedConnection.count !== 1) {
        throw new Error("Conexao alterada antes da recuperacao.");
      }
    }
  });

  if (!code) return { connected: false };

  // Não repetir automaticamente esta chamada.
  const tokens = await exchangeMercadoPagoAuthorizationCode(
    config,
    code,
    payload.verifier,
  );

  if (payload.mode === "RECONNECT") {
    if (!recovery || config.environment !== "PRODUCTION") {
      throw new Error("Conexao produtiva divergente.");
    }
    const binding = {
      restaurantId: recovery.restaurantId,
      applicationId: config.applicationId,
      environment: config.environment,
      bindingId: recovery.id,
    };
    // Atualiza exclusivamente as credenciais da conexao congelada.
    // A identidade e os relacionamentos de Payment nunca sao alterados.
    const changed = await db.mercadoPagoConnection.updateMany({
      where: reconnectCompletionWhere(
        recovery, config.restaurantSlug, attempt.id, reservedAt,
      ),
      data: {
        accessTokenEncrypted: encryptOAuthSecret(tokens.accessToken, {
          ...binding, purpose: "access_token",
        }),
        refreshTokenEncrypted: encryptOAuthSecret(tokens.refreshToken, {
          ...binding, purpose: "refresh_token",
        }),
        productionPublicKey: tokens.publicKey,
        testPublicKey: null,
        scopes: tokens.scopes,
        tokenExpiresAt: tokens.expiresAt,
        status: "CONNECTED",
        refreshAttemptId: null,
        refreshStartedAt: null,
      },
    });
    if (changed.count !== 1) {
      throw new Error("Reserva de recuperacao divergente.");
    }
    return { connected: true, environment: config.environment, reconnected: true };
  }

  const connectionId = randomUUID();

  const context = {
    restaurantId: attempt.restaurantId,
    applicationId: config.applicationId,
    environment: config.environment,
    bindingId: connectionId,
  };

  await db.mercadoPagoConnection.create({
    data: {
      id: connectionId,
      restaurantId: attempt.restaurantId,
      applicationId: config.applicationId,
      environment: config.environment,
      sellerUserId: tokens.sellerUserId,
      testPublicKey: config.environment === "TEST" ? tokens.publicKey : null,
      productionPublicKey:
        config.environment === "PRODUCTION" ? tokens.publicKey : null,
      accessTokenEncrypted: encryptOAuthSecret(
        tokens.accessToken,
        { ...context, purpose: "access_token" },
      ),
      refreshTokenEncrypted: encryptOAuthSecret(
        tokens.refreshToken,
        { ...context, purpose: "refresh_token" },
      ),
      scopes: tokens.scopes,
      tokenExpiresAt: tokens.expiresAt,
      status: "CONNECTED",
    },
  });

  return { connected: true, environment: config.environment, reconnected: false };
}
