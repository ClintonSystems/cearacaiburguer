import { notFound } from "next/navigation";

import { db } from "@/lib/prisma";
import { calculateProductPricing, toPriceInCents } from "@/lib/product-pricing";
import { getRestaurantAvailability } from "@/lib/restaurant-availability";

import RestaurantCategories from "./components/categories";
import RestaurantHeader from "./components/header";

export const dynamic = "force-dynamic";

interface RestaurantMenuPageProps {
  params: Promise<{ slug: string }>;

  searchParams: Promise<{
    consumptionMethod?: string;
  }>;
}

const isConsumptionMethodValid = (consumptionMethod?: string) => {
  return consumptionMethod === "DELIVERY" || consumptionMethod === "TAKEAWAY";
};

const RestaurantMenuPage = async ({
  params,
  searchParams,
}: RestaurantMenuPageProps) => {
  const { slug } = await params;
  const { consumptionMethod } = await searchParams;

  // Valida as modalidades disponíveis.
  if (!isConsumptionMethodValid(consumptionMethod)) {
    return notFound();
  }

  const restaurant = await db.restaurant.findUnique({
    where: { slug },

    include: {
      menuCategories: {
        include: {
          products: {
            where: {
              isAvailable: true,
            },
          },
        },
      },
    },
  });

  if (!restaurant) {
    return notFound();
  }

  // Impede o acesso ao delivery quando estiver desativado.
  if (consumptionMethod === "DELIVERY" && !restaurant.deliveryEnabled) {
    return notFound();
  }

  const availability = getRestaurantAvailability(
    restaurant, new Date(), process.env.ORDERS_ENABLED === "true",
  );

  const menuRestaurant = {
    name: restaurant.name,
    avatarImageUrl: restaurant.avatarImageUrl,
    description: restaurant.description,
    menuCategories: restaurant.menuCategories.map((category) => ({
      ...category,
      products: category.products.map((product) => ({
        ...product,
        price:
          calculateProductPricing(toPriceInCents(product.price), restaurant)
            .finalPriceInCents / 100,
      })),
    })),
  };

  return (
    <div className="min-h-[100svh] bg-[#3c1622]">
      <RestaurantHeader
        restaurant={{
          name: restaurant.name,
          coverImageUrl: restaurant.coverImageUrl,
        }}
      />

      <RestaurantCategories restaurant={menuRestaurant} availability={availability} />
    </div>
  );
};

export default RestaurantMenuPage;
