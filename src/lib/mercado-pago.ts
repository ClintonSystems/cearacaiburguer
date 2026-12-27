import "server-only";

export interface CreateCheckoutInput {
  orderId: number;
  orderAccessToken: string;
  slug: string;
}

// Mantido para compatibilidade com chamadas antigas.
// Nenhuma nova preferência de Checkout Pro será criada.
export async function createMercadoPagoCheckout(
  input: CreateCheckoutInput,
): Promise<{ checkoutUrl: string; preferenceId: string }> {
  void input;

  throw new Error(
    "Checkout Pro desativado. Utilize o Checkout Transparente.",
  );
}
