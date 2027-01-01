import { NextResponse } from "next/server";

import { refreshProductionOAuthConnection } from "@/lib/mercado-pago-oauth-refresh";
import { isAuthorizedOAuthRefreshCron } from "@/lib/mercado-pago-oauth-refresh-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request) {
  if (!isAuthorizedOAuthRefreshCron(process.env, request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Nao autorizado." }, { status: 401, headers });
  }

  if (process.env.MP_SPLIT_PRODUCTION_REFRESH_ENABLED !== "true") {
    return NextResponse.json({ status: "DISABLED" }, { headers });
  }

  try {
    const status = await refreshProductionOAuthConnection();
    const needsReview = status === "REVIEW_REQUIRED" || status === "NOT_CONNECTED";
    if (needsReview) console.error("[Split OAuth] Renovacao requer verificacao.", { status });
    return NextResponse.json({ status }, { status: needsReview ? 503 : 200, headers });
  } catch {
    console.error("[Split OAuth] Renovacao indisponivel.");
    return NextResponse.json({ status: "UNAVAILABLE" }, { status: 503, headers });
  }
}
