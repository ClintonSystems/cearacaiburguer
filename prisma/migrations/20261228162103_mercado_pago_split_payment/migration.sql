-- AlterEnum
ALTER TYPE "PaymentIntegration" ADD VALUE 'CHECKOUT_TRANSPARENT_SPLIT';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "splitApplicationId" TEXT,
ADD COLUMN     "splitConnectionId" TEXT,
ADD COLUMN     "splitEnvironment" "MercadoPagoEnvironment",
ADD COLUMN     "splitFeeInCents" INTEGER,
ADD COLUMN     "splitSellerUserId" TEXT;

-- CreateIndex
CREATE INDEX "Payment_splitConnectionId_idx" ON "Payment"("splitConnectionId");

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_splitConnectionId_fkey" FOREIGN KEY ("splitConnectionId") REFERENCES "MercadoPagoConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "Payment"
ADD CONSTRAINT "Payment_split_snapshot_check"
CHECK (
    (
        "splitConnectionId" IS NULL
        AND "splitApplicationId" IS NULL
        AND "splitSellerUserId" IS NULL
        AND "splitEnvironment" IS NULL
        AND "splitFeeInCents" IS NULL
    )
    OR
    (
        "splitConnectionId" IS NOT NULL
        AND "splitApplicationId" IS NOT NULL
        AND "splitSellerUserId" IS NOT NULL
        AND "splitEnvironment" IS NOT NULL
        AND "splitFeeInCents" IS NOT NULL
        AND "splitFeeInCents" >= 0
        AND "splitFeeInCents" < "amountInCents"
    )
);
