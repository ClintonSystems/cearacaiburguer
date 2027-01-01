import { NextResponse } from "next/server";

import {
  authorizeFinance,
  validateFinanceOrigin,
} from "@/lib/finance-api";
import { verifyFinancePassword } from "@/lib/finance-auth";
import {
  createMercadoPagoOAuthInvitation,
} from "@/lib/mercado-pago-oauth-flow";
import { parseOAuthInvitationMode } from "@/lib/mercado-pago-oauth-reconnect";

export const runtime = "nodejs";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export async function POST(request: Request) {
  const unauthorized = await authorizeFinance();

  if (unauthorized) {
    return unauthorized;
  }

  if (!validateFinanceOrigin(request)) {
    return NextResponse.json(
      { error: "Origem inválida." },
      { status: 403, headers },
    );
  }

  const body = await request.json().catch(() => null);

  if (
    !body ||
    typeof body.password !== "string" ||
    body.password.length > 256 ||
    body.confirmed !== true ||
    !verifyFinancePassword(body.password)
  ) {
    return NextResponse.json(
      { error: "Autorização financeira inválida." },
      { status: 403, headers },
    );
  }

  try {
    const invitation =
      await createMercadoPagoOAuthInvitation(parseOAuthInvitationMode(body.mode));

    return NextResponse.json(
      invitation,
      { status: 201, headers },
    );
  } catch {
    return NextResponse.json(
      {
        error:
          "Não foi possível gerar o convite. Confira a configuração e os convites existentes.",
      },
      { status: 409, headers },
    );
  }
}
