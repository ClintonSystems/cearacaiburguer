import assert from "node:assert/strict";
import test from "node:test";

import {
  getRestaurantAvailability,
  parseRestaurantAvailabilityUpdate,
} from "../../src/lib/restaurant-availability";

const active = { ordersPaused: false, closedWeekdays: [] as number[] };

// Segunda-feira, meio-dia em Belo Horizonte.
const monday = new Date("2027-01-04T15:00:00.000Z");

test("restaurante liberado sem dias de folga mantém o fluxo existente", () => {
  assert.equal(getRestaurantAvailability(active, monday).reason, "OPEN");
});

test("pausa manual bloqueia novo pedido em qualquer dia", () => {
  const result = getRestaurantAvailability({ ...active, ordersPaused: true }, monday);
  assert.equal(result.acceptingOrders, false);
  assert.equal(result.reason, "PAUSED");
});

test("folga de segunda bloqueia pedido", () => {
  const result = getRestaurantAvailability({ ...active, closedWeekdays: [1] }, monday);
  assert.equal(result.acceptingOrders, false);
  assert.equal(result.reason, "WEEKLY_CLOSURE");
});

test("dia seguinte à folga libera pedidos automaticamente", () => {
  const tuesday = new Date("2027-01-05T15:00:00.000Z");
  assert.equal(getRestaurantAvailability({ ...active, closedWeekdays: [1] }, tuesday).acceptingOrders, true);
});

test("retomar pausa manual não ignora folga cadastrada", () => {
  assert.equal(getRestaurantAvailability({ ...active, closedWeekdays: [1] }, monday).reason, "WEEKLY_CLOSURE");
});

test("pausa manual permanece mesmo após fim da folga", () => {
  const tuesday = new Date("2027-01-05T15:00:00.000Z");
  assert.equal(getRestaurantAvailability({ ordersPaused: true, closedWeekdays: [1] }, tuesday).reason, "PAUSED");
});

test("virada de domingo para segunda usa horário de São Paulo", () => {
  const settings = { ...active, closedWeekdays: [1] };
  assert.equal(getRestaurantAvailability(settings, new Date("2027-01-04T02:59:59Z")).reason, "OPEN");
  assert.equal(getRestaurantAvailability(settings, new Date("2027-01-04T03:00:00Z")).reason, "WEEKLY_CLOSURE");
});

test("abertura depois da folga ocorre à meia-noite local, não UTC", () => {
  const settings = { ...active, closedWeekdays: [1] };
  assert.equal(getRestaurantAvailability(settings, new Date("2027-01-05T02:59:59Z")).reason, "WEEKLY_CLOSURE");
  assert.equal(getRestaurantAvailability(settings, new Date("2027-01-05T03:00:00Z")).reason, "OPEN");
});

test("economia de flags: cardápio liberado nunca contorna bloqueio global", () => {
  assert.equal(getRestaurantAvailability(active, monday, false).reason, "UNAVAILABLE");
});

test("configuração de funcionamento inválida falha fechada", () => {
  assert.equal(getRestaurantAvailability({ ...active, closedWeekdays: [7] }, monday).reason, "UNAVAILABLE");
  assert.equal(getRestaurantAvailability({ ...active, closedWeekdays: [1, 1] }, monday).reason, "UNAVAILABLE");
  assert.equal(getRestaurantAvailability(active, new Date("invalid")).reason, "UNAVAILABLE");
});

test("aceita pausa e retomada independentes", () => {
  assert.deepEqual(parseRestaurantAvailabilityUpdate({ ordersPaused: true }), { ordersPaused: true });
  assert.deepEqual(parseRestaurantAvailabilityUpdate({ ordersPaused: false }), { ordersPaused: false });
});

test("aceita folgas vazias ou múltiplas e normaliza a ordem", () => {
  assert.deepEqual(parseRestaurantAvailabilityUpdate({ closedWeekdays: [] }), { closedWeekdays: [] });
  assert.deepEqual(parseRestaurantAvailabilityUpdate({ closedWeekdays: [6, 1, 0] }), { closedWeekdays: [0, 1, 6] });
});

test("rejeita campos extras e alterações de configuração financeira", () => {
  for (const input of [
    {},
    null,
    [],
    { ordersPaused: true, closedWeekdays: [1] },
    { ordersPaused: true, commissionRateBps: 1500 },
    { restaurantId: "another" },
    { ordersPaused: "true" },
    { ordersPaused: 1 },
  ]) assert.equal(parseRestaurantAvailabilityUpdate(input), null);
});

test("rejeita dias inválidos, duplicados e valores não inteiros", () => {
  for (const days of [null, "1", ["1"], [-1], [7], [1.5], [1, 1], [NaN], Array(1)]) {
    assert.equal(parseRestaurantAvailabilityUpdate({ closedWeekdays: days }), null);
  }
});
