"use client";

import {
  Banknote,
  Bike,
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  FileText,
  MapPin,
  MessageCircle,
  Package,
  Phone,
  RefreshCw,
  ShoppingBag,
  User,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import ManualWhatsappNotifications from "@/components/admin/ManualWhatsappNotifications";
import { useNewOrderAlert } from "@/components/admin/NewOrderAlert";
import { useOrderActionDialog } from "@/components/admin/OrderActionDialog";
import WhatsappNotifications, {
  type WhatsappNotification,
} from "@/components/admin/WhatsappNotifications";
import {
  canNotifyManually,
  getManualWhatsappLink,
  type ManualWhatsappOrder,
} from "@/lib/whatsapp-manual";

interface Order extends ManualWhatsappOrder {
  id: number;
  total: number;
  status: string;

  customerName: string;
  customerCpf: string | null;
  customerPhone: string | null;

  consumptionMethod: string;
  paymentMethod: string | null;
  paymentIntegration: string | null;
  cashReceivedAt: string | null;

  deliveryAddress: string | null;
  deliveryZipCode: string | null;
  deliveryStreet: string | null;
  deliveryNumber: string | null;
  deliveryNeighborhood: string | null;
  deliveryCity: string | null;
  deliveryState: string | null;
  deliveryComplement: string | null;
  deliveryReference: string | null;

  deliveryDistanceKm: number | null;
  deliveryFee: number;
  deliveryPricingMethod: string | null;

  observations: string | null;
  scheduledAt: string | null;
  createdAt: string;
  updatedAt: string;

  acceptedAt: string | null;
  preparationAt: string | null;
  outForDeliveryAt: string | null;
  readyForPickupAt: string | null;
  finishedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;

  customerWhatsappOptIn: boolean;
  customerWhatsappOptInAt: string | null;

  whatsappNotifications: WhatsappNotification[];

  orderProducts: {
    id: string;
    quantity: number;
    price: number;

    product: {
      name: string;
      imageUrl: string;
    };
  }[];
}

const statusLabels: Record<string, string> = {
  PENDING: "Aguardando pagamento",
  PAYMENT_CONFIRMED: "Pagamento confirmado",
  PAYMENT_FAILED: "Pagamento recusado",
  ACCEPTED: "Pedido aceito",
  IN_PREPARATION: "Em preparação",
  OUT_FOR_DELIVERY: "Saiu para entrega",
  READY_FOR_PICKUP: "Pronto para retirada",
  FINISHED: "Finalizado",
  REFUND_PENDING: "Estorno em verificação",
  CANCELED: "Cancelado",
};

const statusColors: Record<string, string> = {
  PENDING: "bg-amber-100 text-amber-800",
  PAYMENT_CONFIRMED: "bg-green-100 text-green-800",
  PAYMENT_FAILED: "bg-red-100 text-red-800",
  ACCEPTED: "bg-emerald-100 text-emerald-800",
  IN_PREPARATION: "bg-orange-100 text-orange-800",
  OUT_FOR_DELIVERY: "bg-blue-100 text-blue-800",
  READY_FOR_PICKUP: "bg-indigo-100 text-indigo-800",
  FINISHED: "bg-green-100 text-green-800",
  REFUND_PENDING: "bg-amber-100 text-amber-800",
  CANCELED: "bg-red-100 text-red-800",
};
const consumptionLabels: Record<string, string> = {
  DELIVERY: "Entrega em domicílio",
  TAKEAWAY: "Retirada na loja",
  DINE_IN: "Consumo no estabelecimento",
  SCHEDULE_ORDER: "Pedido agendado",
};

const paymentLabels: Record<string, string> = {
  PIX: "Pix",
  CARD: "Cartão",
  CASH_ON_DELIVERY: "Dinheiro",
};

const pricingLabels: Record<string, string> = {
  BY_NEIGHBORHOOD: "Por bairro",
  FIXED: "Taxa fixa",
  BY_DISTANCE: "Por distância",
};

const currency = (value: number) =>
  value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });

function isCashPending(order: Order) {
  return (
    order.status === "PENDING" && order.paymentMethod === "CASH_ON_DELIVERY"
  );
}

function isNewOrder(order: Order) {
  return order.status === "PAYMENT_CONFIRMED" || isCashPending(order);
}

function getStatusLabel(order: Order) {
  if (isCashPending(order)) {
    return "Aguardando aceitação";
  }

  return statusLabels[order.status] ?? order.status;
}

function getPaymentLabel(order: Order) {
  if (order.paymentMethod === "CASH_ON_DELIVERY") {
    return order.consumptionMethod === "DELIVERY"
      ? "Dinheiro na entrega"
      : "Dinheiro na retirada";
  }

  return paymentLabels[order.paymentMethod ?? ""] ?? "Não informado";
}

