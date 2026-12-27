"use client";

import { RotateCcw, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";

interface Props {
  settlementId: string;
  orderId: number;
  amountInCents: number;
}

export default function CommissionReversalButton({
  settlementId,
  orderId,
  amountInCents,
}: Props) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const submitLock = useRef(false);

  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  const amount = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(amountInCents / 100);

  function openForm() {
    setReason("");
    setConfirmed(false);
    setError("");
    dialogRef.current?.showModal();
  }

  function closeForm() {
    if (!submitLock.current) {
      dialogRef.current?.close();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitLock.current || success) return;

    setError("");

    if (reason.trim().length < 5) {
      setError("Informe um motivo com pelo menos 5 caracteres.");
      return;
    }

    if (!confirmed) {
      setError("Confirme a reversão financeira.");
      return;
    }

    submitLock.current = true;
    setLoading(true);

    try {
      const response = await fetch(
        "/api/admin/financeiro/repasses/reversao",
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
          },

          body: JSON.stringify({
            settlementId,
            reason: reason.trim(),
            confirmed: true,
          }),
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Não foi possível registrar a reversão.",
        );
      }

      setSuccess(true);
      dialogRef.current?.close();
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao registrar a reversão.",
      );
    } finally {
      submitLock.current = false;
      setLoading(false);
    }
  }

  if (success) {
    return (
      <span role="status" className="text-xs font-semibold text-red-700">
        Reversão registrada
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={openForm}
        className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
      >
        <RotateCcw size={15} />
        Reverter repasse
      </button>

      <dialog
        ref={dialogRef}
        onCancel={(event) => {
          if (submitLock.current) event.preventDefault();
        }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto whitespace-normal rounded-2xl bg-white p-0 text-gray-900 shadow-2xl backdrop:bg-black/50"
      >
        <div className="flex items-center justify-between border-b border-gray-100 p-5">
          <div>
            <h3 className="text-lg font-bold">
              Reverter repasse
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

        <form
          onSubmit={handleSubmit}
          className="space-y-5 p-5"
        >
          <div className="rounded-xl bg-red-50 p-4">
            <p className="text-sm text-red-700">
              Valor integral da reversão
            </p>

            <p className="mt-1 text-2xl font-bold text-red-800">
              {amount}
            </p>
          </div>

          <label className="block space-y-2">
            <span className="text-sm font-semibold">
              Motivo da reversão
            </span>

            <textarea
              value={reason}
              onChange={(event) =>
                setReason(event.target.value)
              }
              disabled={loading}
              required
              minLength={5}
              maxLength={1000}
              rows={4}
              placeholder="Descreva o motivo da reversão financeira"
              className="w-full resize-y rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-red-600"
            />
          </label>

          <div className="rounded-xl bg-amber-50 p-4 text-xs leading-relaxed text-amber-800">
            Esta operação registra uma reversão contábil.
            O valor deixará de compor o total líquido recebido.
            Nenhum dinheiro será devolvido automaticamente.
            O registro original será preservado.
          </div>

          <label className="flex items-start gap-3 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) =>
                setConfirmed(event.target.checked)
              }
              disabled={loading}
              required
              className="mt-1 h-4 w-4 accent-red-700"
            />

            <span>
              Confirmo que o recebimento foi registrado
              incorretamente ou que sua devolução já ocorreu.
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
              disabled={loading || !confirmed}
              className="flex-1 rounded-xl bg-red-700 px-4 py-3 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {loading
                ? "Registrando..."
                : "Confirmar reversão"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
