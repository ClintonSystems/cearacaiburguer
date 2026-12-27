import { NextResponse } from "next/server";

import { validateFinanceOrigin } from "@/lib/finance-api";
import { clearFinanceSession } from "@/lib/finance-session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!validateFinanceOrigin(request)) {
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  }
  await clearFinanceSession();
  return NextResponse.json({ success: true }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
