import { Product } from "@prisma/client";
import Image from "next/image";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";

import { formatCurrency } from "@/helpers/format-currency";

interface ProductsProps {
  products: Product[];
}

const Products = ({ products }: ProductsProps) => {
  const { slug } = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const consumptionMethod = searchParams.get("consumptionMethod");

  return (
    <div className="grid gap-3 px-4 pb-28 sm:grid-cols-2 sm:px-5 lg:grid-cols-3">
      {products.map((product) => (
        <Link
          href={`/${slug}/menu/${product.id}?consumptionMethod=${consumptionMethod}`}
          key={product.id}
          className="flex min-h-32 items-center justify-between gap-3 rounded-2xl bg-[#fff8ea] p-4 text-[#3c1622] transition-colors hover:bg-[#ffefcf] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#fdd77c]"
        >
          {/* Informações do produto */}
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold sm:text-base">{product.name}</h3>
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#66514d]">
              {product.description}
            </p>
            <p className="pt-3 text-base font-bold text-[#356421]">
              {formatCurrency(product.price)}
            </p>
          </div>

          {/* div da direita */}
          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-white sm:h-28 sm:w-28">
            <Image
              src={product.imageUrl}
              alt={product.name}
              fill
              sizes="(max-width: 640px) 96px, 112px"
              className="rounded-lg object-contain"
            />
          </div>
        </Link>
      ))}
    </div>
  );
};

export default Products;
