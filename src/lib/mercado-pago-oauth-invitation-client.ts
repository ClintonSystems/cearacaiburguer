export type OAuthInvitation = {
  url: string;
  expiresAtMs: number;
};

/**
 * A API gera um convite HTTPS de uso unico, vinculado a origem do cadastro.
 * O painel nao navega para o link nem aceita URLs externas da resposta.
 */
export function readOAuthInvitationResponse(
  value: unknown,
  expectedOrigin: string,
  now = Date.now(),
): OAuthInvitation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (
    typeof data.url !== "string" ||
    data.url.length > 1024 ||
    typeof data.expiresAt !== "string" ||
    data.expiresAt.length > 40 ||
    !Number.isFinite(now)
  ) return null;

  let url: URL;
  try {
    url = new URL(data.url);
  } catch {
    return null;
  }

  const expiresAtMs = Date.parse(data.expiresAt);
  if (
    url.protocol !== "https:" ||
    url.origin !== expectedOrigin ||
    url.username ||
    url.password ||
    url.pathname !== "/api/mercado-pago/oauth/authorize" ||
    url.search ||
    !/^#[A-Za-z0-9_-]{43}$/.test(url.hash) ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= now ||
    expiresAtMs > now + 11 * 60 * 1000
  ) return null;

  return { url: url.href, expiresAtMs };
}
