import { notFound } from "next/navigation";

import { db } from "@/lib/prisma";
import {
  calculateProductPricing,
  toPriceInCents,
} from "@/lib/product-pricing";

import ProductDetails from "./components/product-details";
import ProductHeader from "./components/product-header";

interface ProductPageProps {
  params: Promise<{ slug: string; productId: string }>;
}

const ProductPage = async ({ params }: ProductPageProps) => {
  const { productId, slug } = await params;
  const product = await db.product.findUnique({
    where: { id: productId },
    include: {
      restaurant: {
        select: {
          name: true,
          avatarImageUrl: true,
          slug: true,
          commissionEnabled: true,
          commissionRateBps: true,
        },
      },
    },
  });

  if (!product) {
    return notFound();
  }
  if (product.restaurant.slug.toUpperCase() !== slug.toUpperCase()) {
    return notFound();
  }
  if (!product || !product.isAvailable) {
    return notFound();
  }
  const pricing = calculateProductPricing(
    toPriceInCents(product.price),
    product.restaurant,
  );

  const publicProduct = {
    ...product,
    price: pricing.finalPriceInCents / 100,
    restaurant: {
      name: product.restaurant.name,
      avatarImageUrl: product.restaurant.avatarImageUrl,
    },
  };

  return (
    <div className="min-h-screen bg-[#3c1622]">
      <ProductHeader
        product={{
          name: product.name,
          imageUrl: product.imageUrl,
        }}
      />
      <ProductDetails product={publicProduct} />
    </div>
  );
};

export default ProductPage;
