// Dias inteiros no fuso do estabelecimento, independentemente do fuso do servidor.
export const RESTAURANT_TIME_ZONE = "America/Sao_Paulo";

export const WEEKDAYS = [
  "Domingo",
  "Segunda",
  "Terça",
  "Quarta",
  "Quinta",
  "Sexta",
  "Sábado",
] as const;

const shortWeekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekdayFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: RESTAURANT_TIME_ZONE,
  weekday: "short",
});

export interface RestaurantAvailabilitySettings {
  ordersPaused: boolean;
  closedWeekdays: number[];
}

export type RestaurantAvailability = {
  acceptingOrders: boolean;
  reason: "OPEN" | "PAUSED" | "WEEKLY_CLOSURE" | "UNAVAILABLE";
  message: string;
};

function validClosedWeekdays(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length > 7) return false;
  for (const day of value) {
    if (!Number.isInteger(day) || day < 0 || day > 6) return false;
  }
  return new Set(value).size === value.length;
}

export function getRestaurantAvailability(
  settings: RestaurantAvailabilitySettings,
  now: Date,
  ordersEnabled = true,
): RestaurantAvailability {
  if (
    !ordersEnabled ||
    typeof settings.ordersPaused !== "boolean" ||
    !validClosedWeekdays(settings.closedWeekdays) ||
    !Number.isFinite(now.getTime())
  ) {
    return {
      acceptingOrders: false,
      reason: "UNAVAILABLE",
      message: "Pedidos temporariamente indisponíveis.",
    };
  }

  if (settings.ordersPaused) {
    return {
      acceptingOrders: false,
      reason: "PAUSED",
      message: "Estamos com os pedidos pausados no momento. Volte mais tarde!",
    };
  }

  const day = shortWeekdays.indexOf(weekdayFormatter.format(now));

  if (day < 0) {
    return {
      acceptingOrders: false,
      reason: "UNAVAILABLE",
      message: "Pedidos temporariamente indisponíveis.",
    };
  }

  if (settings.closedWeekdays.includes(day)) {
    return {
      acceptingOrders: false,
      reason: "WEEKLY_CLOSURE",
      message: "Hoje é nosso dia de folga. Volte em breve!",
    };
  }

  return {
    acceptingOrders: true,
    reason: "OPEN",
    message: "Aceitando novos pedidos",
  };
}

export type RestaurantAvailabilityUpdate =
  | { ordersPaused: boolean }
  | { closedWeekdays: number[] };

// Cada alteração é independente: pausar não sobrescreve os dias de folga.
export function parseRestaurantAvailabilityUpdate(
  value: unknown,
): RestaurantAvailabilityUpdate | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const keys = Object.keys(value);
  if (keys.length !== 1) return null;

  const input = value as Record<string, unknown>;
  if (keys[0] === "ordersPaused" && typeof input.ordersPaused === "boolean") {
    return { ordersPaused: input.ordersPaused };
  }

  if (keys[0] === "closedWeekdays" && validClosedWeekdays(input.closedWeekdays)) {
    return { closedWeekdays: [...input.closedWeekdays].sort((a, b) => a - b) };
  }

  return null;
}
