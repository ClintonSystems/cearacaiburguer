export type RestaurantSocialNetwork = "instagram" | "facebook" | "google";

export type RestaurantPublicLink = {
  network: RestaurantSocialNetwork;
  href: string;
};

type PublicLinks = Partial<Record<RestaurantSocialNetwork, string>>;
type EnvironmentVariables = Readonly<Record<string, string | undefined>>;

// Identidade publica por restaurante. Nenhum dado financeiro ou secreto.
const DEFAULT_LINKS: Record<string, PublicLinks> = {
  "ceara-acai-burguer": {
    instagram: "https://www.instagram.com/cearacaiburguer/",
    google: "https://share.google/EyrsPcmIoUOlagRbP",
  },
};

const NETWORKS = [
  ["instagram", "RESTAURANT_INSTAGRAM_URL"],
  ["facebook", "RESTAURANT_FACEBOOK_URL"],
  ["google", "RESTAURANT_GOOGLE_PROFILE_URL"],
] as const;

const FACEBOOK_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "web.facebook.com",
  "fb.com",
  "fb.me",
]);
const GOOGLE_HOSTS = new Set([
  "google.com",
  "www.google.com",
  "google.com.br",
  "www.google.com.br",
  "maps.google.com",
  "maps.google.com.br",
]);

/** Links externos opcionais: nunca renderize protocolos ou dominios inesperados. */
export function validateRestaurantSocialUrl(
  network: RestaurantSocialNetwork,
  value: unknown,
): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (
    !raw.startsWith("https://") ||
    raw.length > 2048 ||
    /[\s\\]/u.test(raw) ||
    [...raw].some((character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    return null;
  }

  const host = url.hostname;
  const path = url.pathname;
  const nonemptyPath = path !== "/";
  let allowed = false;

  switch (network) {
    case "instagram":
      allowed =
        (host === "instagram.com" || host === "www.instagram.com") &&
        nonemptyPath;
      break;
    case "facebook":
      allowed = FACEBOOK_HOSTS.has(host) && nonemptyPath &&
        !["/l.php", "/flx/warn/"].includes(path.toLowerCase());
      break;
    case "google":
      if (GOOGLE_HOSTS.has(host)) {
        allowed =
          path === "/maps" ||
          path.startsWith("/maps/") ||
          (path === "/search" && Boolean(url.searchParams.get("q"))) ||
          (host.startsWith("maps.") && path === "/" &&
            Boolean(url.searchParams.get("q") || url.searchParams.get("ll")));
      } else if (["maps.app.goo.gl", "g.page", "share.google"].includes(host)) {
        allowed = nonemptyPath;
      } else if (host === "goo.gl") {
        allowed = path.startsWith("/maps/");
      }
      break;
  }

  return allowed ? url.href : null;
}

/**
 * Permite ajustar links pelo ambiente sem migration, exclusivamente para o
 * slug explicitamente configurado. Valor vazio ou invalido oculta o botao.
 */
export function readRestaurantPublicLinks(
  slug: string,
  env: EnvironmentVariables = {},
): RestaurantPublicLink[] {
  const defaults = Object.prototype.hasOwnProperty.call(DEFAULT_LINKS, slug) ? DEFAULT_LINKS[slug] : {};
  const useOverrides = env.RESTAURANT_PUBLIC_LINKS_SLUG === slug;
  const links: RestaurantPublicLink[] = [];

  for (const [network, variable] of NETWORKS) {
    const value = useOverrides && env[variable] !== undefined
      ? env[variable]
      : defaults[network];
    const href = validateRestaurantSocialUrl(network, value);
    if (href) links.push({ network, href });
  }

  return links;
}
