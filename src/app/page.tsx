import Image from "next/image";
import Link from "next/link";

import RestaurantFooter from "@/components/restaurant/RestaurantFooter";

const HomePage = () => {
  return (
    <div className="flex min-h-[100svh] flex-col bg-[#3c1622] text-white">
      <main className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center sm:py-16">
        <Image
          src="/logo.webp"
          width={320}
          height={320}
          priority
          className="mb-8 h-auto w-52 rounded-full sm:w-72"
          alt="Logomarca de Ceará Açaí Burguer"
        />

        <p className="mb-4 text-xs font-semibold uppercase tracking-widest text-[#fdd77c] sm:text-sm">
          Ceará Açaí Burguer
        </p>

        <h1 className="max-w-3xl text-3xl font-bold leading-tight sm:text-5xl">
          Bateu a fome? Deu vontade de açaí?
        </h1>

        <p className="mt-5 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">
          Sanduíches caprichados, açaí geladinho e muito sabor
          para qualquer momento do seu dia.
        </p>

        <Link
          href="/ceara-acai-burguer"
          className="mt-8 rounded-full bg-[#82bd5b] px-8 py-4 font-bold text-[#24150f] transition-colors hover:bg-[#98cf72] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#fdd77c]"
        >
          Explorar cardápio
        </Link>
      </main>

      <RestaurantFooter
        restaurantSlug="ceara-acai-burguer"
        restaurantName="Ceará Açaí Burguer"
      />
    </div>
  );
};

export default HomePage;
