import "server-only";

import {
  assertSplitChargeAllowed,
  assertSplitFinancialOperationAllowed,
  matchesSplitRuntimeCredential,
  readMercadoPagoOAuthConfig,
  type SplitFinancialOperation,
} from "@/lib/mercado-pago-oauth-environment";
import { getSandboxOAuthConfig } from "@/lib/mercado-pago-oauth-flow";

// A configuracao produtiva de operacao nao autoriza o cadastro OAuth.
// TEST continua exigindo o banco isolado e a credencial desabilitada.
export function getSplitRuntimeConfig() {
  if (process.env.MP_SPLIT_ENVIRONMENT === "PRODUCTION") {
    const config = readMercadoPagoOAuthConfig(process.env, "processing");
    if (config.environment !== "PRODUCTION") throw new Error("Ambiente Split divergente.");
    return config;
  }
  return getSandboxOAuthConfig();
}

export function requireSplitCharge(amountInCents?: number) {
  const config = getSplitRuntimeConfig();
  assertSplitChargeAllowed(process.env, amountInCents);
  return config;
}

export function canStartSplitCharge(amountInCents?: number): boolean {
  try {
    requireSplitCharge(amountInCents);
    return true;
  } catch {
    return false;
  }
}

export function getSplitWebhookSettings() {
  if (process.env.MP_SPLIT_WEBHOOK_ENABLED !== "true") {
    return { enabled: false, secret: undefined };
  }
  try {
    const config = getSplitRuntimeConfig();
    return {
      enabled: true,
      secret: config.environment === "PRODUCTION"
        ? process.env.MP_SPLIT_PRODUCTION_WEBHOOK_SECRET
        : process.env.MP_SPLIT_WEBHOOK_SECRET,
    };
  } catch {
    return { enabled: false, secret: undefined };
  }
}


export function requireSplitFinancialOperation(operation: SplitFinancialOperation) {
  const config = getSplitRuntimeConfig();
  assertSplitFinancialOperationAllowed(process.env, operation);
  return config;
}

// Leitura e conciliacao permanecem permitidas quando uma nova mutacao
// esta desativada. Cada chamada remota verifica identidade e ambiente.
export function assertSplitRuntimeCredential(
  credential: Parameters<typeof matchesSplitRuntimeCredential>[1],
  operation?: SplitFinancialOperation,
) {
  const config = operation
    ? requireSplitFinancialOperation(operation)
    : getSplitRuntimeConfig();
  if (!matchesSplitRuntimeCredential(config, credential)) {
    throw new Error("Credencial financeira Split divergente.");
  }
  return config;
}
