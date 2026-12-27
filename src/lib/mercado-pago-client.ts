"use client";

import { initMercadoPago } from "@mercadopago/sdk-react";

let initialized = false;

export function initializeMercadoPago() {
  if (initialized) {
    return;
  }

  const publicKey = process.env.NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY;

  if (!publicKey) {
    throw new Error("Public Key do Mercado Pago não configurada.");
  }

  initMercadoPago(publicKey, {
    locale: "pt-BR",
  });

  initialized = true;
}
