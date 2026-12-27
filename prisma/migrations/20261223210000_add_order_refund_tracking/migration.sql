ALTER TYPE "OrderStatus" ADD VALUE 'REFUND_PENDING';

ALTER TABLE "Payment"
  ADD COLUMN "refundRequestedAt" TIMESTAMP(3),
  ADD COLUMN "refundIdempotencyKey" TEXT;

CREATE UNIQUE INDEX "Payment_refundIdempotencyKey_key"
  ON "Payment"("refundIdempotencyKey");
