import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

const COOKIE_NAME = process.env.NODE_ENV === "production"
  ? "__Host-ceara_finance_session"
  : "ceara_finance_session";
const DURATION = 60 * 60;

function signingKey() {
  const secret = process.env.ADMIN_SESSION_SECRET;
  const password = process.env.FINANCE_ADMIN_PASSWORD;
  if (
    !secret || secret.length < 32 ||
    !password || password.length < 15 || password.length > 256 ||
    password === process.env.ADMIN_PASSWORD
  ) {
    throw new Error("Autenticação financeira não configurada.");
  }
  // Domínio de assinatura exclusivo. A sessão do restaurante não é válida aqui.
  return createHmac("sha256", secret)
    .update("ceara-finance-session-v1\0")
    .update(password)
    .digest();
}

function sign(payload: string) {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

export function createFinanceToken() {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    role: "finance_owner",
    issuedAt: now,
    expiresAt: now + DURATION,
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifyFinanceToken(token: string) {
  try {
    if (token.length > 1024) return false;
    const parts = token.split(".");
    if (parts.length !== 2) return false;
    const [payload, signature] = parts;
    if (!payload || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return false;
    const a = Buffer.from(signature);
    const b = Buffer.from(sign(payload));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    return data.role === "finance_owner"
      && Number.isSafeInteger(data.issuedAt)
      && Number.isSafeInteger(data.expiresAt)
      && data.issuedAt <= now
      && data.expiresAt > now
      && data.expiresAt - data.issuedAt === DURATION;
  } catch {
    return false;
  }
}

export async function isFinanceAuthenticated() {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  return Boolean(token && verifyFinanceToken(token));
}

export async function requireFinanceSession() {
  if (!(await isFinanceAuthenticated())) redirect("/gestao-financeira/login");
}

export async function setFinanceSession(token: string) {
  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: DURATION,
  });
}

export async function clearFinanceSession() {
  (await cookies()).set(COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

export function canActivateCommissions() {
  return process.env.COMMISSION_ACTIVATION_ALLOWED === "true";
}
