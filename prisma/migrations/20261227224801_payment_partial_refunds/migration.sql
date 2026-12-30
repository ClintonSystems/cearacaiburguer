BEGIN;

CREATE TYPE "PaymentRefundClassificationStatus" AS ENUM (
    'PENDING_REVIEW',
    'CLASSIFIED',
    'RESOLVED_BY_FULL_REFUND'
);

ALTER TABLE "Payment"
    ADD COLUMN "refundReviewRequired" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "refundReviewReason" TEXT;

CREATE TABLE "PaymentRefund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "providerRefundId" TEXT NOT NULL,
    "providerPaymentId" TEXT NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "productAmountInCents" INTEGER,
    "deliveryAmountInCents" INTEGER,
    "otherAmountInCents" INTEGER,
    "classificationStatus" "PaymentRefundClassificationStatus"
        NOT NULL DEFAULT 'PENDING_REVIEW',
    "classificationReason" TEXT,
    "classifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentRefund_pkey"
        PRIMARY KEY ("id"),

    CONSTRAINT "PaymentRefund_positive_amount_check"
        CHECK ("amountInCents" > 0),

    CONSTRAINT "PaymentRefund_classification_check"
        CHECK (
            (
                "classificationStatus" = 'PENDING_REVIEW'
                AND "productAmountInCents" IS NULL
                AND "deliveryAmountInCents" IS NULL
                AND "otherAmountInCents" IS NULL
                AND "classifiedAt" IS NULL
            )
            OR
            (
                "classificationStatus" = 'CLASSIFIED'
                AND "productAmountInCents" IS NOT NULL
                AND "deliveryAmountInCents" IS NOT NULL
                AND "otherAmountInCents" IS NOT NULL
                AND "productAmountInCents" >= 0
                AND "deliveryAmountInCents" >= 0
                AND "otherAmountInCents" >= 0
                AND (
                    "productAmountInCents"::BIGINT +
                    "deliveryAmountInCents"::BIGINT +
                    "otherAmountInCents"::BIGINT
                ) = "amountInCents"
                AND "classifiedAt" IS NOT NULL
            )
            OR
            (
                "classificationStatus" = 'RESOLVED_BY_FULL_REFUND'
                AND "productAmountInCents" IS NULL
                AND "deliveryAmountInCents" IS NULL
                AND "otherAmountInCents" IS NULL
                AND "classifiedAt" IS NOT NULL
            )
        )
);

CREATE UNIQUE INDEX "PaymentRefund_providerRefundId_key"
    ON "PaymentRefund"("providerRefundId");

CREATE INDEX "PaymentRefund_paymentId_classificationStatus_idx"
    ON "PaymentRefund"("paymentId", "classificationStatus");

ALTER TABLE "PaymentRefund"
    ADD CONSTRAINT "PaymentRefund_paymentId_fkey"
    FOREIGN KEY ("paymentId")
    REFERENCES "Payment"("id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

COMMIT;
