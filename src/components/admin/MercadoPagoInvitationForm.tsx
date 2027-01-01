"use client";

import { Copy, LockKeyhole } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import {
  type OAuthInvitation,
  readOAuthInvitationResponse,
} from "@/lib/mercado-pago-oauth-invitation-client";
import type { OAuthInvitationMode } from "@/lib/mercado-pago-oauth-reconnect";

interface Props {
  mode: OAuthInvitationMode;
  origin: string;
}

function expiresLabel(expiresAtMs: number) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  }).format(expiresAtMs);
}

export default function MercadoPagoInvitationForm({ mode, origin }: Props) {
  const submitLock = useRef(false);
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [invitation, setInvitation] = useState<OAuthInvitation | null>(null);
  const [revealed, setRevealed] = useState(false);
  const reconnect = mode === "RECONNECT";

  // O convite nao e persistido em storage, URL ou logs deste painel.
  useEffect(() => {
    if (!invitation) return;
    const timer = window.setTimeout(() => {
      setInvitation(null);
      setRevealed(false);
      setFeedback("Convite expirado. Confira a conexão antes de emitir outro.");
    }, Math.max(0, invitation.expiresAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invitation]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current || invitation) return;
    setFeedback("");
    setError("");

    if (window.location.origin !== origin) {
      setPassword("");
      setConfirmed(false);
      setError("Acesse a gestão financeira pelo domínio oficial configurado.");
      return;
    }

    if (!confirmed || !password || password.length > 256) {
      setError("Confirme a operação com sua senha financeira.");
      return;
    }

    submitLock.current = true;
    setLoading(true);
    setRevealed(false);
    try {
      const body = JSON.stringify({ mode, password, confirmed: true });
      setPassword("");
      setConfirmed(false);

      const response = await fetch("/api/admin/financeiro/mercado-pago/oauth", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(20000),
      });
      if (response.status !== 201) {
        setError(response.status === 403
          ? "Sessão, origem ou senha inválidas. Confira seu acesso financeiro."
          : "Convite indisponível. Confira o ambiente, a conexão e os convites pendentes.");
        return;
      }

      const result: unknown = await response.json().catch(() => null);
      const parsed = readOAuthInvitationResponse(result, origin);
      if (!parsed) {
        setError("Resposta não confirmada. Aguarde o convite expirar antes de tentar novamente.");
        return;
      }

      setInvitation(parsed);
      setFeedback("Convite gerado. Envie-o apenas ao responsável pela conta vendedora.");
    } catch {
      // Nao reenviar automaticamente: o servidor pode ter reservado o convite.
      setError("Não foi possível confirmar o envio. Aguarde 10 minutos e confira a conexão antes de tentar novamente.");
    } finally {
      setPassword("");
      setConfirmed(false);
      submitLock.current = false;
      setLoading(false);
    }
  }

  async function copyInvitation() {
    if (!invitation || invitation.expiresAtMs <= Date.now()) {
      setInvitation(null);
      setRevealed(false);
      setFeedback("Convite expirado.");
      return;
    }
    try {
      await navigator.clipboard.writeText(invitation.url);
      setFeedback("Link copiado. Envie-o em uma conversa privada com o cliente.");
    } catch {
      setRevealed(true);
      setFeedback("Selecione o link para copiar manualmente.");
    }
  }

  return (
    <div className="border-t border-gray-100 p-5">
      <div className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
        {reconnect
          ? "Recuperação da mesma conta já vinculada. Mantenha as operações financeiras e o cron suspensos."
          : "Cadastro inicial do vendedor autorizado. Nenhuma cobrança será realizada."}
      </div>

      {!invitation && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="max-w-md">
            <label htmlFor="mp-invitation-password" className="block text-sm font-semibold text-gray-700">
              Sua senha financeira
            </label>
            <input
              id="mp-invitation-password"
              type="password"
              autoComplete="current-password"
              maxLength={256}
              required
              value={password}
              disabled={loading}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-2 w-full rounded-xl border border-gray-300 px-3 py-3 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-2 focus:ring-gray-200"
            />
          </div>

          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={confirmed}
              required
              disabled={loading}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-gray-900"
            />
            Confirmo que tenho autorização do restaurante para gerar este convite
            de uso único e que ele será enviado somente ao titular da conta vendedora.
          </label>

          <button
            type="submit"
            disabled={loading || !password || !confirmed}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-gray-900 px-4 py-3 text-sm font-semibold text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <LockKeyhole size={16} aria-hidden="true" />
            {loading ? "Gerando convite..." : reconnect ? "Gerar convite de reconexão" : "Gerar link de autorização"}
          </button>
        </form>
      )}

      {invitation && (
        <div className="space-y-3 rounded-xl border border-green-200 bg-green-50 p-4">
          <div>
            <p className="font-semibold text-green-900">Convite disponível</p>
            <p className="mt-1 text-sm text-green-900">
              Válido até {expiresLabel(invitation.expiresAtMs)} (horário de Brasília).
              Uso único. Não abra o convite no seu navegador.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={copyInvitation}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-green-800 px-4 py-2 text-sm font-semibold text-white hover:bg-green-900"
            >
              <Copy size={16} aria-hidden="true" />
              Copiar link para o cliente
            </button>
            <button
              type="button"
              onClick={() => setRevealed((current) => !current)}
              className="min-h-[44px] rounded-xl border border-green-300 bg-white px-4 py-2 text-sm font-semibold text-green-900 hover:bg-green-100"
            >
              {revealed ? "Ocultar link" : "Exibir link"}
            </button>
          </div>
          {revealed && (
            <input
              readOnly
              aria-label="Link privado do convite de autorização"
              value={invitation.url}
              onFocus={(event) => event.currentTarget.select()}
              className="w-full rounded-lg border border-green-300 bg-white p-3 text-xs text-gray-900"
            />
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {feedback && (
        <p role="status" className="mt-3 text-sm text-gray-700">
          {feedback}
        </p>
      )}
    </div>
  );
}
