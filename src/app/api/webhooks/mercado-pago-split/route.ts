import { reconcileSplitWebhook } from "@/lib/mercado-pago-split-reconciliation";
import { handleSplitWebhook } from "@/lib/mercado-pago-split-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleSplitWebhook(request, {
    enabled:
      process.env.MP_SPLIT_WEBHOOK_ENABLED === "true" &&
      process.env.MP_SPLIT_ENVIRONMENT === "TEST" &&
      process.env.NODE_ENV === "development",

    secret: process.env.MP_SPLIT_WEBHOOK_SECRET,

    reconcile: async (providerId) => {
      try {
        const result = await reconcileSplitWebhook(providerId);

        if (
          "reconciliationRequired" in result &&
          result.reconciliationRequired
        ) {
          console.warn("[Split TEST] Webhook exige conciliacao financeira.");
        }

        return result;
      } catch (error) {
        console.error("[Split TEST] Falha na conciliacao do webhook.");

        throw error;
      }
    },
  });
}
