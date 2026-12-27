"use client";

import {
  AlertTriangle,
  Banknote,
  MessageCircle,
  QrCode,
  Undo2,
  X,
  XCircle,
} from "lucide-react";
import { type FormEvent,useCallback, useEffect, useId, useRef, useState } from "react";

type ActionKind = "refund" | "cancelPix" | "cancelOrder" | "cashReceipt" | "whatsapp";

type ActionOptions = {
  kind: ActionKind;
  orderId: number;
  total?: number;
  paymentMethod?: string | null;
};

const actions = {
  refund: {
    title: "Cancelar e estornar pedido",
    description: "Solicite ao Mercado Pago a devolução integral do pagamento original.",
    button: "Confirmar estorno",
    warning: "O pedido só será cancelado após a confirmação financeira do estorno.",
    confirmation: "Confirmo que desejo solicitar o estorno integral deste pedido.",
    reason: true,
    danger: true,
    icon: Undo2,
  },
  cancelPix: {
    title: "Cancelar Pix não pago",
    description: "Encerre a cobrança pendente e cancele o pedido.",
    button: "Confirmar cancelamento",
    warning: "Se o Pix já tiver sido pago, utilize a opção de estorno. Nenhuma nova cobrança será criada.",
    confirmation: "Confirmo que desejo cancelar esta cobrança pendente.",
    reason: true,
    danger: true,
    icon: QrCode,
  },
  cancelOrder: {
    title: "Cancelar pedido",
    description: "Informe o motivo para cancelar este pedido.",
    button: "Confirmar cancelamento",
    warning: "Esta ação encerra o pedido. Não realiza uma devolução automática de dinheiro.",
    confirmation: "Confirmo que desejo cancelar este pedido.",
    reason: true,
    danger: true,
    icon: XCircle,
  },
  cashReceipt: {
    title: "Confirmar recebimento em dinheiro",
    description: "Registre o recebimento apenas após conferir o valor efetivamente recebido.",
    button: "Confirmar recebimento",
    warning: null,
    confirmation: "Confirmo que recebi o valor integral deste pedido.",
    reason: false,
    danger: false,
    icon: Banknote,
  },
  whatsapp: {
    title: "Processar notificação",
    description: "Deseja tentar enviar novamente a notificação deste pedido pelo WhatsApp?",
    button: "Processar notificação",
    warning: null,
    confirmation: null,
    reason: false,
    danger: false,
    icon: MessageCircle,
  },
} as const;

const paymentLabels: Record<string, string> = {
  PIX: "Pix",
  CARD: "Cartão",
  CASH_ON_DELIVERY: "Dinheiro",
};

