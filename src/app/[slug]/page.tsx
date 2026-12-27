import Image from "next/image";
import { notFound } from "next/navigation";

import { db } from "@/lib/prisma";

import ConsumptionMethodOption from "./components/ConsumptionMethodOption";

interface RestaurantPageProps {
  params: Promise<{ slug: string }>;
}

const RestaurantPage = async ({ params }: RestaurantPageProps) => {
  const { slug } = await params;

  const restaurant = await db.restaurant.findUnique({
    where: { slug },
  });

  if (!restaurant) {
    return notFound();
  }

  return (
    <div className="flex min-h-[100svh] flex-col items-center justify-center bg-[#3c1622] px-4 py-8">
      <div className="flex flex-col items-center gap-2">
        <Image
          src={restaurant.avatarImageUrl}
          alt={restaurant.name}
          width={200}
          height={200}
          className="h-auto w-40 rounded-full sm:w-52"
        />

        <h2 className="mt-3 font-semibold text-[#fdd77c]">{restaurant.name}</h2>
      </div>

      <div className="max-w-lg space-y-3 pb-8 pt-5 text-center">
        <h3 className="text-3xl font-bold text-white sm:text-4xl">
          Hoje é dia de Ceará!
        </h3>

        <p className="text-white">Escolha como quer receber seu pedido e aproveite nossos sabores.</p>
      </div>

      <div
        className={`grid w-full max-w-md gap-4 pb-14 ${
          restaurant.deliveryEnabled ? "grid-cols-2" : "grid-cols-1"
        }`}
      >
        {restaurant.deliveryEnabled && (
          <ConsumptionMethodOption
            buttonText="Entrega em casa"
            imageAlt="Receba seu pedido no seu endereço"
            imageUrl="dine_in.svg"
            option="DELIVERY"
            slug={slug}
          />
        )}

        <ConsumptionMethodOption
          buttonText="Retirada na loja"
          imageAlt="Retire seu pedido no restaurante"
          imageUrl="take_away.svg"
          option="TAKEAWAY"
          slug={slug}
        />
      </div>

      {!restaurant.deliveryEnabled && (
        <p className="text-center text-sm text-white/80">
          No momento, estamos atendendo apenas pedidos para retirada na loja.
        </p>
      )}
    </div>
  );
};

export default RestaurantPage;
