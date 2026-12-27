-- Persistência das solicitações de pagamento Pix.
-- Alteração exclusivamente aditiva.

ALTER TABLE "Payment"
    ADD COLUMN "payerEmail" TEXT,
    ADD COLUMN "providerRequestPayload" JSONB,
    ADD COLUMN "submissionStartedAt" TIMESTAMP(3),
    ADD COLUMN "providerResponseAt" TIMESTAMP(3),
    ADD COLUMN "pixQrCodeBase64" TEXT,
    ADD COLUMN "pixTicketUrl" TEXT;
