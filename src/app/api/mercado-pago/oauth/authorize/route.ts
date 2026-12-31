import { randomBytes } from "node:crypto";

import { NextResponse } from "next/server";

import {
  acceptMercadoPagoOAuthInvitation,
  getOAuthEnrollmentConfig,
  OAUTH_BROWSER_COOKIE,
} from "@/lib/mercado-pago-oauth-flow";

export const runtime = "nodejs";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

export async function GET() {
  let production = false;
  try {
    production = getOAuthEnrollmentConfig().environment === "PRODUCTION";
  } catch {
    return new NextResponse(
      "Autorização temporariamente indisponível.",
      { status: 503, headers },
    );
  }

  const nonce = randomBytes(16).toString("base64");

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Conectar Mercado Pago</title>
</head>
<body>
  <main>
    <h1>Clintin dos Sites - Delivery</h1>
    <p>Autorize a conexão com sua conta Mercado Pago.</p>
    <p>${production
      ? "Conecte somente a conta real autorizada do restaurante. Os pagamentos permanecem bloqueados nesta etapa."
      : "Nesta etapa, utilize somente a conta fictícia de teste."}</p>

    <form id="authorization-form">
      <button id="connect" disabled>
        Conectar Mercado Pago
      </button>
    </form>

    <p id="message" role="status"></p>
  </main>

  <script nonce="${nonce}">
    const invite = window.location.hash.slice(1);
    const form = document.getElementById("authorization-form");
    const button = document.getElementById("connect");
    const message = document.getElementById("message");

    history.replaceState(null, "", location.pathname);

    if (/^[A-Za-z0-9_-]{43}$/.test(invite)) {
      button.disabled = false;
    } else {
      message.textContent = "Convite inválido.";
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      button.disabled = true;
      message.textContent = "Preparando autorização...";

      try {
        const response = await fetch(location.pathname, {
          method: "POST",
          body: new URLSearchParams({ invite }),
          credentials: "same-origin",
          redirect: "error"
        });

        if (!response.ok) throw new Error();

        const data = await response.json();
        const target = new URL(data.authorizationUrl);

        if (
          target.origin !== "https://auth.mercadopago.com.br" ||
          target.pathname !== "/authorization"
        ) {
          throw new Error();
        }

        location.assign(target.href);
      } catch {
        message.textContent =
          "Não foi possível iniciar a autorização. Solicite um novo convite.";
      }
    });
  </script>
</body>
</html>`;

  return new NextResponse(html, {
    headers: {
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; ` +
        "connect-src 'self'; form-action 'self'; " +
        "base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

export async function POST(request: Request) {
  try {
    const config = getOAuthEnrollmentConfig();

    if (
      request.headers.get("origin") !==
      new URL(config.redirectUri).origin
    ) {
      return NextResponse.json(
        { error: "Origem inválida." },
        { status: 403, headers },
      );
    }

    const contentType =
      request.headers.get("content-type") ?? "";

    if (
      contentType.split(";")[0].trim() !==
      "application/x-www-form-urlencoded"
    ) {
      throw new Error("Formato inválido.");
    }

    const body = await request.text();

    if (body.length > 512) {
      throw new Error("Requisição inválida.");
    }

    const form = new URLSearchParams(body);

    const values = form.getAll("invite");

    if (
      values.length !== 1 ||
      Array.from(form.keys()).length !== 1
    ) {
      throw new Error("Convite inválido.");
    }

    const result = await acceptMercadoPagoOAuthInvitation(
      values[0],
    );

    const response = NextResponse.json(
      {
        authorizationUrl: result.authorizationUrl,
      },
      { headers },
    );

    response.cookies.set({
      name: OAUTH_BROWSER_COOKIE,
      value: result.browserNonce,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: result.maxAge,
    });

    return response;
  } catch {
    return NextResponse.json(
      { error: "Convite inválido ou indisponível." },
      { status: 400, headers },
    );
  }
}
