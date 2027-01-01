import { useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatCurrency } from "@/helpers/format-currency";
import type { RestaurantAvailability } from "@/lib/restaurant-availability";

import { CartContext } from "../../contexts/cart";
import CartProductItem from "./cart-product-item";
import FinishOrderDialog from "./finish-order-dialog";
const CartSheet = ({ availability }: { availability: RestaurantAvailability }) => {
  const { isOpen, toggleCart, products, total } = useContext(CartContext);

  const [finishOrderDialogIsOpen, setFinishOrderDialogIsOpen] = useState(false);
  return (
    <Sheet open={isOpen} onOpenChange={toggleCart}>
      <SheetContent className="w-[80%] bg-[#3c1622] text-white">
        <SheetHeader>
          <SheetTitle className="text-left text-white">
            Sacola de pedidos
          </SheetTitle>
        </SheetHeader>
        <div className="flex h-full flex-col py-5">
          <div className="flex-auto">
            {products.map((product) => (
              <CartProductItem key={product.id} product={product} />
            ))}
          </div>

          <Card className="mb-6">
            <CardContent className="p-5">
              <div className="flex justify-between">
                <p className="text-sm text-muted-foreground">Total</p>
                <p className="text-sm font-semibold">{formatCurrency(total)}</p>
              </div>
            </CardContent>
          </Card>

          {!availability.acceptingOrders && (
            <p className="mb-3 text-sm text-[#fdd77c]" role="status">{availability.message}</p>
          )}
          <Button
            className="w-full rounded-full bg-[#67ab4f] font-semibold text-[#24150f] hover:bg-[#82bd5b]"
            onClick={() => setFinishOrderDialogIsOpen(true)}
            disabled={!availability.acceptingOrders}
          >
            {availability.acceptingOrders ? "Finalizar pedido" : "Pedidos indisponíveis"}
          </Button>
          <FinishOrderDialog
            open={finishOrderDialogIsOpen}
            onOpenChange={setFinishOrderDialogIsOpen}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default CartSheet;
