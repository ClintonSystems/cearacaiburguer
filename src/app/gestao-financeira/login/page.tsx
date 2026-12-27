import { redirect } from "next/navigation";

import { FinanceLoginForm } from "@/components/admin/FinanceAccess";
import { isFinanceAuthenticated } from "@/lib/finance-session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Acesso financeiro", robots: { index: false, follow: false } };

export default async function FinanceLoginPage() {
  if (await isFinanceAuthenticated()) redirect("/gestao-financeira");
  return <FinanceLoginForm />;
}
