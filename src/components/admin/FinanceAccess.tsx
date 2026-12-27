"use client";

import { LockKeyhole, LogOut } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";

export function FinanceLoginForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const lock = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !password) return;
    lock.current = true;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/gestao-financeira/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível entrar.");
      window.location.replace("/gestao-financeira");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível entrar.");
    } finally {
      setPassword("");
      lock.current = false;
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-100 p-4 text-gray-900">
      <section className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-7 shadow-sm sm:p-9">
        <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-100 text-amber-900">
          <LockKeyhole size={24} />
        </div>
        <h1 className="text-2xl font-bold">Gestão financeira</h1>
        <p className="mt-2 text-sm text-gray-500">Ceará Açaí Burguer — acesso exclusivo do responsável financeiro.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block space-y-2 text-sm font-semibold">
            <span>Senha financeira</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              maxLength={256}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={loading}
              className="block w-full rounded-xl border border-gray-200 px-4 py-3 outline-none focus:border-amber-600"
            />
          </label>
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
          <button type="submit" disabled={loading || !password} className="w-full rounded-xl bg-gray-900 px-4 py-3 font-semibold text-white hover:bg-gray-800 disabled:opacity-50">
            {loading ? "Entrando..." : "Entrar"}
          </button>
        </form>
      </section>
    </main>
  );
}

export function FinanceLogoutButton() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function logout() {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/gestao-financeira/logout", { method: "POST" });
      if (!response.ok) throw new Error("Não foi possível sair.");
      window.location.replace("/gestao-financeira/login");
    } catch {
      setError("Não foi possível sair. Tente novamente.");
      setLoading(false);
    }
  }
  return (
    <div className="text-right">
      <button type="button" onClick={logout} disabled={loading} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50">
        <LogOut size={18} />
        {loading ? "Saindo..." : "Sair"}
      </button>
      {error && <p role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}
