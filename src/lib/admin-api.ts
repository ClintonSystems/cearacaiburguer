import { NextResponse } from "next/server";

import { isAdminAuthenticated } from "@/lib/admin-auth";
import { isCheckoutSandboxOrigin } from "@/lib/checkout-sandbox-origin";

export async function authorizeAdmin() {
  const authenticated = await isAdminAuthenticated();

  if (!authenticated) {
    return NextResponse.json(
      { error: "Acesso não autorizado." },
      { status: 401 },
    );
  }

  return null;
}

export function validateRequestOrigin(request: Request) {
  const origin = request.headers.get("origin");

  if (!origin) return false;

  try {
    // Autoriza somente a origem local explicitamente configurada.
    if (
      process.env.NODE_ENV === "development" &&
      process.env.NEXT_PUBLIC_APP_URL
    ) {
      const configured = new URL(process.env.NEXT_PUBLIC_APP_URL);

      if (
        configured.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname) &&
        origin === configured.origin &&
        request.headers.get("host") === configured.host
      ) {
        return true;
      }
    }

    return (
      new URL(origin).origin === new URL(request.url).origin ||
      (
        process.env.NODE_ENV === "development" &&
        process.env.MP_ACCESS_TOKEN === "disabled-for-sandbox" &&
        isCheckoutSandboxOrigin(request)
      )
    );
  } catch {
    return false;
  }
}
