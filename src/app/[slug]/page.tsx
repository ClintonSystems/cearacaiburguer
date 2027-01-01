import Image from "next/image";
import { notFound } from "next/navigation";

import RestaurantFooter from "@/components/restaurant/RestaurantFooter";
import { db } from "@/lib/prisma";
import { getRestaurantAvailability } from "@/lib/restaurant-availability";

import ConsumptionMethodOption from "./components/ConsumptionMethodOption";

export const dynamic = "force-dynamic";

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

  const availability = getRestaurantAvailability(
    restaurant,
    new Date(),
    process.env.ORDERS_ENABLED === "true",
  );

  return (
    <div className="flex min-h-[100svh] flex-col bg-[#3c1622]">
      <main className="flex flex-1 flex-col items-center justify-center px-4 py-8 sm:py-12">
        <div className="flex flex-col items-center gap-2">
          <Image
            src={restaurant.avatarImageUrl}
            alt={restaurant.name}
            width={200}
            height={200}
            className="h-auto w-40 rounded-full sm:w-52"
          />

          <p className="mt-3 font-semibold text-[#fdd77c]">{restaurant.name}</p>
        </div>

        <div className="max-w-lg space-y-3 pb-8 pt-5 text-center">
          <h1 className="text-3xl font-bold text-white sm:text-4xl">
            Hoje é dia de Ceará!
          </h1>

          <p className="text-white">Escolha como quer receber seu pedido e aproveite nossos sabores.</p>
        </div>

        {!availability.acceptingOrders && (
          <p className="mb-5 w-full max-w-md rounded-xl border border-[#fdd77c]/40 bg-white/10 p-4 text-center text-sm font-medium text-[#fdd77c]" role="status">
            {availability.message} Você ainda pode consultar o cardápio.
          </p>
        )}

        <div
          className={`grid w-full max-w-md gap-4 pb-5 ${
            restaurant.deliveryEnabled ? "grid-cols-2" : "grid-cols-1"
          }`}
        >
          {restaurant.deliveryEnabled && (
            <ConsumptionMethodOption
              buttonText={availability.acceptingOrders ? "Entrega em casa" : "Ver cardápio (entrega)"}
              imageAlt="Receba seu pedido no seu endereço"
              imageUrl="dine_in.svg"
              option="DELIVERY"
              slug={slug}
            />
          )}

          <ConsumptionMethodOption
            buttonText={availability.acceptingOrders ? "Retirada na loja" : "Ver cardápio (retirada)"}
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
      </main>

      <RestaurantFooter
        restaurantSlug={restaurant.slug}
        restaurantName={restaurant.name}
      />
    </div>
  );
};

export default RestaurantPage;
