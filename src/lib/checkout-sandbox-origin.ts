import "server-only";

export function isCheckoutSandboxOrigin(
  request: Request,
): boolean {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.MP_ACCESS_TOKEN !== "disabled-for-sandbox" ||
    process.env.MP_TRANSPARENT_ENABLED !== "true" ||
    process.env.NEXT_PUBLIC_APP_URL !== "http://127.0.0.1:3001"
  ) {
    return false;
  }

  try {
    const database = new URL(process.env.DATABASE_URL ?? "");
    const direct = new URL(process.env.DIRECT_URL ?? "");

    if (
      database.hostname !==
        "ep-soft-leaf-acsnan7l-pooler.sa-east-1.aws.neon.tech" ||
      direct.hostname !==
        "ep-soft-leaf-acsnan7l.sa-east-1.aws.neon.tech" ||
      database.pathname !== "/neondb" ||
      direct.pathname !== "/neondb"
    ) {
      return false;
    }

    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    const requestOrigin = new URL(request.url).origin;

    return (
      origin === "http://127.0.0.1:3001" &&
      host === "127.0.0.1:3001" &&
      (
        requestOrigin === "http://localhost:3001" ||
        requestOrigin === "http://127.0.0.1:3001"
      )
    );
  } catch {
    return false;
  }
}
