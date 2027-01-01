"use client";

import { CalendarDays, Pause, Play } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import {
  parseRestaurantAvailabilityUpdate,
  type RestaurantAvailability,
  type RestaurantAvailabilitySettings,
  type RestaurantAvailabilityUpdate,
  WEEKDAYS,
} from "@/lib/restaurant-availability";

interface Props {
  initialSettings: RestaurantAvailabilitySettings;
  initialAvailability: RestaurantAvailability;
  ordersEnabled: boolean;
}

export default function RestaurantAvailabilityCard({
  initialSettings,
  initialAvailability,
  ordersEnabled,
}: Props) {
  const [settings, setSettings] = useState(initialSettings);
  const [availability, setAvailability] = useState(initialAvailability);
  const [days, setDays] = useState([...initialSettings.closedWeekdays].sort((a, b) => a - b));
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const locked = useRef(false);

  const daysChanged = days.join(",") !== [...settings.closedWeekdays].sort((a, b) => a - b).join(",");
  const { acceptingOrders } = availability;

  async function save(update: RestaurantAvailabilityUpdate) {
    if (locked.current || uncertain) return;
    locked.current = true;
    setSaving(true);

    try {
      const response = await fetch("/api/admin/funcionamento", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });

      const data = await response.json();
      if (!response.ok) throw new Error("Alteração não confirmada.");

      // Confere o formato antes de atualizar o estado exibido.
      const pause = parseRestaurantAvailabilityUpdate({ ordersPaused: data.settings?.ordersPaused });
      const schedule = parseRestaurantAvailabilityUpdate({ closedWeekdays: data.settings?.closedWeekdays });
      if (!pause || !("ordersPaused" in pause) || !schedule || !("closedWeekdays" in schedule)) {
        throw new Error("Resposta inválida.");
      }

      const next = { ...pause, ...schedule };
      const updatedAvailability = data.availability as RestaurantAvailability | undefined;
      if (
        !updatedAvailability ||
        typeof updatedAvailability.acceptingOrders !== "boolean" ||
        !["OPEN", "PAUSED", "WEEKLY_CLOSURE", "UNAVAILABLE"].includes(updatedAvailability.reason) ||
        updatedAvailability.acceptingOrders !== (updatedAvailability.reason === "OPEN") ||
        typeof updatedAvailability.message !== "string"
      ) {
        throw new Error("Resposta inválida.");
      }

      setSettings(next);
      setAvailability(updatedAvailability);

      if ("closedWeekdays" in update) setDays(next.closedWeekdays);

      toast.success("Funcionamento atualizado.");
    } catch {
      setUncertain(true);
      toast.error("Não foi possível confirmar a alteração. Recarregue o painel.");
    } finally {
      setSaving(false);
      locked.current = false;
    }
  }

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-bold text-gray-900">Funcionamento do cardápio</h3>
            <span
              role="status"
              className={`rounded-full px-3 py-1 text-xs font-semibold ${acceptingOrders ? "bg-emerald-50 text-emerald-800" : "bg-amber-100 text-amber-900"}`}
            >
              {uncertain ? "Verifique o status" : settings.ordersPaused ? "Pausado" : acceptingOrders ? "Liberado" : availability.reason === "WEEKLY_CLOSURE" ? "Dia de folga" : "Indisponível"}
            </span>
          </div>
          <p className="text-sm text-gray-500">
            Pause novos pedidos sem esconder o cardápio nem interromper os pedidos já registrados.
          </p>
          {!ordersEnabled && (
            <p className="mt-2 text-xs text-amber-800">
              O recebimento de pedidos também está desativado na configuração geral do sistema.
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={saving || uncertain}
          onClick={() => void save({ ordersPaused: !settings.ordersPaused })}
          className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 ${settings.ordersPaused ? "bg-emerald-700 hover:bg-emerald-800" : "bg-amber-800 hover:bg-amber-900"}`}
        >
          {settings.ordersPaused ? <Play size={17} /> : <Pause size={17} />}
          {saving ? "Salvando..." : settings.ordersPaused ? "Retomar cardápio" : "Pausar cardápio"}
        </button>
      </div>

      <fieldset disabled={saving || uncertain} className="mt-5 border-t border-gray-100 pt-5">
        <legend className="sr-only">Dias de folga semanais</legend>
        <h4 className="flex items-center gap-2 text-sm font-semibold text-gray-800">
          <CalendarDays size={18} className="text-amber-800" />
          Dias de folga semanais
        </h4>
        <p className="mb-3 mt-1 text-xs text-gray-500">
          Marque os dias inteiros em que não haverá atendimento (horário de Brasília). A pausa manual continua valendo até ser retirada.
        </p>
        <div className="flex flex-wrap gap-2">
          {WEEKDAYS.map((day, index) => (
            <label
              key={day}
              className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${days.includes(index) ? "border-amber-300 bg-amber-50 text-amber-900" : "border-gray-200 text-gray-600"}`}
            >
              <input
                type="checkbox"
                checked={days.includes(index)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setDays((current) =>
                    (checked ? [...current, index] : current.filter((item) => item !== index)).sort((a, b) => a - b),
                  );
                }}
                className="h-4 w-4 accent-amber-700"
              />
              {day}
            </label>
          ))}
        </div>
        <button
          type="button"
          disabled={!daysChanged || saving || uncertain}
          onClick={() => void save({ closedWeekdays: days })}
          className="mt-4 rounded-xl border border-amber-800 px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-50 disabled:opacity-50"
        >
          Salvar dias de folga
        </button>
      </fieldset>

      {uncertain && (
        <div className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          O estado atual não foi confirmado.
          <button type="button" className="ml-2 font-semibold underline" onClick={() => window.location.reload()}>
            Recarregar painel
          </button>
        </div>
      )}
    </section>
  );
}
