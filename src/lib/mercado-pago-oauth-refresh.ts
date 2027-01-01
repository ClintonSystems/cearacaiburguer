import "server-only";

import { decryptOAuthSecret, encryptOAuthSecret } from "@/lib/mercado-pago-oauth-crypto";
import {
  readProductionOAuthRefreshConfig,
  type RefreshAttempt,
  type RefreshConnection,
  requestProductionOAuthRefresh,
  runProductionOAuthRefresh,
} from "@/lib/mercado-pago-oauth-refresh-core";
import { db } from "@/lib/prisma";

function context(connection: RefreshConnection) {
  return {
    restaurantId: connection.restaurantId,
    applicationId: connection.applicationId,
    environment: connection.environment,
    bindingId: connection.id,
  };
}

function identity(connection: RefreshConnection) {
  return {
    id: connection.id,
    restaurantId: connection.restaurantId,
    restaurant: { slug: connection.restaurantSlug },
    environment: connection.environment,
    applicationId: connection.applicationId,
    sellerUserId: connection.sellerUserId,
    status: "CONNECTED" as const,
    tokenExpiresAt: connection.tokenExpiresAt,
    accessTokenEncrypted: connection.accessTokenEncrypted,
    refreshTokenEncrypted: connection.refreshTokenEncrypted,
  };
}

function ownedAttempt(connection: RefreshConnection, attempt: RefreshAttempt) {
  return {
    ...identity(connection),
    refreshAttemptId: attempt.id,
    refreshStartedAt: attempt.startedAt,
  };
}

export async function refreshProductionOAuthConnection() {
  // Revalida flags, identidade, origem, chave criptografica e banco antes
  // de ler qualquer conexao ou utilizar credenciais.
  const config = readProductionOAuthRefreshConfig(process.env);

  return runProductionOAuthRefresh(config, {
    async load(current) {
      const connection = await db.mercadoPagoConnection.findUnique({
        where: {
          environment_applicationId_sellerUserId: {
            environment: current.environment,
            applicationId: current.applicationId,
            sellerUserId: current.expectedSellerUserId,
          },
        },
        include: { restaurant: { select: { slug: true } } },
      });
      return connection ? {
        ...connection,
        restaurantSlug: connection.restaurant.slug,
      } : null;
    },
    decrypt(connection) {
      if (!connection.accessTokenEncrypted || !connection.refreshTokenEncrypted) {
        throw new Error("Credenciais anteriores ausentes.");
      }
      const binding = context(connection);
      return {
        accessToken: decryptOAuthSecret(connection.accessTokenEncrypted, {
          ...binding, purpose: "access_token",
        }),
        refreshToken: decryptOAuthSecret(connection.refreshTokenEncrypted, {
          ...binding, purpose: "refresh_token",
        }),
      };
    },
    async claim(connection, attempt) {
      const changed = await db.mercadoPagoConnection.updateMany({
        where: {
          ...identity(connection),
          updatedAt: connection.updatedAt,
          refreshAttemptId: null,
          refreshStartedAt: null,
        },
        data: { refreshAttemptId: attempt.id, refreshStartedAt: attempt.startedAt },
      });
      return changed.count === 1;
    },
    request: requestProductionOAuthRefresh,
    async persist(connection, attempt, tokens) {
      const binding = context(connection);
      const changed = await db.mercadoPagoConnection.updateMany({
        where: ownedAttempt(connection, attempt),
        data: {
          accessTokenEncrypted: encryptOAuthSecret(tokens.accessToken, {
            ...binding, purpose: "access_token",
          }),
          refreshTokenEncrypted: encryptOAuthSecret(tokens.refreshToken, {
            ...binding, purpose: "refresh_token",
          }),
          productionPublicKey: tokens.publicKey,
          scopes: tokens.scopes,
          tokenExpiresAt: tokens.expiresAt,
          refreshAttemptId: null,
          refreshStartedAt: null,
        },
      });
      return changed.count === 1;
    },
    async markReview(connection, attempt) {
      await db.mercadoPagoConnection.updateMany({
        where: ownedAttempt(connection, attempt),
        // Mantem a reserva e as credenciais armazenadas para analise.
        data: { status: "REAUTHORIZATION_REQUIRED" },
      });
    },
  });
}
