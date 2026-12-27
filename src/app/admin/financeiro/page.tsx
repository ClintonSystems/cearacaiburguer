import FinanceDashboard from "@/components/admin/FinanceDashboard";

export const dynamic = "force-dynamic";

export default function FinanceiroPage() {
  return <FinanceDashboard owner={false} />;
}
