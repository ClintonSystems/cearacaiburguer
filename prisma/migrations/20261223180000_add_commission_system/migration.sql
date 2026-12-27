-- CreateEnum
CREATE TYPE "CommissionStatus" AS ENUM ('PENDING', 'RECOGNIZED', 'CANCELED');

-- CreateEnum
CREATE TYPE "CommissionSettlementMethod" AS ENUM ('AUTOMATIC_SPLIT', 'ONLINE_COMPENSATION', 'MANUAL_PIX', 'BANK_TRANSFER', 'OTHER');

-- CreateEnum
CREATE TYPE "CommissionSettlementStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELED');

-- CreateEnum
CREATE TYPE "CommissionAdjustmentType" AS ENUM ('REFUND', 'PARTIAL_REFUND', 'CHARGEBACK', 'SETTLEMENT_REVERSAL', 'MANUAL_CORRECTION');

-- AlterTable
ALTER TABLE "Restaurant" ADD COLUMN     "commissionEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "commissionRateBps" INTEGER NOT NULL DEFAULT 1000;

-- CreateTable
CREATE TABLE "Commission" (
    "id" TEXT NOT NULL,
    "orderId" INTEGER NOT NULL,
    "subtotalInCents" INTEGER NOT NULL,
    "deliveryFeeInCents" INTEGER NOT NULL,
    "orderTotalInCents" INTEGER NOT NULL,
    "rateBps" INTEGER NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "paymentMethod" "OrderPaymentMethod" NOT NULL,
    "status" "CommissionStatus" NOT NULL DEFAULT 'PENDING',
    "recognizedAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionSettlement" (
    "id" TEXT NOT NULL,
    "commissionId" TEXT NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "method" "CommissionSettlementMethod" NOT NULL,
    "status" "CommissionSettlementStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "externalReference" TEXT,
    "notes" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionAdjustment" (
    "id" TEXT NOT NULL,
    "commissionId" TEXT NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "type" "CommissionAdjustmentType" NOT NULL,
    "reason" TEXT NOT NULL,
    "externalReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommissionAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Commission_orderId_key" ON "Commission"("orderId");

-- CreateIndex
CREATE INDEX "Commission_status_createdAt_idx" ON "Commission"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Commission_paymentMethod_status_idx" ON "Commission"("paymentMethod", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionSettlement_idempotencyKey_key" ON "CommissionSettlement"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionSettlement_commissionId_status_idx" ON "CommissionSettlement"("commissionId", "status");

-- CreateIndex
CREATE INDEX "CommissionSettlement_externalReference_idx" ON "CommissionSettlement"("externalReference");

-- CreateIndex
CREATE INDEX "CommissionSettlement_status_createdAt_idx" ON "CommissionSettlement"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommissionAdjustment_idempotencyKey_key" ON "CommissionAdjustment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CommissionAdjustment_commissionId_createdAt_idx" ON "CommissionAdjustment"("commissionId", "createdAt");

-- CreateIndex
CREATE INDEX "CommissionAdjustment_externalReference_idx" ON "CommissionAdjustment"("externalReference");

-- AddForeignKey
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionSettlement" ADD CONSTRAINT "CommissionSettlement_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "Commission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionAdjustment" ADD CONSTRAINT "CommissionAdjustment_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "Commission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Restrições financeiras do sistema de comissões

ALTER TABLE "Restaurant"
ADD CONSTRAINT "Restaurant_commissionRateBps_check"
CHECK ("commissionRateBps" BETWEEN 0 AND 10000);

ALTER TABLE "Commission"
ADD CONSTRAINT "Commission_financial_values_check"
CHECK (
    "subtotalInCents" >= 0
    AND "deliveryFeeInCents" >= 0
    AND "orderTotalInCents" > 0
    AND "orderTotalInCents"::BIGINT =
        "subtotalInCents"::BIGINT + "deliveryFeeInCents"::BIGINT
    AND "rateBps" BETWEEN 0 AND 10000
    AND "amountInCents" >= 0
    AND "amountInCents" <= "subtotalInCents"
    AND "amountInCents" = ROUND(
        "subtotalInCents"::NUMERIC * "rateBps" / 10000
    )
    AND "currency" = 'BRL'
);

ALTER TABLE "CommissionSettlement"
ADD CONSTRAINT "CommissionSettlement_amount_check"
CHECK ("amountInCents" > 0);

ALTER TABLE "CommissionAdjustment"
ADD CONSTRAINT "CommissionAdjustment_amount_check"
CHECK ("amountInCents" <> 0);

