import "server-only";

import {
  readRestaurantPublicLinks,
  type RestaurantSocialNetwork,
} from "@/lib/restaurant-public-links";

interface RestaurantFooterProps {
  restaurantSlug: string;
  restaurantName: string;
}

const LABELS: Record<RestaurantSocialNetwork, { text: string; accessible: string }> = {
  instagram: { text: "Instagram", accessible: "Visitar Instagram do restaurante" },
  facebook: { text: "Facebook", accessible: "Visitar Facebook do restaurante" },
  google: { text: "Ver no Google", accessible: "Ver perfil do restaurante no Google" },
};

function SocialIcon({ network }: { network: RestaurantSocialNetwork }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      className="h-[18px] w-[18px] shrink-0"
      aria-hidden="true"
      focusable="false"
      fill="currentColor"
    >
      {network === "instagram" && (
        <>
          <rect
            x="3"
            y="3"
            width="18"
            height="18"
            rx="5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
          />
          <circle
            cx="12"
            cy="12"
            r="4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
          />
          <circle cx="17.5" cy="6.5" r="1.15" />
        </>
      )}
      {network === "facebook" && (
        <path d="M14 22v-9h3l.5-3.5H14V7.3c0-1.02.28-1.8 1.8-1.8H18V2.36A19 19 0 0 0 15.4 2C12.73 2 10.5 3.63 10.5 6.63V9.5H7V13h3.5v9H14Z" />
      )}
      {network === "google" && (
        <path d="M21.8 10H12v4h5.65a6 6 0 1 1-1.56-6.68l2.83-2.83A10 10 0 1 0 22 12c0-.69-.07-1.36-.2-2Z" />
      )}
    </svg>
  );
}

export default function RestaurantFooter({
  restaurantSlug,
  restaurantName,
}: RestaurantFooterProps) {
  const links = readRestaurantPublicLinks(restaurantSlug, process.env);

  return (
    <footer className="w-full border-t border-white/10 bg-[#32131d] px-5 py-6 text-center text-white sm:px-8">
      <div className="mx-auto flex max-w-5xl flex-col items-center gap-4">
        {links.length > 0 && (
          <nav aria-label="Redes sociais e localização">
            <ul className="flex flex-wrap justify-center gap-2.5">
              {links.map(({ network, href }) => (
                <li key={network}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`${LABELS[network].accessible} (abre em nova aba)`}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#fdd77c]/30 px-4 py-2 text-sm font-medium text-[#fdd77c] transition-colors hover:border-[#fdd77c] hover:bg-[#fdd77c] hover:text-[#32131d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#fdd77c]"
                  >
                    <SocialIcon network={network} />
                    {LABELS[network].text}
                    <span aria-hidden="true" className="text-xs">↗</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}

        <div className={`flex w-full flex-col items-center justify-between gap-1.5 text-xs leading-relaxed text-white/80 sm:flex-row ${links.length > 0 ? "border-t border-white/10 pt-4" : ""}`}>
          <p>© {new Date().getFullYear()} {restaurantName}.</p>
          <p>
            Desenvolvido por{" "}
            <a
              href="https://clintindossites.com.br"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center font-semibold text-[#fdd77c] underline decoration-[#fdd77c]/50 underline-offset-4 transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#fdd77c]"
            >
              Clintin dos Sites
            </a>
          </p>
        </div>
      </div>
    </footer>
  );
}
