import { NextRequest, NextResponse } from "next/server";

import {
  completeMercadoPagoOAuth,
  OAUTH_BROWSER_COOKIE,
} from "@/lib/mercado-pago-oauth-flow";

export const runtime = "nodejs";

function finish(
  title: string,
  message: string,
  status: number,
) {
  const response = new NextResponse(
    `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>${message}</p>
  </main>
</body>
</html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy":
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );

  response.cookies.set({
    name: OAUTH_BROWSER_COOKIE,
    value: "",
    path: "/",
    maxAge: 0,
    secure: true,
    httpOnly: true,
    sameSite: "lax",
  });

  return response;
}

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;

    const states = params.getAll("state");
    const codes = params.getAll("code");
    const errors = params.getAll("error");

    if (
      states.length !== 1 ||
      codes.length > 1 ||
      errors.length > 1 ||
      codes.length + errors.length !== 1
    ) {
      throw new Error("Retorno OAuth inválido.");
    }

    const browserNonce =
      request.cookies.get(OAUTH_BROWSER_COOKIE)?.value ?? "";

    const result = await completeMercadoPagoOAuth(
      states[0],
      browserNonce,
      codes[0] ?? null,
    );

    if (!result.connected) {
      return finish(
        "Autorização não concluída",
        "Nenhuma conta foi conectada.",
        200,
      );
    }

    return finish(
      "Mercado Pago conectado!",
      result.environment === "PRODUCTION"
        ? result.reconnected
          ? "A autorizacao da mesma conta foi renovada. Os pagamentos continuam bloqueados nesta etapa."
          : "A conta de producao foi vinculada. Os pagamentos continuam bloqueados nesta etapa."
        : "A conta de teste foi vinculada com sucesso à Clintin dos Sites.",
      200,
    );
  } catch {
    return finish(
      "Não foi possível concluir a autorização",
      "Solicite uma nova autorização após verificar a configuração do sistema.",
      400,
    );
  }
}
