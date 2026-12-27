BEGIN;

ALTER TABLE "OrderProduct"
ADD COLUMN "basePriceInCents" INTEGER,
ADD COLUMN "commissionInCents" INTEGER,
ADD COLUMN "commissionRateBps" INTEGER;

ALTER TABLE "Commission"
ADD COLUMN "baseSubtotalInCents" INTEGER;

ALTER TABLE "OrderProduct"
ADD CONSTRAINT "OrderProduct_pricing_snapshot_check"
CHECK (
    (
        "basePriceInCents" IS NULL
        AND "commissionInCents" IS NULL
        AND "commissionRateBps" IS NULL
    )
    OR
    (
        "basePriceInCents" IS NOT NULL
        AND "commissionInCents" IS NOT NULL
        AND "commissionRateBps" IS NOT NULL
        AND "basePriceInCents" >= 0
        AND "commissionInCents" >= 0
        AND (
            "commissionRateBps" = 0
            OR "commissionRateBps" BETWEEN 1000 AND 1500
        )
        AND "commissionInCents" = ROUND(
            "basePriceInCents"::NUMERIC
            * "commissionRateBps" / 10000
        )
        AND ROUND("price"::NUMERIC * 100) =
            "basePriceInCents"::BIGINT
            + "commissionInCents"::BIGINT
    )
);

ALTER TABLE "Commission"
DROP CONSTRAINT "Commission_financial_values_check";

ALTER TABLE "Commission"
ADD CONSTRAINT "Commission_financial_values_check"
CHECK (
    "subtotalInCents" >= 0
    AND "deliveryFeeInCents" >= 0
    AND "orderTotalInCents" > 0
    AND "orderTotalInCents"::BIGINT =
        "subtotalInCents"::BIGINT
        + "deliveryFeeInCents"::BIGINT
    AND "rateBps" BETWEEN 0 AND 10000
    AND "amountInCents" >= 0
    AND "amountInCents" <= "subtotalInCents"
    AND "currency" = 'BRL'
    AND (
        (
            "baseSubtotalInCents" IS NULL
            AND "amountInCents" = ROUND(
                "subtotalInCents"::NUMERIC
                * "rateBps" / 10000
            )
        )
        OR
        (
            "baseSubtotalInCents" IS NOT NULL
            AND "baseSubtotalInCents" > 0
            AND "rateBps" BETWEEN 1000 AND 1500
            AND "subtotalInCents"::BIGINT =
                "baseSubtotalInCents"::BIGINT
                + "amountInCents"::BIGINT
        )
    )
);

COMMIT;
