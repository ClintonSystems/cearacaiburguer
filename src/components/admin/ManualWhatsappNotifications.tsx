"use client";

import { AlertCircle, CheckCircle2, MessageCircle } from "lucide-react";

import {
  canNotifyManually,
  getManualWhatsappLink,
  type ManualWhatsappOrder,
} from "@/lib/whatsapp-manual";

interface Props {
  order: ManualWhatsappOrder;
  busy: boolean;
}

const messageLabels: Record<string, string> = {
  ACCEPTED: "Enviar confirmação do pedido",
  IN_PREPARATION: "Avisar que está em preparação",
  OUT_FOR_DELIVERY: "Avisar que saiu para entrega",
  READY_FOR_PICKUP: "Avisar que está pronto para retirada",
  FINISHED: "Enviar confirmação de finalização",
  CANCELED: "Avisar sobre o cancelamento",
};

export default function ManualWhatsappNotifications({ order, busy }: Props) {
  const authorized =
    order.customerWhatsappOptIn && Boolean(order.customerWhatsappOptInAt);

  const eligible = canNotifyManually(order);

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";

  const whatsappLink =
    eligible && appUrl
      ? getManualWhatsappLink(order, order.status, appUrl)
      : null;

  return (
    <section className="mt-4 min-w-0 space-y-3 rounded-xl border border-green-200 bg-green-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MessageCircle size={20} className="shrink-0 text-green-700" />

          <h3 className="text-sm font-semibold text-green-900">
            Notificações pelo WhatsApp
          </h3>
        </div>

        <span className="rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800">
          Modo manual
        </span>
      </div>

      <div
        className={`rounded-lg p-3 text-xs ${
          authorized
            ? "bg-green-100/60 text-green-800"
            : "bg-gray-100 text-gray-600"
        }`}
      >
        <p className="flex items-center gap-2 font-semibold">
          {authorized ? (
            <CheckCircle2 size={16} className="shrink-0" />
          ) : (
            <AlertCircle size={16} className="shrink-0" />
          )}

          {authorized
            ? "Cliente autorizou as notificações"
            : "Cliente não autorizou as notificações"}
        </p>

        {authorized && order.customerWhatsappOptInAt && (
          <p className="mt-1">
            Autorização registrada em{" "}
            {new Date(order.customerWhatsappOptInAt).toLocaleString("pt-BR", {
              timeZone: "America/Sao_Paulo",
            })}
          </p>
        )}
      </div>

      {authorized && !eligible && (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">
          Pedido ou telefone incompatível com as notificações pelo WhatsApp.
        </p>
      )}

      {eligible && !appUrl && (
        <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700">
          Endereço público do aplicativo não configurado.
        </p>
      )}

      {eligible && appUrl && !whatsappLink && (
        <p className="rounded-lg border border-dashed bg-white p-3 text-xs text-gray-500">
          A mensagem ficará disponível após a atualização da etapa do pedido.
        </p>
      )}

      {whatsappLink && !busy && (
        <a
          href={whatsappLink}
          target="_blank"
          rel="noopener noreferrer"
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-center text-sm font-semibold text-white transition-colors hover:bg-[#075e54]"
        >
          <MessageCircle size={19} className="shrink-0" />

          {messageLabels[order.status] || "Notificar cliente"}
        </a>
      )}

      <p className="flex items-start gap-2 text-xs text-gray-500">
        <AlertCircle size={15} className="shrink-0" />A mensagem será preenchida
        automaticamente. Confirme o envio dentro do WhatsApp. O sistema não
        confirma o recebimento.
      </p>
    </section>
  );
}
