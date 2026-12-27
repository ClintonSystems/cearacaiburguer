"use client";

import { LockKeyhole, Settings, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";

import { calculateProductPricing } from "@/lib/product-pricing";

interface Props {
  commissionEnabled: boolean;
  commissionRateBps: number;
  activationAllowed: boolean;
}

function currency(cents: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

export default function CommissionSettingsForm({
  commissionEnabled,
  commissionRateBps,
  activationAllowed,
}: Props) {
  const router = useRouter();
  const submitLock = useRef(false);

  const [expanded, setExpanded] = useState(false);
  const [rate, setRate] = useState(
    (commissionRateBps / 100).toFixed(2),
  );
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const normalizedRate = rate.trim().replace(",", ".");
  const validFormat = /^\d+(\.\d{1,2})?$/.test(normalizedRate);

  const rateBps = validFormat
    ? Math.round(Number(normalizedRate) * 100)
    : 0;

  const validRate =
    Number.isSafeInteger(rateBps) &&
    rateBps >= 1000 &&
    rateBps <= 1500;

  const examplePricing = validRate
    ? calculateProductPricing(10000, {
        commissionEnabled: true,
        commissionRateBps: rateBps,
      })
    : null;

  const exampleCommission =
    examplePricing?.commissionInCents ?? 0;

  function toggleForm() {
    if (submitLock.current) return;

    setExpanded(!expanded);
    setRate((commissionRateBps / 100).toFixed(2));
    setPassword("");
    setConfirmed(false);
    setError("");
    setSuccess("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitLock.current) return;

    setError("");
    setSuccess("");

    if (!validRate) {
      setError("Informe um percentual entre 10% e 15%.");
      return;
    }

    if (!password || !confirmed) {
      setError("Informe a senha financeira e confirme a alteração.");
      return;
    }

    submitLock.current = true;
    setLoading(true);

    try {
      const response = await fetch(
        "/api/admin/financeiro/configuracao",
        {
          method: "PATCH",

          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({
            commissionRateBps: rateBps,
            password,
            confirmed: true,
          }),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Não foi possível salvar a configuração.",
        );
      }

      setSuccess(
        data.message || "Configuração atualizada com sucesso!",
      );

      setConfirmed(false);
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao salvar a configuração.",
      );
    } finally {
      setPassword("");
      submitLock.current = false;
      setLoading(false);
    }
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-gray-100 p-3 text-gray-600">
            <Settings size={24} />
          </div>

          <div>
            <h3 className="font-bold text-gray-900">
              Configuração financeira
            </h3>

            <p className="mt-1 text-sm text-gray-500">
              Gerenciamento protegido das comissões
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleForm}
          disabled={loading}
          aria-expanded={expanded}
          className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <LockKeyhole size={16} />
          {expanded ? "Fechar configuração" : "Configurar comissões"}
        </button>
      </div>

      {expanded && (
        <form
          onSubmit={handleSubmit}
          className="space-y-5 border-t border-gray-100 p-5"
        >
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-5">
              <div className="rounded-xl bg-gray-50 p-4">
                <p className="text-sm text-gray-500">
                  Situação atual
                </p>

                <p className="mt-1 font-bold text-gray-900">
                  {commissionEnabled
                    ? "Comissões ativadas"
                    : "Comissões desativadas"}
                </p>
              </div>

              <label className="block space-y-2">
                <span className="text-sm font-semibold">
                  Percentual da comissão (%)
                </span>

                <input
                  type="text"
                  inputMode="decimal"
                  value={rate}
                  onChange={(event) => {
                    setRate(event.target.value);
                    setConfirmed(false);
                    setSuccess("");
                  }}
                  disabled={loading}
                  required
                  maxLength={5}
                  className="w-full rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-green-600"
                />

                <span className="text-xs text-gray-500">
                  Percentual permitido: 10% a 15%.
                </span>
              </label>

              {!commissionEnabled && (
                <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">
                  {activationAllowed
                    ? "Salvar esta configuração ativará as comissões e atualizará os preços do cardápio."
                    : "A ativação inicial será realizada na liberação do sistema."}
                </div>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-gray-200 p-5">
              <h4 className="font-semibold text-gray-900">
                Simulação de uma venda com comissão ativa
              </h4>

              <div className="flex justify-between text-sm">
                <span>Preço original dos produtos</span>
                <strong>{currency(10000)}</strong>
              </div>

              <div className="flex justify-between text-sm">
                <span>Subtotal cobrado</span>
                <strong>
                  {examplePricing
                    ? currency(examplePricing.finalPriceInCents)
                    : "—"}
                </strong>
              </div>

              <div className="flex justify-between text-sm">
                <span>Taxa de entrega</span>
                <strong>{currency(500)}</strong>
              </div>

              <div className="flex justify-between text-sm">
                <span>Total do pedido</span>
                <strong>
                  {examplePricing
                    ? currency(examplePricing.finalPriceInCents + 500)
                    : "—"}
                </strong>
              </div>

              <div className="flex justify-between border-t border-gray-100 pt-3 text-sm text-green-700">
                <span>Comissão simulada</span>
                <strong>
                  {validRate ? currency(exampleCommission) : "—"}
                </strong>
              </div>

              <div className="flex justify-between gap-3 text-sm">
                <span>Valor do restaurante</span>
                <strong>
                  {validRate
                    ? currency(10500)
                    : "—"}
                </strong>
              </div>

              <p className="text-xs leading-relaxed text-gray-500">
                Simulação antes das tarifas do provedor de
                pagamentos. O frete não compõe a base da comissão.
              </p>
            </div>
          </div>

          <label className="block space-y-2">
            <span className="text-sm font-semibold">
              Senha financeira
            </span>

            <input
              type="password"
              value={password}
              onChange={(event) =>
                setPassword(event.target.value)
              }
              disabled={loading}
              autoComplete="off"
              maxLength={256}
              required
              placeholder="Informe a senha financeira exclusiva"
              className="w-full rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-green-600"
            />
          </label>

          <label className="flex items-start gap-3 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) =>
                setConfirmed(event.target.checked)
              }
              disabled={loading}
              required
              className="mt-1 h-4 w-4 accent-green-700"
            />

            <span>
              Confirmo a configuração financeira e a atualização dos preços de novas vendas.
              Os registros anteriores serão preservados.
            </span>
          </label>

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </p>
          )}

          {success && (
            <p
              role="status"
              className="rounded-xl bg-green-50 p-3 text-sm font-semibold text-green-800"
            >
              {success}
            </p>
          )}

          <button
            type="submit"
            disabled={
              loading ||
              !validRate ||
              !confirmed ||
              !password
            }
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-green-700 px-5 py-3 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
          >
            <ShieldCheck size={18} />

            {loading
              ? "Salvando..."
              : "Salvar configuração financeira"}
          </button>
        </form>
      )}
    </section>
  );
}
