"use client";

import { CardPayment } from "@mercadopago/sdk-react";
import { useEffect, useState } from "react";

import { initializeMercadoPago } from "@/lib/mercado-pago-client";

export default function TesteMercadoPagoPage() {
  const [initialized, setInitialized] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      initializeMercadoPago();
      setInitialized(true);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Erro ao inicializar o Mercado Pago.",
      );
    }
  }, []);

  return (
    <main className="min-h-screen bg-gray-100 px-4 py-10">
      <div className="mx-auto max-w-lg rounded-2xl bg-white p-6 shadow-lg">
        <h1 className="text-center text-2xl font-bold">Ceará Açaí Burguer</h1>

        <p className="mb-6 mt-2 text-center text-gray-500">
          Teste do Checkout Transparente
        </p>

        {error && (
          <div className="rounded-lg bg-red-50 p-4 text-red-700">{error}</div>
        )}

        {initialized && !error && (
          <>
            <div className="mb-6 rounded-lg bg-green-50 p-4 text-green-700">
              Inicialização do SDK solicitada com sucesso.
            </div>

            <div className="mb-6 text-center">
              <p className="text-sm text-gray-500">Valor ilustrativo</p>

              <p className="text-3xl font-bold">R$ 10,00</p>
            </div>

            <CardPayment
              initialization={{
                amount: 10,
              }}
              onReady={() => {
                console.log("Card Payment Brick carregado.");
              }}
              onSubmit={async () => {
                throw new Error(
                  "Processamento desativado nesta página de teste.",
                );
              }}
              onError={(error) => {
                console.error("Erro no Brick:", error);
                setError("Não foi possível carregar ou utilizar o formulário.");
              }}
            />
          </>
        )}
      </div>
    </main>
  );
}
