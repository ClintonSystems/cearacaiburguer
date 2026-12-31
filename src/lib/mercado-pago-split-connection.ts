import "server-only";

import {
  decryptOAuthSecret,
} from "@/lib/mercado-pago-oauth-crypto";
import {
  matchesSplitCredentialPrefix,
  selectSplitPublicKey,
  type MercadoPagoEnvironment,
} from "@/lib/mercado-pago-oauth-environment";
import { getSplitRuntimeConfig } from "@/lib/mercado-pago-split-runtime";
import { db } from "@/lib/prisma";

export async function getSplitSellerCredential(
  restaurantId: string,
  expectedEnvironment?: MercadoPagoEnvironment | null,
) {
  const config = getSplitRuntimeConfig();

  if (expectedEnvironment !== undefined && expectedEnvironment !== config.environment) {
    throw new Error("Ambiente Split divergente.");
  }

  const connection = await db.mercadoPagoConnection.findUnique({
    where: {
      restaurantId_environment_applicationId: {
        restaurantId,
        environment: config.environment,
        applicationId: config.applicationId,
      },
    },
    include: {
      restaurant: {
        select: {
          slug: true,
        },
      },
    },
  });

  const publicKey = connection ? selectSplitPublicKey(connection, config.environment) : null;

  if (
    !connection ||
    connection.status !== "CONNECTED" ||
    connection.applicationId !== config.applicationId ||
    connection.sellerUserId !== config.expectedSellerUserId ||
    connection.restaurant.slug !== config.restaurantSlug ||
    !publicKey ||
    !connection.accessTokenEncrypted ||
    !connection.refreshTokenEncrypted ||
    !connection.tokenExpiresAt ||
    connection.refreshStartedAt ||
    connection.refreshAttemptId ||
    !connection.scopes.includes("read") ||
    !connection.scopes.includes("write") ||
    !connection.scopes.includes("offline_access")
  ) {
    throw new Error(
      "Conexao Split indisponivel ou invalida.",
    );
  }

  if (
    connection.tokenExpiresAt.getTime() <=
    Date.now() + 5 * 60 * 1000
  ) {
    throw new Error(
      "A credencial Split precisa ser renovada.",
    );
  }

  const accessToken = decryptOAuthSecret(
    connection.accessTokenEncrypted,
    {
      restaurantId: connection.restaurantId,
      applicationId: connection.applicationId,
      environment: config.environment,
      bindingId: connection.id,
      purpose: "access_token",
    },
  );

  if (
    !matchesSplitCredentialPrefix(accessToken, config.environment)
  ) {
    throw new Error(
      "Credencial incompativel com o ambiente Split.",
    );
  }

  return {
    connectionId: connection.id,
    restaurantId: connection.restaurantId,
    applicationId: connection.applicationId,
    sellerUserId: connection.sellerUserId,
    environment: config.environment,
    publicKey,
    accessToken,
  };
}
