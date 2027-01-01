import { FinanceLogoutButton } from "@/components/admin/FinanceAccess";
import FinanceDashboard from "@/components/admin/FinanceDashboard";
import MercadoPagoInvitationPanel from "@/components/admin/MercadoPagoInvitationPanel";
import { requireFinanceSession } from "@/lib/finance-session";

export const dynamic = "force-dynamic";
export const metadata = { title: "Gestão financeira", robots: { index: false, follow: false } };

export default async function FinanceOwnerPage() {
  await requireFinanceSession();
  return (
    <div className="min-h-screen bg-[#f7f7fa] text-gray-900">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <p className="text-sm font-bold text-gray-900">Ceará Açaí Burguer</p>
            <p className="text-xs text-gray-500">Gestão financeira exclusiva</p>
          </div>
          <FinanceLogoutButton />
        </div>
      </header>
      <main className="mx-auto max-w-[1400px] space-y-6 p-4 sm:p-6 lg:p-8">
        <MercadoPagoInvitationPanel />
        <FinanceDashboard owner />
      </main>
    </div>
  );
}
