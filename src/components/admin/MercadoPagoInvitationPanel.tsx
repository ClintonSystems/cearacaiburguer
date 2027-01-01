import "server-only";

import { LockKeyhole } from "lucide-react";

import MercadoPagoInvitationForm from "@/components/admin/MercadoPagoInvitationForm";
import { requireFinanceSession } from "@/lib/finance-session";
import { readMercadoPagoOAuthConfig } from "@/lib/mercado-pago-oauth-environment";
import {
  assertOAuthInvitationMode,
  type OAuthInvitationMode,
} from "@/lib/mercado-pago-oauth-reconnect";

function getPresentation(): { origin: string; mode: OAuthInvitationMode } | null {
  // A tela de cadastro e apenas produtiva. O sandbox conserva sua API.
  try {
    if (
      process.env.MP_SPLIT_ENVIRONMENT !== "PRODUCTION" ||
      (process.env.VERCEL_ENV !== undefined && process.env.VERCEL_ENV !== "production") ||
      ![undefined, "false", "true"].includes(process.env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED)
    ) {
      return null;
    }
    const config = readMercadoPagoOAuthConfig(process.env);
    if (config.environment !== "PRODUCTION") return null;
    const mode = process.env.MP_SPLIT_PRODUCTION_RECONNECT_ENABLED === "true"
      ? "RECONNECT" : "CONNECT";
    assertOAuthInvitationMode(mode, config, process.env);
    // Somente a origem publica e a modalidade sao transmitidas ao cliente.
    return { origin: new URL(config.redirectUri).origin, mode };
  } catch {
    return null;
  }
}

export default async function MercadoPagoInvitationPanel() {
  await requireFinanceSession();
  const presentation = getPresentation();

  return (
    <section className="rounded-2xl border border-gray-200 bg-white shadow-sm" aria-labelledby="mercado-pago-invitation-heading">
      <div className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-gray-100 p-3 text-gray-600">
            <LockKeyhole size={24} aria-hidden="true" />
          </div>
          <div>
            <h2 id="mercado-pago-invitation-heading" className="font-bold text-gray-900">
              Autorização Mercado Pago
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              {presentation?.mode === "RECONNECT"
                ? "Recuperar autorização da conta vendedora."
                : "Gerar o link seguro para conectar a conta do restaurante."}
            </p>
          </div>
        </div>
        <span className={`rounded-full px-3 py-2 text-xs font-semibold ${presentation ? "bg-green-100 text-green-800" : "bg-amber-100 text-amber-800"}`}>
          {presentation ? "Cadastro habilitado" : "Emissão bloqueada"}
        </span>
      </div>

      {presentation ? (
        <MercadoPagoInvitationForm
          key={`${presentation.origin}:${presentation.mode}`}
          origin={presentation.origin}
          mode={presentation.mode}
        />
      ) : (
        <p className="border-t border-gray-100 p-5 text-sm text-gray-600">
          A emissão de convites depende da configuração produtiva completa e da
          habilitação do cadastro OAuth. Nenhuma autorização pode ser gerada por
          este painel neste momento.
        </p>
      )}
    </section>
  );
}
