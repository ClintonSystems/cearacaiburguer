import "server-only";

import { NextResponse } from "next/server";

import { validateRequestOrigin } from "@/lib/admin-api";
import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";
import { isFinanceAuthenticated } from "@/lib/finance-session";

export async function authorizeFinance() {
  if (!(await isFinanceAuthenticated())) {
    return NextResponse.json(
      { error: "Acesso financeiro não autorizado." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return null;
}

export function validateFinanceOrigin(request: Request) {
  return validateRequestOrigin(request) || isCheckoutSandboxOrigin(request);
}
