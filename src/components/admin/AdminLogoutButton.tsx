"use client";

import { LogOut } from "lucide-react";
import { useRef, useState } from "react";

export default function AdminLogoutButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);

  async function logout() {
    if (lock.current) return;
    lock.current = true;
    setLoading(true);
    setError("");

    try {
      const response = await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const data = await response.json().catch(() => null);

      if (!response.ok || data?.success !== true) {
        throw new Error("Não foi possível confirmar a saída.");
      }

      // Navegação completa: descarta o estado local do painel.
      window.location.replace("/admin-login");
    } catch {
      setError("Não foi possível confirmar a saída. Tente novamente.");
      lock.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="mt-2 border-t border-gray-100 pt-3">
      <button
        type="button"
        onClick={() => void logout()}
        disabled={loading}
        className="flex min-h-11 w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium text-red-700 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-wait disabled:opacity-60"
      >
        <LogOut size={19} strokeWidth={1.9} className="shrink-0" />
        <span>{loading ? "Saindo..." : "Sair do painel"}</span>
      </button>
      {error && (
        <p role="alert" className="px-4 py-2 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
