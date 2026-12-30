-- CreateEnum
CREATE TYPE "MercadoPagoEnvironment" AS ENUM ('TEST', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "MercadoPagoConnectionStatus" AS ENUM ('CONNECTED', 'REAUTHORIZATION_REQUIRED', 'DISCONNECTED');

-- CreateTable
CREATE TABLE "MercadoPagoConnection" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "environment" "MercadoPagoEnvironment" NOT NULL,
    "applicationId" TEXT NOT NULL,
    "sellerUserId" TEXT NOT NULL,
    "accessTokenEncrypted" TEXT,
    "refreshTokenEncrypted" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenExpiresAt" TIMESTAMP(3),
    "status" "MercadoPagoConnectionStatus" NOT NULL,
    "refreshAttemptId" TEXT,
    "refreshStartedAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MercadoPagoConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MercadoPagoOAuthState" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "environment" "MercadoPagoEnvironment" NOT NULL,
    "applicationId" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "browserBindingHash" TEXT NOT NULL,
    "codeVerifierEncrypted" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MercadoPagoOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MercadoPagoConnection_refreshAttemptId_key" ON "MercadoPagoConnection"("refreshAttemptId");

-- CreateIndex
CREATE INDEX "MercadoPagoConnection_status_tokenExpiresAt_idx" ON "MercadoPagoConnection"("status", "tokenExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "MercadoPagoConnection_restaurantId_environment_key" ON "MercadoPagoConnection"("restaurantId", "environment");

-- CreateIndex
CREATE UNIQUE INDEX "MercadoPagoConnection_environment_applicationId_sellerUserI_key" ON "MercadoPagoConnection"("environment", "applicationId", "sellerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "MercadoPagoOAuthState_stateHash_key" ON "MercadoPagoOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "MercadoPagoOAuthState_restaurantId_environment_idx" ON "MercadoPagoOAuthState"("restaurantId", "environment");

-- CreateIndex
CREATE INDEX "MercadoPagoOAuthState_expiresAt_idx" ON "MercadoPagoOAuthState"("expiresAt");

-- AddForeignKey
ALTER TABLE "MercadoPagoConnection" ADD CONSTRAINT "MercadoPagoConnection_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MercadoPagoOAuthState" ADD CONSTRAINT "MercadoPagoOAuthState_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