const formatCurrency = (value: number) =>
  value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function OrderActionDialog({
  options,
  onResolve,
}: {
  options: ActionOptions;
  onResolve: (value: string | null) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  const reasonId = useId();

  const config = actions[options.kind];
  const Icon = config.icon;
  const trimmed = reason.trim();
  const reasonValid = !config.reason || (trimmed.length >= 3 && trimmed.length <= 500 && reason.length <= 500);
  const canSubmit = reasonValid && (!config.confirmation || confirmed);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    (reasonRef.current ?? backRef.current)?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    onResolve(config.reason ? trimmed : "");
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onResolve(null);
      }}
      className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-2xl border border-gray-200 bg-white p-0 text-gray-900 shadow-2xl backdrop:bg-gray-950/60"
    >
      <div className="flex items-start gap-3 border-b border-gray-100 p-5 sm:p-6">
        <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${config.danger ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
          <Icon size={24} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-lg font-bold leading-tight text-gray-950 sm:text-xl">
            {config.title}
          </h2>
          <p className="mt-1 text-sm font-medium text-gray-500">Pedido #{options.orderId}</p>
        </div>
        <button
          type="button"
          aria-label="Fechar modal"
          onClick={() => onResolve(null)}
          className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-600"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={submit} className="space-y-5 p-5 sm:p-6">
        <p id={descriptionId} className="text-sm leading-relaxed text-gray-600">
          {config.description}
        </p>

        {typeof options.total === "number" && Number.isFinite(options.total) && (
          <div className="space-y-3 rounded-xl border border-gray-100 bg-gray-50 p-4">
            {options.paymentMethod && (
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-gray-500">Forma de pagamento</span>
                <span className="font-medium text-gray-800">
                  {paymentLabels[options.paymentMethod] ?? options.paymentMethod}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-semibold text-gray-700">
                {options.kind === "cashReceipt" ? "Valor a confirmar" : "Total do pedido"}
              </span>
              <strong className={`text-xl font-bold tabular-nums sm:text-2xl ${config.danger ? "text-red-700" : "text-green-700"}`}>
                {formatCurrency(options.total)}
              </strong>
            </div>
          </div>
        )}

        {config.warning && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm leading-relaxed text-amber-900">
            <AlertTriangle className="mt-0.5 shrink-0" size={18} aria-hidden="true" />
            <p>{config.warning}</p>
          </div>
        )}

        {config.reason && (
          <div>
            <label htmlFor={reasonId} className="mb-2 block text-sm font-semibold text-gray-800">
              Motivo do cancelamento <span className="text-red-700">*</span>
            </label>
            <textarea
              ref={reasonRef}
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              minLength={3}
              maxLength={500}
              required
              rows={4}
              placeholder="Ex.: Produto indisponível no momento."
              aria-describedby={`${reasonId}-help`}
              className="block w-full resize-y rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm leading-relaxed text-gray-900 placeholder:text-gray-400 focus:border-green-700 focus:outline-none focus:ring-2 focus:ring-green-700/20"
            />
            <div id={`${reasonId}-help`} className="mt-1.5 flex flex-wrap justify-between gap-1 text-xs text-gray-500">
              <span>O motivo será exibido ao cliente. Mínimo de 3 caracteres.</span>
              <span className="tabular-nums">{reason.length}/500</span>
            </div>
          </div>
        )}

        {config.confirmation && (
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 bg-white p-3.5 text-sm font-medium leading-relaxed text-gray-700 hover:border-gray-300">
            <input
              type="checkbox"
              checked={confirmed}
              required
              onChange={(event) => setConfirmed(event.target.checked)}
              className={`mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded ${config.danger ? "accent-red-700" : "accent-green-700"}`}
            />
            <span>{config.confirmation}</span>
          </label>
        )}

        <div className="flex flex-col-reverse gap-2 border-t border-gray-100 pt-4 sm:flex-row">
          <button
            ref={backRef}
            type="button"
            onClick={() => onResolve(null)}
            className="flex-1 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-500"
          >
            Voltar
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className={`flex-1 rounded-xl px-4 py-3 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 ${config.danger ? "bg-red-700 hover:bg-red-800 focus-visible:outline-red-700" : "bg-green-700 hover:bg-green-800 focus-visible:outline-green-700"}`}
          >
            {config.button}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** Uma única confirmação ativa. Nenhuma operação externa acontece no modal. */
export function useOrderActionDialog() {
  const [options, setOptions] = useState<ActionOptions | null>(null);
  const resolver = useRef<((value: string | null) => void) | null>(null);

  const requestOrderAction = useCallback((next: ActionOptions): Promise<string | null> => {
    if (resolver.current) return Promise.resolve(null);
    return new Promise((resolve) => {
      resolver.current = resolve;
      setOptions(next);
    });
  }, []);

  const finish = useCallback((value: string | null) => {
    const resolve = resolver.current;
    if (!resolve) return;
    resolver.current = null;
    setOptions(null);
    resolve(value);
  }, []);

  useEffect(() => () => {
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(null);
  }, []);

  return {
    requestOrderAction,
    orderActionDialog: options ? (
      <OrderActionDialog options={options} onResolve={finish} />
    ) : null,
  };
}
