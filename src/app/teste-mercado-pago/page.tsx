import { notFound } from "next/navigation";

import TesteMercadoPagoClient from "./TesteMercadoPagoClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Teste Mercado Pago",
  robots: {
    index: false,
    follow: false,
  },
};

export default function TesteMercadoPagoPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }

  return <TesteMercadoPagoClient />;
}
