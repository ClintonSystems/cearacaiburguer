-- Impede múltiplas transações financeiras bloqueantes
-- para um mesmo pedido do Checkout Transparente.
--
-- Tentativas definitivamente rejeitadas, expiradas
-- ou canceladas permanecem no histórico.

CREATE UNIQUE INDEX "Payment_orderId_blocking_status_key"
ON "Payment" ("orderId")
WHERE "status" IN (
    'PENDING',
    'PROCESSING',
    'APPROVED',
    'UNKNOWN',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
    'CHARGED_BACK'
);
