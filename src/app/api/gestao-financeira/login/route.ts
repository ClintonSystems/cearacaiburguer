import { NextResponse } from "next/server";

import { validateFinanceOrigin } from "@/lib/finance-api";
import { verifyFinancePassword } from "@/lib/finance-auth";
import { createFinanceToken, setFinanceSession } from "@/lib/finance-session";

export const runtime = "nodejs";

let windowStart = 0;
let attempts = 0;
const WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 10;

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status, headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  if (!validateFinanceOrigin(request)) {
    return reply({ error: "Origem da requisição inválida." }, 403);
  }
  const now = Date.now();
  if (now - windowStart >= WINDOW_MS) {
    windowStart = now;
    attempts = 0;
  }
  if (attempts >= MAX_ATTEMPTS) {
    return reply({ error: "Aguarde um minuto para tentar novamente." }, 429);
  }
  attempts++;
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.password !== "string" || !verifyFinancePassword(body.password)) {
      return reply({ error: "Credenciais inválidas." }, 401);
    }
    await setFinanceSession(createFinanceToken());
    attempts = 0;
    return reply({ success: true });
  } catch {
    return reply({ error: "Não foi possível iniciar a sessão financeira." }, 500);
  }
}
