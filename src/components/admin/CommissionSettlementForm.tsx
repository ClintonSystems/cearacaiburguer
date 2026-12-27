"use client";

import { Banknote, CheckCircle2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";

interface Props {
  commissionId: string;
  orderId: number;
  balanceInCents: number;
}

function currency(cents: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

function parseAmount(value: string): number {
  const normalized = value.trim().replace(",", ".");

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return NaN;
  }

  const [whole, decimal = ""] = normalized.split(".");

  return Number(whole) * 100 +
    Number(decimal.padEnd(2, "0"));
}

export default function CommissionSettlementForm({
  commissionId,
  orderId,
  balanceInCents,
}: Props) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const submitLock = useRef(false);

  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("MANUAL_PIX");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  function openForm() {
    setAmount(
      (balanceInCents / 100).toFixed(2).replace(".", ","),
    );

    setMethod("MANUAL_PIX");
    setReference("");
    setNotes("");
    setError("");
    setSuccess("");

    dialogRef.current?.showModal();
  }

  function closeForm() {
    if (submitLock.current) return;

    dialogRef.current?.close();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitLock.current) return;

    setError("");
    setSuccess("");

    const amountInCents = parseAmount(amount);

    if (
      !Number.isSafeInteger(amountInCents) ||
      amountInCents <= 0 ||
      amountInCents > balanceInCents
    ) {
      setError("Informe um valor válido dentro do saldo disponível.");
      return;
    }

    if (reference.trim().length < 3) {
      setError("Informe a referência do comprovante.");
      return;
    }

    const confirmed = window.confirm(
      `Confirma que recebeu ${currency(amountInCents)} referente à comissão do pedido #${orderId}?`,
    );

    if (!confirmed) return;

    submitLock.current = true;
    setLoading(true);

    try {
      const response = await fetch(
        "/api/admin/financeiro/repasses",
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({
            commissionId,
            amountInCents,
            method,
            externalReference: reference.trim(),
            notes: notes.trim(),
          }),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Não foi possível registrar o repasse.",
        );
      }

      setSuccess(
        data.message || "Repasse registrado com sucesso!",
      );

      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao registrar repasse.",
      );
    } finally {
      submitLock.current = false;
      setLoading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={openForm}
        disabled={balanceInCents <= 0}
        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-green-700 px-3 py-2 text-xs font-semibold text-white hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Banknote size={16} />
        Registrar repasse
      </button>

      <dialog
        ref={dialogRef}
        onCancel={(event) => {
          if (submitLock.current) event.preventDefault();
        }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto whitespace-normal rounded-2xl bg-white p-0 text-gray-900 shadow-2xl backdrop:bg-black/50"
      >
        <div className="flex items-center justify-between gap-4 border-b border-gray-100 p-5">
          <div>
            <h3 className="text-lg font-bold">
              Registrar repasse
            </h3>

            <p className="mt-1 text-sm text-gray-500">
              Comissão do pedido #{orderId}
            </p>
          </div>

          <button
            type="button"
            onClick={closeForm}
            disabled={loading}
            aria-label="Fechar formulário"
            className="rounded-lg p-2 text-gray-500 hover:bg-gray-100"
          >
            <X size={22} />
          </button>
        </div>

        {success ? (
          <div className="space-y-5 p-6 text-center">
            <CheckCircle2
              size={48}
              className="mx-auto text-green-600"
            />

            <p
              role="status"
              className="font-semibold text-green-800"
            >
              {success}
            </p>

            <button
              type="button"
              onClick={closeForm}
              className="w-full rounded-xl bg-green-700 px-4 py-3 font-semibold text-white"
            >
              Concluir
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="space-y-4 p-5"
          >
            <div className="rounded-xl bg-green-50 p-4">
              <p className="text-sm text-green-700">
                Saldo disponível para repasse
              </p>

              <p className="mt-1 text-2xl font-bold text-green-800">
                {currency(balanceInCents)}
              </p>
            </div>

            <label className="block space-y-2">
              <span className="text-sm font-semibold">
                Valor recebido (R$)
              </span>

              <input
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(event) =>
                  setAmount(event.target.value)
                }
                disabled={loading}
                required
                maxLength={15}
                placeholder="0,00"
                className="w-full rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-green-600"
              />
            </label>

            <label className="block space-y-2">
              <span className="text-sm font-semibold">
                Forma de repasse
              </span>

              <select
                value={method}
                onChange={(event) =>
                  setMethod(event.target.value)
                }
                disabled={loading}
                className="w-full rounded-xl border border-gray-200 bg-white px-4 py-3"
              >
                <option value="MANUAL_PIX">
                  Pix manual
                </option>

                <option value="BANK_TRANSFER">
                  Transferência bancária
                </option>

                <option value="OTHER">
                  Outra forma
                </option>
              </select>
            </label>

            <label className="block space-y-2">
              <span className="text-sm font-semibold">
                Referência do comprovante
              </span>

              <input
                type="text"
                value={reference}
                onChange={(event) =>
                  setReference(event.target.value)
                }
                disabled={loading}
                required
                minLength={3}
                maxLength={200}
                placeholder="Identificador da transação"
                className="w-full rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-green-600"
              />
            </label>

            <label className="block space-y-2">
              <span className="text-sm font-semibold">
                Observações (opcional)
              </span>

              <textarea
                value={notes}
                onChange={(event) =>
                  setNotes(event.target.value)
                }
                disabled={loading}
                rows={3}
                maxLength={1000}
                placeholder="Informações adicionais do repasse"
                className="w-full resize-y rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-green-600"
              />
            </label>

            <p className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
              Registre somente valores efetivamente recebidos.
              Esta operação não realiza transferências bancárias.
            </p>

            {error && (
              <p
                role="alert"
                className="rounded-xl bg-red-50 p-3 text-sm text-red-700"
              >
                {error}
              </p>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                onClick={closeForm}
                disabled={loading}
                className="flex-1 rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold"
              >
                Cancelar
              </button>

              <button
                type="submit"
                disabled={loading || balanceInCents <= 0}
                className="flex-1 rounded-xl bg-green-700 px-4 py-3 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
              >
                {loading
                  ? "Registrando..."
                  : "Confirmar repasse"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
