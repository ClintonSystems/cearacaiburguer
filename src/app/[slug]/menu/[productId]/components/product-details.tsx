"use client";

import { Prisma } from "@prisma/client";
import { ChefHatIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Image from "next/image";
import { useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { formatCurrency } from "@/helpers/format-currency";
import type { RestaurantAvailability } from "@/lib/restaurant-availability";

import { CartContext } from "../../contexts/cart";
import CartSheet from "./cart-sheet";

interface ProductDetailsProps {
  product: Prisma.ProductGetPayload<{
    include: {
      restaurant: {
        select: {
          name: true;
          avatarImageUrl: true;
        };
      };
    };
  }>;
  availability: RestaurantAvailability;
}

const ProductDetails = ({ product, availability }: ProductDetailsProps) => {
  const { toggleCart, addProduct } = useContext(CartContext);
  const [quantity, setQuantity] = useState<number>(1);

  const handleDecreaseQuantity = () => {
    setQuantity((prev) => (prev === 1 ? 1 : prev - 1));
  };

  const handleIncreaseQuantity = () => {
    setQuantity((prev) => prev + 1);
  };
  const handleAddToCart = () => {
    if (!availability.acceptingOrders) return;
    addProduct({
      ...product,
      quantity,
    });
    toggleCart();
  };

  return (
    <>
      <div className="relative z-50 mt-[-1.5rem] flex h-[calc(100vh-300px)] flex-col overflow-hidden rounded-t-3xl bg-[#3c1622] text-white">
        {/* Restaurante */}
        <div className="flex items-center gap-1.5 p-1">
          <Image
            src={product.restaurant.avatarImageUrl}
            alt={product.restaurant.name}
            width={66}
            height={66}
            className="rounded-full"
          />

          <p className="text-xg font-bold text-white/80">
            {product.restaurant.name}
          </p>
        </div>

        {/* Produto */}
        <h2 className="mt-2 px-5 text-xl font-semibold">{product.name}</h2>

        {/* Preço e quantidade */}
        <div className="mt-3 flex items-center justify-between px-5">
          <h3 className="text-xl font-semibold">
            {formatCurrency(product.price)}
          </h3>

          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              className="h-8 w-8 rounded-xl bg-white text-[#3c1622]"
              onClick={handleDecreaseQuantity}
              disabled={!availability.acceptingOrders}
            >
              <ChevronLeftIcon />
            </Button>

            <p className="w-4 text-center">{quantity}</p>

            <Button
              variant="secondary"
              className="h-8 w-8 rounded-xl bg-[#67ab4f] text-[#24150f] hover:bg-[#82bd5b]"
              onClick={handleIncreaseQuantity}
              disabled={!availability.acceptingOrders}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>

        {/* Conteúdo rolável */}
        <ScrollArea className="h-full">
          {/* Sobre */}
          <div className="space-y-3 px-5">
            <h4 className="font-semibold">Sobre</h4>

            <p className="text-sm text-white/80">{product.description}</p>
          </div>

          {/* Ingredientes */}
          <div className="mt-6 space-y-3 px-5">
            <div className="flex items-center gap-1.5">
              <ChefHatIcon size={18} />
              <h4 className="font-semibold">Ingredientes</h4>
            </div>

            <ul className="list-disc px-5 text-sm text-white/80">
              {product.ingredients.map((ingredient) => (
                <li key={ingredient}>{ingredient}</li>
              ))}
            </ul>
          </div>
        </ScrollArea>

        {/* Botão */}
        <div className="px-5">
          {!availability.acceptingOrders && (
            <p className="mt-2 text-sm font-medium text-[#fdd77c]" role="status">{availability.message}</p>
          )}
          <Button
            className="z-50 mt-3 w-full rounded-full bg-[#67ab4f] font-semibold text-[#24150f] hover:bg-[#82bd5b]"
            onClick={handleAddToCart}
            disabled={!availability.acceptingOrders}
          >
            {availability.acceptingOrders ? "Adicionar à sacola" : "Pedidos indisponíveis"}
          </Button>
        </div>
      </div>
      <CartSheet availability={availability} />
    </>
  );
};

export default ProductDetails;
