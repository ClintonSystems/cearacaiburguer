export interface ManualWhatsappOrder {
  id: number;
  status: string;

  customerName: string;
  customerPhone: string | null;

  customerWhatsappOptIn: boolean;
  customerWhatsappOptInAt: string | null;

  total: number;
  deliveryFee: number;

  consumptionMethod: string;
  paymentMethod: string | null;

  deliveryAddress: string | null;
  observations: string | null;
  cancelReason: string | null;

  accessToken: string;

  restaurant: {
    name: string;
    slug: string;
    deliveryAddress: string;
  };

  orderProducts: {
    quantity: number;
    price: number;

    product: {
      name: string;
    };
  }[];
}

const EMOJI = {
  coffee: "\u2615",
  check: "\u2705",
  clipboard: "\u{1F4CB}",
  payment: "\u{1F4B3}",
  package: "\u{1F4E6}",
  location: "\u{1F4CD}",
  notes: "\u{1F4DD}",
  link: "\u{1F517}",
  chef: "\u{1F468}\u200D\u{1F373}",
  delivery: "\u{1F6F5}",
  pickup: "\u{1F6CD}\uFE0F",
  canceled: "\u274C",
} as const;

function currency(value: number) {
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function normalizePhone(phone: string | null) {
  if (!phone) return null;

  let digits = phone.replace(/\D/g, "");

  if (digits.length === 11) {
    digits = `55${digits}`;
  }

  if (!/^55[1-9]{2}9\d{8}$/.test(digits)) {
    return null;
  }

  return digits;
}

function getPaymentLabel(order: ManualWhatsappOrder) {
  switch (order.paymentMethod) {
    case "PIX":
      return "Pix";

    case "CARD":
      return "Cartão";

    case "CASH_ON_DELIVERY":
      return order.consumptionMethod === "DELIVERY"
        ? "Dinheiro na entrega"
        : "Dinheiro na retirada";

    default:
      return "Não informado";
  }
}

export function canNotifyManually(order: ManualWhatsappOrder) {
  return (
    order.customerWhatsappOptIn &&
    Boolean(order.customerWhatsappOptInAt) &&
    Boolean(normalizePhone(order.customerPhone)) &&
    ["DELIVERY", "TAKEAWAY"].includes(order.consumptionMethod)
  );
}

export function buildManualWhatsappMessage(
  order: ManualWhatsappOrder,
  status: string,
  appUrl: string,
) {
  if (!canNotifyManually(order)) {
    return null;
  }

  const firstName = order.customerName.trim().split(/\s+/)[0] || "Cliente";

  const restaurantName = order.restaurant.name;

  const isDelivery = order.consumptionMethod === "DELIVERY";

  const trackingUrl =
    `${appUrl.replace(/\/+$/, "")}/` +
    `${encodeURIComponent(order.restaurant.slug)}/orders/` +
    encodeURIComponent(order.accessToken);

  const tracking = `🔗 *Acompanhe seu pedido:*\n${trackingUrl}`;

  const signature = `Equipe ${restaurantName} ${EMOJI.coffee}`;

  switch (status) {
    case "ACCEPTED": {
      const products = order.orderProducts
        .map((item) => {
          const total = (Math.round(item.price * 100) * item.quantity) / 100;

          return (
            `${item.quantity}x ${item.product.name}` + ` — ${currency(total)}`
          );
        })
        .join("\n");

      const subtotal =
        (Math.round(order.total * 100) - Math.round(order.deliveryFee * 100)) /
        100;

      const address = isDelivery
        ? order.deliveryAddress || "Não informado"
        : order.restaurant.deliveryAddress;

      return [
        `${EMOJI.coffee} *${restaurantName.toUpperCase()}*`,
        "",
        `Olá, ${firstName}! Tudo bem?`,
        "",
        `${EMOJI.check} Seu pedido *#${order.id}* foi aceito!`,
        "",
        "📋 *Resumo do pedido*",
        products,
        "",
        `Subtotal: ${currency(subtotal)}`,
        ...(isDelivery
          ? [`Taxa de entrega: ${currency(order.deliveryFee)}`]
          : []),
        `*Total: ${currency(order.total)}*`,
        "",
        `💳 Pagamento: ${getPaymentLabel(order)}`,
        `📦 Modalidade: ${isDelivery ? "Entrega" : "Retirada"}`,
        `📍 Endereço: ${address}`,
        "",
        `📝 Observações: ${order.observations || "Nenhuma"}`,
        "",
        tracking,
        "",
        signature,
      ].join("\n");
    }

    case "IN_PREPARATION":
      return [
        "👨‍🍳 *Pedido em preparação*",
        "",
        `Olá, ${firstName}!`,
        "",
        `Seu pedido *#${order.id}* está sendo preparado pela nossa equipe.`,
        "",
        tracking,
        "",
        signature,
      ].join("\n");

    case "OUT_FOR_DELIVERY":
      if (!isDelivery) return null;

      return [
        "🛵 *Seu pedido saiu para entrega!*",
        "",
        `Olá, ${firstName}!`,
        "",
        `Seu pedido *#${order.id}* está a caminho.`,
        "",
        tracking,
        "",
        "Obrigado pela preferência!",
        signature,
      ].join("\n");

    case "READY_FOR_PICKUP":
      if (isDelivery) return null;

      return [
        "🛍️ *Seu pedido está pronto!*",
        "",
        `Olá, ${firstName}!`,
        "",
        `Seu pedido *#${order.id}* já está disponível para retirada.`,
        "",
        "📍 *Endereço para retirada:*",
        order.restaurant.deliveryAddress,
        "",
        tracking,
        "",
        signature,
      ].join("\n");

    case "FINISHED":
      return [
        isDelivery ? "✅ *Pedido entregue!*" : "✅ *Pedido retirado!*",
        "",
        `Olá, ${firstName}!`,
        "",
        `Seu pedido *#${order.id}* foi finalizado.`,
        "",
        "Esperamos que tenha gostado da sua experiência conosco!",
        "",
        "⭐ *Sua opinião é muito importante para nós!*",
        "",
        "Conte como foi sua experiência respondendo a esta mensagem.",
        "",
        "",
        "Agradecemos pela preferência e esperamos vê-lo novamente!",
        "",
        signature,
      ].join("\n");

    case "CANCELED":
      return [
        "❌ *Pedido cancelado*",
        "",
        `Olá, ${firstName}!`,
        "",
        `Infelizmente, seu pedido *#${order.id}* foi cancelado.`,
        "",
        "*Motivo do cancelamento:*",
        order.cancelReason?.trim() || "Entre em contato com nosso atendimento.",
        "",
        "Pedimos desculpas pelo transtorno.",
        "",
        tracking,
        "",
        signature,
      ].join("\n");

    default:
      return null;
  }
}

export function getManualWhatsappLink(
  order: ManualWhatsappOrder,
  status: string,
  appUrl: string,
) {
  const phone = normalizePhone(order.customerPhone);

  if (!phone) return null;

  const message = buildManualWhatsappMessage(order, status, appUrl);

  if (!message) return null;

  return `https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(message)}`;
}
