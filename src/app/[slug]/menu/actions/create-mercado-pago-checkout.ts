"use server";

import {
  type CreateCheckoutInput,
  createMercadoPagoCheckout as createCheckout,
} from "@/lib/mercado-pago";

export async function createMercadoPagoCheckout(input: CreateCheckoutInput) {
  if (process.env.NODE_ENV === "development") {
    throw new Error(
      "Checkout Pro bloqueado no ambiente de desenvolvimento.",
    );
  }

  return createCheckout(input);
}