function formatPhone(phone: string | null) {
  if (!phone) return "Não informado";

  const digits = phone.replace(/\D/g, "");

  const local =
    digits.length === 13 && digits.startsWith("55") ? digits.slice(2) : digits;

  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }

  return phone;
}

function formatCpf(cpf: string | null) {
  if (!cpf) return "Não informado";

  const digits = cpf.replace(/\D/g, "");

  if (digits.length !== 11) {
    return "Não informado";
  }

  return `***.***.${digits.slice(6, 9)}-**`;
}

function getWhatsAppLink(order: Order) {
  if (!order.customerPhone) return null;

  let phone = order.customerPhone.replace(/\D/g, "");

  if (phone.length === 11) {
    phone = `55${phone}`;
  }

  if (!/^55[1-9]{2}9\d{8}$/.test(phone)) {
    return null;
  }

  const message =
    `Olá, ${order.customerName}! Tudo bem? ` +
    `Estamos entrando em contato sobre seu pedido ` +
    `#${order.id}.`;

  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

export default function PedidosPage() {
  const { pendingCount, refreshPendingOrders } = useNewOrderAlert();
  const [orders, setOrders] = useState<Order[]>([]);
  const [filter, setFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [whatsappEnabled, setWhatsappEnabled] = useState(false);
  const [whatsappMode, setWhatsappMode] = useState<
    "disabled" | "manual" | "automatic"
  >("disabled");
  const requestVersion = useRef(0);

  const loadOrders = useCallback(async () => {
    const version = ++requestVersion.current;

    try {
      const response = await fetch("/api/admin/pedidos", {
        cache: "no-store",
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Erro ao carregar pedidos.");
      }

      if (version !== requestVersion.current) return;

      setOrders(data.orders);

      setWhatsappEnabled(data.whatsappEnabled === true);

      setWhatsappMode(
        data.whatsappMode === "manual"
          ? "manual"
          : data.whatsappMode === "automatic"
            ? "automatic"
            : "disabled",
      );

      setError("");
    } catch (err) {
      if (version !== requestVersion.current) return;

      setError(err instanceof Error ? err.message : "Erro inesperado.");
    } finally {
      if (version === requestVersion.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const versionRef = requestVersion;

    void loadOrders();

    const interval = setInterval(loadOrders, 15000);

    return () => {
      clearInterval(interval);

      versionRef.current++;
    };
  }, [loadOrders, pendingCount]);

  async function updateStatus(
    orderId: number,
    status: string,
    cancelReason?: string,
    notify = false,
  ) {
    if (updating !== null) return;

    const currentOrder = orders.find((order) => order.id === orderId);

    let whatsappWindow: Window | null = null;
    let whatsappUrl: string | null = null;

    if (notify) {
      if (whatsappMode !== "manual" || !currentOrder) {
        setActionError("Notificação manual indisponível.");
        return;
      }

      const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";

      if (appUrl) {
        whatsappUrl = getManualWhatsappLink(
          {
            ...currentOrder,
            status,
            cancelReason: cancelReason ?? currentOrder.cancelReason,
          },
          status,
          appUrl,
        );
      }

      if (!whatsappUrl) {
        setActionError("Não foi possível preparar a mensagem do WhatsApp.");
        return;
      }

      whatsappWindow = window.open("about:blank", "_blank");

      if (whatsappWindow) {
        whatsappWindow.opener = null;
      }
    }

    setUpdating(orderId);
    setActionError("");

    try {
      const response = await fetch(`/api/admin/pedidos/${orderId}`, {
        method: "PATCH",

        headers: {
          "Content-Type": "application/json",
        },

        body: JSON.stringify({
          status,
          cancelReason,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Erro ao atualizar pedido.");
      }

      if (whatsappUrl) {
        try {
          if (whatsappWindow && !whatsappWindow.closed) {
            whatsappWindow.location.replace(whatsappUrl);
          } else {
            setActionError(
              "Pedido atualizado. Abra a mensagem pelo botão de notificações do pedido.",
            );
          }
        } catch {
          whatsappWindow?.close();

          setActionError(
            "Pedido atualizado, mas não foi possível abrir o WhatsApp. Utilize o botão de notificações.",
          );
        }
      }

      await Promise.all([loadOrders(), refreshPendingOrders()]);
    } catch (err) {
      whatsappWindow?.close();

      setActionError(err instanceof Error ? err.message : "Erro inesperado.");
    } finally {
      setUpdating(null);
    }
  }

  const { requestOrderAction, orderActionDialog } = useOrderActionDialog();

  async function confirmCashReceipt(order: Order) {
    if (updating !== null || order.cashReceivedAt) return;

    const confirmed = await requestOrderAction({
      kind: "cashReceipt",
      orderId: order.id,
      total: order.total,
      paymentMethod: order.paymentMethod,
    });

    if (confirmed === null) return;

    setUpdating(order.id);
    setActionError("");

    try {
      const response = await fetch(
        `/api/admin/pedidos/${order.id}/recebimento`,
        {
          method: "POST",
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || "Não foi possível confirmar o recebimento.",
        );
      }

      await loadOrders();
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao confirmar recebimento.",
      );
    } finally {
      setUpdating(null);
    }
  }

  async function retryWhatsappNotification(
    orderId: number,
    notificationId: string,
  ) {
    if (updating !== null || !whatsappEnabled || whatsappMode !== "automatic") {
      return;
    }

    const confirmed = await requestOrderAction({
      kind: "whatsapp",
      orderId,
    });

    if (confirmed === null) return;

    setUpdating(orderId);
    setActionError("");

    try {
      const response = await fetch(`/api/admin/pedidos/${orderId}/whatsapp`, {
        method: "POST",

        headers: {
          "Content-Type": "application/json",
        },

        body: JSON.stringify({
          notificationId,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Não foi possível enviar a notificação.");
      }
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Erro inesperado ao enviar notificação.",
      );
    } finally {
      await loadOrders();

      setUpdating(null);
    }
  }

  async function cancelUnpaidPix(order: Order) {
    if (updating !== null) return;

    const entered = await requestOrderAction({
      kind: "cancelPix",
      orderId: order.id,
      total: order.total,
      paymentMethod: order.paymentMethod,
    });

    if (entered === null) return;

    const cancelReason = entered.trim();

    if (cancelReason.length < 3 || cancelReason.length > 500) {
      setActionError("Informe um motivo entre 3 e 500 caracteres.");
      return;
    }

    setUpdating(order.id);
    setActionError("");
    try {
      const response = await fetch(`/api/admin/pedidos/${order.id}/cancelar-pix`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancelReason }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Não foi possível cancelar o Pix.");
      }
      if (!data.canceled) {
        setActionError(data.message || "Cancelamento ainda não confirmado.");
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Consulte o pedido novamente.");
    } finally {
      try {
        await loadOrders();
      } finally {
        setUpdating(null);
      }
    }
  }

  async function refundOrder(order: Order) {
    if (updating !== null) return;
    const pending = order.status === "REFUND_PENDING";

    const entered = pending
      ? order.cancelReason
      : await requestOrderAction({
          kind: "refund",
          orderId: order.id,
          total: order.total,
          paymentMethod: order.paymentMethod,
        });

    if (entered === null || entered === undefined) return;

    const cancelReason = entered.trim();

    if (cancelReason.length < 3 || cancelReason.length > 500) {
      setActionError("Informe um motivo entre 3 e 500 caracteres.");
      return;
    }

    setUpdating(order.id);
    setActionError("");
    try {
      const response = await fetch(`/api/admin/pedidos/${order.id}/estorno`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancelReason }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível confirmar o estorno.");
      if (!data.refunded) setActionError(data.message || "Estorno em verificação.");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Consulte o estorno novamente.");
    } finally {
      await loadOrders();
      setUpdating(null);
    }
  }

  async function cancelOrder(order: Order, notify = false) {
    if (updating !== null) return;

    const reason = await requestOrderAction({
      kind: "cancelOrder",
      orderId: order.id,
      total: order.total,
      paymentMethod: order.paymentMethod,
    });

    if (reason === null) return;

    const cancelReason = reason.trim();

    if (cancelReason.length < 3 || cancelReason.length > 500) {
      setActionError("Informe um motivo entre 3 e 500 caracteres.");
      return;
    }

    await updateStatus(order.id, "CANCELED", cancelReason, notify);
  }
  const filteredOrders = orders.filter((order) => {
    if (filter === "ALL") return true;

    if (filter === "NEW") {
      return isNewOrder(order);
    }

    if (filter === "CASH_PENDING") {
      return isCashPending(order);
    }

    if (filter === "PENDING") {
      return order.status === "PENDING" && !isCashPending(order);
    }

    return order.status === filter;
  });

  const newOrders = orders.filter(isNewOrder).length;

  const preparing = orders.filter(
    (order) => order.status === "IN_PREPARATION",
  ).length;

  const finished = orders.filter((order) => order.status === "FINISHED").length;

  const accepted = orders.filter((order) => order.status === "ACCEPTED").length;

  const outForDelivery = orders.filter(
    (order) => order.status === "OUT_FOR_DELIVERY",
  ).length;

  const readyForPickup = orders.filter(
    (order) => order.status === "READY_FOR_PICKUP",
  ).length;

  const canceled = orders.filter((order) => order.status === "CANCELED").length;

  const pendingPayments = orders.filter(
    (order) => order.status === "PENDING" && !isCashPending(order),
  ).length;

  const tabs = [
    { value: "ALL", label: "Todos" },
    { value: "NEW", label: "Novos pedidos" },

    {
      value: "CASH_PENDING",
      label: "Aguardando aceitação",
    },

    {
      value: "PENDING",
      label: "Aguardando pagamento",
    },

    {
      value: "PAYMENT_CONFIRMED",
      label: "Pagamentos confirmados",
    },

    {
      value: "ACCEPTED",
      label: "Aceitos",
    },

    {
      value: "IN_PREPARATION",
      label: "Em preparação",
    },

    {
      value: "OUT_FOR_DELIVERY",
      label: "Saiu para entrega",
    },

    {
      value: "READY_FOR_PICKUP",
      label: "Prontos para retirada",
    },

    {
      value: "FINISHED",
      label: "Finalizados",
    },

    {
      value: "REFUND_PENDING",
      label: "Estornos em verificação",
    },
    {
      value: "CANCELED",
      label: "Cancelados",
    },

    {
      value: "PAYMENT_FAILED",
      label: "Pagamento recusado",
    },
  ];
  return (
    <div className="space-y-6">
      {orderActionDialog}
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            Gerenciamento de pedidos
          </h1>

          <p className="mt-1 text-sm text-gray-500">
            Acompanhe e gerencie os pedidos do restaurante.
          </p>

          <p className="mt-2 text-xs text-green-700">
            ● Monitoramento de novos pedidos a cada 5 segundos
          </p>
        </div>

        <button
          type="button"
          onClick={loadOrders}
          className="flex items-center gap-2 rounded-xl border bg-white px-4 py-3 text-sm font-medium hover:bg-gray-50"
        >
          <RefreshCw size={17} />
          Atualizar
        </button>
      </div>

      {/* Indicadores */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <SummaryCard
          icon={<ShoppingBag size={22} />}
          label="Novos pedidos"
          value={newOrders}
          color="text-green-700 bg-green-50"
        />

        <SummaryCard
          icon={<Clock size={22} />}
          label="Aguardando pagamento"
          value={pendingPayments}
          color="text-orange-700 bg-orange-50"
        />

        <SummaryCard
          icon={<CheckCircle2 size={22} />}
          label="Pedidos aceitos"
          value={accepted}
          color="text-emerald-700 bg-emerald-50"
        />

        <SummaryCard
          icon={<ChefHat size={22} />}
          label="Em preparação"
          value={preparing}
          color="text-amber-700 bg-amber-50"
        />

        <SummaryCard
          icon={<Bike size={22} />}
          label="Saiu para entrega"
          value={outForDelivery}
          color="text-blue-700 bg-blue-50"
        />

        <SummaryCard
          icon={<Package size={22} />}
          label="Prontos para retirada"
          value={readyForPickup}
          color="text-indigo-700 bg-indigo-50"
        />

        <SummaryCard
          icon={<CheckCircle2 size={22} />}
          label="Finalizados"
          value={finished}
          color="text-green-700 bg-green-50"
        />

        <SummaryCard
          icon={<FileText size={22} />}
          label="Cancelados"
          value={canceled}
          color="text-red-700 bg-red-50"
        />
      </div>

      {/* Filtros */}
      <div className="flex gap-2 overflow-x-auto pb-2">
        {tabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            onClick={() => setFilter(tab.value)}
            className={`shrink-0 rounded-xl px-4 py-2 text-sm font-medium ${
              filter === tab.value
                ? "bg-amber-100 text-amber-900"
                : "bg-white text-gray-500 hover:bg-gray-100"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Mensagens de erro */}
      {(error || actionError) && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 p-4 text-sm text-red-700"
        >
          {actionError || error}
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-gray-500">
          Carregando pedidos...
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="rounded-2xl border bg-white py-16 text-center">
          <Package size={42} className="mx-auto mb-3 text-gray-300" />

          <p className="font-semibold text-gray-700">
            Nenhum pedido encontrado
          </p>

          <p className="mt-1 text-sm text-gray-400">
            Os pedidos aparecerão aqui automaticamente.
          </p>
        </div>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {filteredOrders.map((order) => {
            const isDelivery = order.consumptionMethod === "DELIVERY";

            const isCash = order.paymentMethod === "CASH_ON_DELIVERY";

            const whatsappLink = getWhatsAppLink(order);
            const canManualNotify =
              whatsappMode === "manual" &&
              canNotifyManually(order) &&
              Boolean(process.env.NEXT_PUBLIC_APP_URL);

            const subtotal =
              order.orderProducts.reduce(
                (sum, item) =>
                  sum + Math.round(item.price * 100) * item.quantity,
                0,
              ) / 100;

            const canAccept = isNewOrder(order);
            const canStartPreparation = order.status === "ACCEPTED";
            const canDispatch = isDelivery && order.status === "IN_PREPARATION";
            const canReleasePickup =
              order.consumptionMethod === "TAKEAWAY" &&
              order.status === "IN_PREPARATION";
            const canFinish =
              (isDelivery && order.status === "OUT_FOR_DELIVERY") ||
              (order.consumptionMethod === "TAKEAWAY" &&
                order.status === "READY_FOR_PICKUP") ||
              (["DINE_IN", "SCHEDULE_ORDER"].includes(
                order.consumptionMethod,
              ) &&
                order.status === "IN_PREPARATION");
            const canCancel =
              isCash &&
              !order.cashReceivedAt &&
              ["PENDING", "ACCEPTED", "IN_PREPARATION"].includes(order.status);

            const canConfirmCashReceipt =
              isCash &&
              order.paymentIntegration === "OFFLINE" &&
              !order.cashReceivedAt &&
              [
                "OUT_FOR_DELIVERY",
                "READY_FOR_PICKUP",
                "FINISHED",
              ].includes(order.status);

            const streetAddress = [order.deliveryStreet, order.deliveryNumber]
              .filter(Boolean)
              .join(", ");

            const cityState = [order.deliveryCity, order.deliveryState]
              .filter(Boolean)
              .join(" - ");

            const region = [order.deliveryNeighborhood, cityState]
              .filter(Boolean)
              .join(", ");

            return (
              <article
                key={order.id}
                className={`rounded-2xl border bg-white p-5 ${canAccept ? "border-amber-300" : "border-gray-200"}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold">Pedido #{order.id}</h2>
                    <p className="text-xs text-gray-500">
                      {new Date(order.createdAt).toLocaleString("pt-BR", {
                        timeZone: "America/Sao_Paulo",
                      })}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${statusColors[order.status] ?? "bg-gray-100 text-gray-700"}`}
                  >
                    {getStatusLabel(order)}
                  </span>
                </div>
                <div className="mt-4 flex items-center gap-2 text-sm font-medium">
                  {isDelivery ? <Bike size={19} /> : <ShoppingBag size={19} />}
                  {consumptionLabels[order.consumptionMethod] ??
                    order.consumptionMethod}
                </div>
                {order.scheduledAt && (
                  <p className="mt-2 text-sm">
                    Agendado:{" "}
                    {new Date(order.scheduledAt).toLocaleString("pt-BR", {
                      timeZone: "America/Sao_Paulo",
                    })}
                  </p>
                )}
                <div className="mt-4 space-y-2 rounded-xl bg-gray-50 p-4 text-sm">
                  <p className="flex items-center gap-2 font-semibold">
                    <User size={18} /> {order.customerName}
                  </p>
                  <p>CPF: {formatCpf(order.customerCpf)}</p>
                  <p className="flex items-center gap-2">
                    <Phone size={17} /> {formatPhone(order.customerPhone)}
                  </p>
                  {whatsappLink && (
                    <a
                      href={whatsappLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 font-semibold text-green-700"
                    >
                      <MessageCircle size={18} /> Falar pelo WhatsApp
                    </a>
                  )}
                </div>

                {/* Endereço de entrega */}
                {isDelivery && (
                  <div className="mt-5 rounded-xl border border-blue-100 bg-blue-50 p-4">
                    <div className="mb-3 flex items-center gap-2">
                      <MapPin size={19} className="text-blue-700" />

                      <h3 className="font-semibold text-blue-900">
                        Endereço de entrega
                      </h3>
                    </div>

                    <div className="space-y-1 break-words text-sm text-gray-700">
                      {streetAddress ? (
                        <>
                          <p className="font-medium">{streetAddress}</p>

                          {region && <p>{region}</p>}
                        </>
                      ) : (
                        <p>
                          {order.deliveryAddress ?? "Endereço não informado"}
                        </p>
                      )}

                      {order.deliveryZipCode && (
                        <p>CEP: {order.deliveryZipCode}</p>
                      )}

                      {order.deliveryComplement && (
                        <p>
                          <strong>Complemento:</strong>{" "}
                          {order.deliveryComplement}
                        </p>
                      )}

                      {order.deliveryReference && (
                        <p>
                          <strong>Referência:</strong> {order.deliveryReference}
                        </p>
                      )}
                    </div>

                    {order.deliveryDistanceKm !== null && (
                      <p className="mt-3 text-xs font-medium text-blue-700">
                        {order.deliveryPricingMethod === "BY_DISTANCE"
                          ? "Distância calculada"
                          : "Distância registrada"}
                        :{" "}
                        {order.deliveryDistanceKm.toLocaleString("pt-BR", {
                          maximumFractionDigits: 2,
                        })}{" "}
                        km
                      </p>
                    )}

                    {order.deliveryPricingMethod && (
                      <p className="mt-1 text-xs text-blue-700">
                        Frete:{" "}
                        {pricingLabels[order.deliveryPricingMethod] ??
                          order.deliveryPricingMethod}
                      </p>
                    )}
                  </div>
                )}

                {/* Observações */}
                {order.observations && (
                  <div className="mt-4 rounded-xl border border-amber-100 bg-amber-50 p-4">
                    <div className="mb-2 flex items-center gap-2 text-amber-800">
                      <FileText size={17} />

                      <h3 className="text-sm font-semibold">
                        Observações do cliente
                      </h3>
                    </div>

                    <p className="whitespace-pre-wrap break-words text-sm text-gray-700">
                      {order.observations}
                    </p>
                  </div>
                )}

                {/* Produtos */}
                <div className="my-5 border-t pt-4">
                  <h3 className="mb-4 font-semibold text-gray-800">
                    Produtos do pedido
                  </h3>

                  <div className="space-y-3">
                    {order.orderProducts.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-3 text-sm"
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <span className="shrink-0 rounded-md bg-gray-100 px-2 py-1 text-xs font-bold text-gray-700">
                            {item.quantity}x
                          </span>

                          <span className="break-words text-gray-700">
                            {item.product.name}
                          </span>
                        </div>

                        <span className="shrink-0 font-medium">
                          {currency(
                            (Math.round(item.price * 100) * item.quantity) /
                              100,
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Valores */}
                <div className="space-y-3 border-t pt-4">
                  <div className="flex justify-between text-sm text-gray-600">
                    <span>Subtotal dos produtos</span>
                    <span>{currency(subtotal)}</span>
                  </div>

                  {isDelivery && (
                    <div className="flex justify-between text-sm text-gray-600">
                      <span>Taxa de entrega</span>

                      <span>
                        {order.deliveryFee === 0
                          ? "Grátis"
                          : currency(order.deliveryFee)}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between border-t pt-3">
                    <span className="font-semibold">Total do pedido</span>

                    <span className="text-xl font-bold text-amber-800">
                      {currency(order.total)}
                    </span>
                  </div>
                </div>

                {/* Pagamento */}
                <div className="mt-4 rounded-xl bg-gray-50 p-3">
                  <div className="flex items-center gap-2 text-sm font-medium text-gray-700">
                    {isCash ? <Banknote size={19} /> : <CreditCard size={19} />}

                    {getPaymentLabel(order)}
                  </div>

                  {isCash && (
                    <div className="mt-3 space-y-3">
                      {order.cashReceivedAt ? (
                        <div className="rounded-lg bg-green-100 p-3 text-sm text-green-800">
                          <p className="flex items-center gap-2 font-semibold">
                            <CheckCircle2 size={17} />
                            Recebimento confirmado
                          </p>

                          <p className="mt-1 font-semibold">
                            {currency(order.total)}
                          </p>

                          <p className="mt-1 text-xs">
                            {new Date(order.cashReceivedAt).toLocaleString(
                              "pt-BR",
                              { timeZone: "America/Sao_Paulo" },
                            )}
                          </p>
                        </div>
                      ) : (
                        <p className="text-xs font-medium text-amber-700">
                          {order.status === "CANCELED"
                            ? "Pedido cancelado."
                            : order.paymentIntegration !== "OFFLINE"
                              ? "Recebimento não registrado nesta integração."
                              : "Aguardando confirmação do recebimento em dinheiro."}
                        </p>
                      )}

                      {canConfirmCashReceipt && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() => confirmCashReceipt(order)}
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-4 py-3 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                        >
                          <Banknote size={19} />

                          {updating === order.id
                            ? "Atualizando..."
                            : `Confirmar recebimento de ${currency(order.total)}`}
                        </button>
                      )}
                    </div>
                  )}

                  {!isCash && order.status === "PENDING" && (
                    <p className="mt-2 text-xs text-amber-700">
                      Aguardando confirmação do pagamento.
                    </p>
                  )}

                  {!isCash && order.status === "PAYMENT_CONFIRMED" && (
                    <p className="mt-2 text-xs font-semibold text-green-700">
                      Pagamento confirmado
                    </p>
                  )}

                  {order.status === "PAYMENT_FAILED" && (
                    <p className="mt-2 text-xs text-red-700">
                      Pagamento recusado.
                    </p>
                  )}
                </div>

                <div className="mt-4 space-y-2 rounded-xl border bg-gray-50 p-4">
                  <h3 className="text-sm font-semibold">Histórico do pedido</h3>
                  {[
                    { label: "Pedido recebido", date: order.createdAt },
                    { label: "Pedido aceito", date: order.acceptedAt },
                    {
                      label: "Início da preparação",
                      date: order.preparationAt,
                    },
                    {
                      label: "Saiu para entrega",
                      date: order.outForDeliveryAt,
                    },
                    {
                      label: "Pronto para retirada",
                      date: order.readyForPickupAt,
                    },
                    {
                      label: "Recebimento em dinheiro",
                      date: order.cashReceivedAt,
                    },
                    { label: "Pedido finalizado", date: order.finishedAt },
                    { label: "Pedido cancelado", date: order.canceledAt },
                  ].map((step) =>
                    step.date ? (
                      <div
                        key={step.label}
                        className="flex flex-wrap justify-between gap-2 text-xs"
                      >
                        <span>{step.label}</span>
                        <span>
                          {new Date(step.date).toLocaleString("pt-BR", {
                            timeZone: "America/Sao_Paulo",
                          })}
                        </span>
                      </div>
                    ) : null,
                  )}
                </div>

                {/* Notificações pelo WhatsApp */}

                {/* Notificações pelo WhatsApp */}

                {whatsappMode === "manual" ? (
                  <ManualWhatsappNotifications
                    order={order}
                    busy={updating !== null}
                  />
                ) : (
                  <WhatsappNotifications
                    orderId={order.id}
                    orderStatus={order.status}
                    authorized={order.customerWhatsappOptIn}
                    authorizedAt={order.customerWhatsappOptInAt}
                    enabled={whatsappEnabled}
                    notifications={order.whatsappNotifications ?? []}
                    busy={updating !== null}
                    onRetry={retryWhatsappNotification}
                  />
                )}

                {/* Ações */}
                <div className="mt-5 space-y-3">
                  {canManualNotify && (
                    <>
                      {canAccept && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() =>
                            updateStatus(order.id, "ACCEPTED", undefined, true)
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-sm font-semibold text-white hover:bg-[#075e54] disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Aceitar e notificar cliente
                        </button>
                      )}

                      {canStartPreparation && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() =>
                            updateStatus(
                              order.id,
                              "IN_PREPARATION",
                              undefined,
                              true,
                            )
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-sm font-semibold text-white hover:bg-[#075e54] disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Iniciar preparação e notificar
                        </button>
                      )}

                      {canDispatch && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() =>
                            updateStatus(
                              order.id,
                              "OUT_FOR_DELIVERY",
                              undefined,
                              true,
                            )
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-sm font-semibold text-white hover:bg-[#075e54] disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Despachar e notificar cliente
                        </button>
                      )}

                      {canReleasePickup && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() =>
                            updateStatus(
                              order.id,
                              "READY_FOR_PICKUP",
                              undefined,
                              true,
                            )
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-sm font-semibold text-white hover:bg-[#075e54] disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Liberar retirada e notificar
                        </button>
                      )}

                      {canFinish && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() =>
                            updateStatus(order.id, "FINISHED", undefined, true)
                          }
                          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#128c7e] px-4 py-3 text-sm font-semibold text-white hover:bg-[#075e54] disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Finalizar e notificar cliente
                        </button>
                      )}

                      {canCancel && (
                        <button
                          type="button"
                          disabled={updating !== null}
                          onClick={() => cancelOrder(order, true)}
                          className="flex w-full items-center justify-center gap-2 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <MessageCircle size={19} />
                          Cancelar e notificar cliente
                        </button>
                      )}
                    </>
                  )}
                  {canAccept && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => updateStatus(order.id, "ACCEPTED")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-4 py-3 font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                    >
                      <CheckCircle2 size={19} />

                      {updating === order.id
                        ? "Atualizando..."
                        : "Aceitar pedido"}
                    </button>
                  )}

                  {canStartPreparation && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => updateStatus(order.id, "IN_PREPARATION")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-700 px-4 py-3 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                    >
                      <ChefHat size={19} />

                      {updating === order.id
                        ? "Atualizando..."
                        : "Iniciar preparação"}
                    </button>
                  )}

                  {canDispatch && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => updateStatus(order.id, "OUT_FOR_DELIVERY")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      <Bike size={19} />

                      {updating === order.id
                        ? "Atualizando..."
                        : "Despachar para entrega"}
                    </button>
                  )}

                  {canReleasePickup && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => updateStatus(order.id, "READY_FOR_PICKUP")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-700 px-4 py-3 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
                    >
                      <ShoppingBag size={19} />

                      {updating === order.id
                        ? "Atualizando..."
                        : "Liberar para retirada"}
                    </button>
                  )}

                  {canFinish && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => updateStatus(order.id, "FINISHED")}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 px-4 py-3 font-semibold text-white hover:bg-green-800 disabled:opacity-50"
                    >
                      <CheckCircle2 size={19} />

                      {updating === order.id
                        ? "Atualizando..."
                        : order.consumptionMethod === "DELIVERY"
                          ? "Confirmar entrega"
                          : order.consumptionMethod === "TAKEAWAY"
                            ? "Confirmar retirada"
                            : "Finalizar pedido"}
                    </button>
                  )}

                  {canCancel && (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => cancelOrder(order)}
                      className="w-full rounded-xl border border-red-200 px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Cancelar pedido
                    </button>
                  )}

                  {order.status === "FINISHED" && (
                    <div className="flex items-center justify-center gap-2 rounded-xl bg-green-50 p-3 text-sm font-semibold text-green-700">
                      <CheckCircle2 size={18} />

                      {order.consumptionMethod === "DELIVERY"
                        ? "Pedido entregue"
                        : order.consumptionMethod === "TAKEAWAY"
                          ? "Pedido retirado"
                          : "Pedido finalizado"}
                    </div>
                  )}

                  {(order.paymentIntegration === "CHECKOUT_TRANSPARENT" ||
                    (process.env.NODE_ENV === "development" &&
                      order.paymentIntegration === "CHECKOUT_TRANSPARENT_SPLIT")) &&
                    order.paymentMethod === "PIX" &&
                    ["PENDING", "PAYMENT_FAILED"].includes(order.status) && (
                      <button
                        type="button"
                        disabled={updating !== null}
                        onClick={() => void cancelUnpaidPix(order)}
                        className="w-full rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
                      >
                        Cancelar Pix não pago
                      </button>
                    )}

                  {order.status === "REFUND_PENDING" ? (
                    <div className="space-y-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
                      <p className="font-semibold">Estorno em verificação</p>
                      <p>O pedido está bloqueado. Aguarde a confirmação do Mercado Pago antes de realizar outra devolução.</p>
                      <button
                        type="button"
                        disabled={updating !== null}
                        onClick={() => void refundOrder(order)}
                        className="w-full rounded-xl border border-amber-300 bg-white px-4 py-3 font-semibold disabled:opacity-50"
                      >
                        Consultar estorno
                      </button>
                    </div>
                  ) : (order.paymentIntegration === "CHECKOUT_TRANSPARENT" ||
                    (process.env.NODE_ENV === "development" &&
                      order.paymentIntegration === "CHECKOUT_TRANSPARENT_SPLIT")) &&
                    (order.paymentMethod === "PIX" || order.paymentMethod === "CARD") &&
                    ["PAYMENT_CONFIRMED", "ACCEPTED", "IN_PREPARATION"].includes(order.status) ? (
                    <button
                      type="button"
                      disabled={updating !== null}
                      onClick={() => void refundOrder(order)}
                      className="w-full rounded-xl bg-red-700 px-4 py-3 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                    >
                      Cancelar e estornar pagamento
                    </button>
                  ) : null}

                  {order.status === "CANCELED" && (
                    <div className="space-y-2 rounded-xl bg-red-50 p-4 text-sm text-red-700">
                      <p className="font-semibold">Pedido cancelado</p>

                      {order.cancelReason && (
                        <p className="break-words">
                          Motivo: {order.cancelReason}
                        </p>
                      )}

                      {order.canceledAt && (
                        <p className="text-xs">
                          {new Date(order.canceledAt).toLocaleString("pt-BR", {
                            timeZone: "America/Sao_Paulo",
                          })}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SummaryCard({
  icon,
  label,
  value,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  color: string;
}) {
  return (
    <div className="rounded-2xl border bg-white p-5">
      <div
        className={`mb-3 flex h-11 w-11 items-center justify-center rounded-xl ${color}`}
      >
        {icon}
      </div>

      <p className="text-sm text-gray-500">{label}</p>

      <p className="mt-1 text-2xl font-bold text-gray-900">{value}</p>
    </div>
  );
}
