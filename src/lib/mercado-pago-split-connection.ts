import "server-only";

import {
  decryptOAuthSecret,
} from "@/lib/mercado-pago-oauth-crypto";
import {
  getSandboxOAuthConfig,
} from "@/lib/mercado-pago-oauth-flow";
import { db } from "@/lib/prisma";

export async function getSplitSellerCredential(
  restaurantId: string,
) {
  const config = getSandboxOAuthConfig();

  const connection = await db.mercadoPagoConnection.findUnique({
    where: {
      restaurantId_environment_applicationId: {
        restaurantId,
        environment: "TEST",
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

  if (
    !connection ||
    connection.status !== "CONNECTED" ||
    connection.applicationId !== config.applicationId ||
    connection.sellerUserId !== config.expectedSellerUserId ||
    connection.restaurant.slug !== config.restaurantSlug ||
    !connection.testPublicKey ||
    !/^TEST-\S+$/.test(connection.testPublicKey) ||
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
      environment: "TEST",
      bindingId: connection.id,
      purpose: "access_token",
    },
  );

  if (
    !/^TEST-\S+$/.test(accessToken)
  ) {
    throw new Error(
      "Credencial incompativel com a homologacao.",
    );
  }

  return {
    connectionId: connection.id,
    restaurantId: connection.restaurantId,
    applicationId: connection.applicationId,
    sellerUserId: connection.sellerUserId,
    environment: "TEST" as const,
    publicKey: connection.testPublicKey,
    accessToken,
  };
}
