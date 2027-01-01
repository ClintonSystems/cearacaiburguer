"use client";

import type { Prisma, Restaurant } from "@prisma/client";
import { ClockIcon } from "lucide-react";
import Image from "next/image";
import { useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { formatCurrency } from "@/helpers/format-currency";
import type { RestaurantAvailability } from "@/lib/restaurant-availability";

import CartSheet from "../[productId]/components/cart-sheet";
import { CartContext } from "../contexts/cart";
import Products from "./products";

interface RestaurantCategoriesProps {
  restaurant: Pick<Restaurant, "name" | "avatarImageUrl" | "description"> & {
    menuCategories: MenuCategoriesWithProducts[];
  };
  availability: RestaurantAvailability;
}

type MenuCategoriesWithProducts = Prisma.MenuCategoryGetPayload<{
  include: { products: true };
}>;

const RestaurantCategories = ({ restaurant, availability }: RestaurantCategoriesProps) => {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    restaurant.menuCategories[0]?.id ?? null,
  );

  const selectedCategory =
    restaurant.menuCategories.find(
      (category) => category.id === selectedCategoryId,
    ) ?? restaurant.menuCategories[0];

  const { products, total, toggleCart, totalQuantity } =
    useContext(CartContext);

  const handleCategoryClick = (category: MenuCategoriesWithProducts) => {
    setSelectedCategoryId(category.id);
  };

  const getCategoryButtonVariant = (category: MenuCategoriesWithProducts) => {
    return selectedCategory?.id === category.id ? "default" : "secondary";
  };

  return (
    <div className="relative z-50 mx-auto mt-[-1.5rem] w-full max-w-6xl rounded-t-3xl bg-[#3c1622] text-white">
      <div className="p-5">
        <div className="flex items-center gap-3">
          <Image
            src={restaurant.avatarImageUrl}
            alt={restaurant.name}
            height={75}
            width={75}
            className="rounded-full"
          />
          <div>
            {" "}
            <h2 className="text-lg font-semibold">{restaurant.name}</h2>
            <p className="text-sm leading-relaxed text-white/75">{restaurant.description}</p>
          </div>
        </div>
        <div className={`mx-2 mt-2 flex items-start gap-2 text-sm ${availability.acceptingOrders ? "text-[#a9dc84]" : "text-[#fdd77c]"}`} role="status">
          <ClockIcon size={16} className="mt-0.5 shrink-0" />
          <p>{availability.message}</p>
        </div>
      </div>
      <ScrollArea className="w-full">
        <div className="flex w-max space-x-4 px-4">
          {restaurant.menuCategories.map((category) => (
            <Button
              key={category.id}
              variant={getCategoryButtonVariant(category)}
              size="sm"
              aria-pressed={selectedCategory?.id === category.id}
              className={
                selectedCategory?.id === category.id
                  ? "rounded-full border border-transparent bg-[#fdd77c] font-semibold text-[#3c1622] hover:bg-[#f6c96d]"
                  : "rounded-full border border-white/20 bg-white/10 text-white hover:bg-white/20"
              }
              onClick={() => handleCategoryClick(category)}
            >
              {category.name}
            </Button>
          ))}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>

      {selectedCategory ? (
        <>
          <h3 className="px-5 pb-4 pt-6 text-xl font-bold text-[#fdd77c]">{selectedCategory.name}</h3>
          <Products products={selectedCategory.products} />
        </>
      ) : (
        <p className="px-5 py-10 text-center text-sm text-white/70">
          Nenhum produto disponível no momento.
        </p>
      )}

      {products.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 flex w-full items-center justify-between border-t bg-[#fff8ea] px-5 py-3 text-[#3c1622] shadow-lg">
          <div>
            <p className="text-xs text-muted-foreground">Total da sacola</p>
            <p className="text-sm font-semibold">
              {formatCurrency(total)}
              <span className="text-xs font-normal text-muted-foreground">
                /{totalQuantity} {totalQuantity > 1 ? "itens" : "item"}
              </span>
            </p>
          </div>
          <Button
              onClick={toggleCart}
              className="rounded-full bg-[#82bd5b] font-bold text-[#24150f] hover:bg-[#98cf72]"
            >
              Ver sacola
            </Button>
          <CartSheet availability={availability} />
        </div>
      )}
    </div>
  );
};

export default RestaurantCategories;
