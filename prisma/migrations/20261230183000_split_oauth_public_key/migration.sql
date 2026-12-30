BEGIN;

ALTER TABLE "MercadoPagoConnection"
ADD COLUMN "testPublicKey" TEXT;

CREATE UNIQUE INDEX "MercadoPagoConnection_restaurant_env_app_key"
ON "MercadoPagoConnection"("restaurantId", "environment", "applicationId");

DROP INDEX "MercadoPagoConnection_restaurantId_environment_key";

COMMIT;
