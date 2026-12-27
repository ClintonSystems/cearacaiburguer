-- CreateEnum
CREATE TYPE "PaymentIntegration" AS ENUM ('CHECKOUT_PRO', 'CHECKOUT_TRANSPARENT', 'OFFLINE');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "paymentIntegration" "PaymentIntegration";

