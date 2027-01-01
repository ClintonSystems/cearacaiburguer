import { reconcileSplitWebhook } from "@/lib/mercado-pago-split-reconciliation";
import { getSplitWebhookSettings } from "@/lib/mercado-pago-split-runtime";
import { handleSplitWebhook } from "@/lib/mercado-pago-split-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleSplitWebhook(request, {
    ...getSplitWebhookSettings(),

    reconcile: async (providerId) => {
      try {
        const result = await reconcileSplitWebhook(providerId);

        if (
          "reconciliationRequired" in result &&
          result.reconciliationRequired
        ) {
          console.warn("[Split] Webhook exige conciliacao financeira.");
        }

        return result;
      } catch (error) {
        console.error("[Split] Falha na conciliacao do webhook.");

        throw error;
      }
    },
  });
}
