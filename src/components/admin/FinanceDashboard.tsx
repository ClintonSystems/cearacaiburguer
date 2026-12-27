import "server-only";

import {
  ArrowDownLeft,
  Banknote,
  CircleDollarSign,
  Clock,
  Receipt,
  Wallet,
  XCircle,
} from "lucide-react";
import Link from "next/link";

import CommissionReversalButton from "@/components/admin/CommissionReversalButton";
import CommissionSettingsForm from "@/components/admin/CommissionSettingsForm";
import CommissionSettlementForm from "@/components/admin/CommissionSettlementForm";
import { requireAdmin } from "@/lib/admin-auth";
import { getCommissionFinancialSummary } from "@/lib/commission-financial";
import { canActivateCommissions, requireFinanceSession } from "@/lib/finance-session";
import { db } from "@/lib/prisma";


function currency(cents: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

function formatDate(date: Date | null) {
  if (!date) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(date);
}

function formatRate(rateBps: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(rateBps / 10000);
}

const paymentLabels: Record<string, string> = {
  PIX: "Pix",
  CARD: "Cartão",
  CASH_ON_DELIVERY: "Dinheiro",
};

const statusLabels: Record<string, string> = {
  PENDING: "Pendente",
  RECOGNIZED: "Reconhecida",
  CANCELED: "Cancelada",
};

const statusStyles: Record<string, string> = {
  PENDING: "bg-amber-100 text-amber-800",
  RECOGNIZED: "bg-green-100 text-green-800",
  CANCELED: "bg-red-100 text-red-800",
};

export default async function FinanceDashboard({ owner }: { owner: boolean }) {
  // Esta proteção está no componente que consulta os dados.
  if (owner) {
    await requireFinanceSession();
  } else {
    await requireAdmin();
  }

  const restaurant = await db.restaurant.findFirst({
    select: {
      id: true,
      name: true,
      commissionEnabled: true,
      commissionRateBps: true,
    },
  });

  if (!restaurant) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6">
        Restaurante não encontrado.
      </div>
    );
  }

  const { summary, commissions } =
    await getCommissionFinancialSummary(restaurant.id);

  const settlements = await db.commissionSettlement.findMany({
    where: {
      commission: {
        order: {
          restaurantId: restaurant.id,
        },
      },
    },

    select: {
      id: true,
      amountInCents: true,
      method: true,
      status: true,
      externalReference: true,
      notes: true,
      createdAt: true,
      confirmedAt: true,

      commission: {
        select: {
          id: true,
          orderId: true,
          status: true,
          recognizedAt: true,
        },
      },
    },

    orderBy: {
      createdAt: "desc",
    },

    take: 100,
  });

  const settlementReversals = await db.commissionAdjustment.findMany({
    where: {
      type: "SETTLEMENT_REVERSAL",
      commission: {
        order: {
          restaurantId: restaurant.id,
        },
      },
      externalReference: {
        in: settlements.map((settlement) => settlement.id),
      },
    },

    select: {
      commissionId: true,
      externalReference: true,
      amountInCents: true,
      reason: true,
      createdAt: true,
    },
  });

  const reversalBySettlement = new Map(
    settlementReversals.map((reversal) => [
      reversal.externalReference,
      reversal,
    ]),
  );

  const manualSettlementMethods: string[] = [
    "MANUAL_PIX",
    "BANK_TRANSFER",
    "OTHER",
  ];

  const settlementMethodLabels: Record<string, string> = {
    MANUAL_PIX: "Pix manual",
    BANK_TRANSFER: "Transferência bancária",
    AUTOMATIC_SPLIT: "Split automático",
    ONLINE_COMPENSATION: "Compensação online",
    OTHER: "Outra forma",
  };

  const settlementStatusLabels: Record<string, string> = {
    PENDING: "Pendente",
    CONFIRMED: "Confirmado",
    CANCELED: "Cancelado",
  };

  const cards = [
    {
      title: "Comissões previstas",
      value: summary.pendingInCents,
      description: "Aguardando confirmação do pagamento",
      icon: Clock,
      color: "bg-amber-100 text-amber-700",
    },
    {
      title: "Comissões reconhecidas",
      value: summary.recognizedInCents,
      description: "Valor bruto das comissões reconhecidas",
      icon: CircleDollarSign,
      color: "bg-blue-100 text-blue-700",
    },
    {
      title: "Comissões recebidas",
      value: summary.receivedInCents,
      description: "Repasses confirmados, líquidos de reversões",
      icon: Banknote,
      color: "bg-green-100 text-green-700",
    },
    {
      title: "Saldo a receber",
      value: summary.balanceInCents,
      description: "Saldo líquido após repasses e ajustes",
      icon: Wallet,
      color: "bg-purple-100 text-purple-700",
    },
    {
      title: "Comissões canceladas",
      value: summary.canceledInCents,
      description: "Comissões de pedidos cancelados",
      icon: XCircle,
      color: "bg-red-100 text-red-700",
    },
    {
      title: "Ajustes financeiros",
      value: summary.adjustmentsInCents,
      description: "Estornos e correções sobre comissões",
      icon: ArrowDownLeft,
      color: "bg-gray-100 text-gray-700",
    },
  ];

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">
            {owner ? "Controle financeiro" : "Relatório financeiro"}
          </h2>

          <p className="mt-1 text-sm text-gray-500">
            {owner
              ? "Gerencie as comissões e os repasses do " + restaurant.name + "."
              : "Acompanhe as comissões e os repasses do " + restaurant.name + ". Somente consulta."}
          </p>
        </div>

        {!owner && (
        <Link
          href="/admin/pedidos"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          <Receipt size={18} />
          Ver pedidos
        </Link>
        )}
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-gray-500">
              Comissão configurada
            </p>

            <p className="mt-1 text-3xl font-bold text-gray-900">
              {formatRate(restaurant.commissionRateBps)}
            </p>

            <p className="mt-1 text-xs text-gray-500">
              Acrescentada ao preço original de cada produto, sem incluir o frete.
            </p>
          </div>

          <span
            className={`rounded-full px-4 py-2 text-xs font-semibold ${
              restaurant.commissionEnabled
                ? "bg-green-100 text-green-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            {restaurant.commissionEnabled
              ? "Comissões habilitadas"
              : "Comissões desabilitadas"}
          </span>
        </div>

        {!restaurant.commissionEnabled && (
          <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
            Novos pedidos não estão gerando comissões.
            Os registros financeiros existentes continuam disponíveis.
          </p>
        )}
      </section>

      <section
        aria-label="Indicadores financeiros"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
      >
        {cards.map((card) => {
          const Icon = card.icon;

          return (
            <article
              key={card.title}
              className="min-w-0 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-gray-600">
                  {card.title}
                </h3>

                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${card.color}`}
                >
                  <Icon size={22} />
                </div>
              </div>

              <p className="mt-4 break-words text-2xl font-bold text-gray-900">
                {currency(card.value)}
              </p>

              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                {card.description}
              </p>
            </article>
          );
        })}
      </section>

      <section className="rounded-2xl border border-gray-200 bg-white p-5">
        <h3 className="font-semibold text-gray-900">
          Composição do saldo financeiro
        </h3>

        <div className="mt-4 space-y-3 text-sm">
          <div className="flex justify-between gap-4 text-gray-600">
            <span>Comissões reconhecidas</span>
            <span className="font-semibold">
              {currency(summary.recognizedInCents)}
            </span>
          </div>

          <div className="flex justify-between gap-4 text-gray-600">
            <span>Ajustes sobre comissões</span>
            <span className="font-semibold">
              {currency(summary.adjustmentsInCents)}
            </span>
          </div>

          <div className="flex justify-between gap-4 text-gray-600">
            <span>Repasses líquidos recebidos</span>
            <span className="font-semibold">
              {currency(summary.receivedInCents)}
            </span>
          </div>

          <div className="flex justify-between gap-4 border-t border-gray-200 pt-4 font-bold text-gray-900">
            <span>Saldo líquido</span>
            <span>{currency(summary.balanceInCents)}</span>
          </div>
        </div>

        <p className="mt-4 text-xs text-gray-500">
          Reversões de repasses incluídas nos recebimentos:{" "}
          {currency(summary.settlementAdjustmentsInCents)}.
          Um saldo negativo indica crédito ou possível valor a devolver.
        </p>
      </section>

      <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 p-5">
          <h3 className="text-lg font-bold text-gray-900">
            Histórico de comissões
          </h3>

          <p className="mt-1 text-sm text-gray-500">
            {summary.totalCommissions} registro(s) financeiro(s)
          </p>
        </div>

        {commissions.length === 0 ? (
          <div className="flex flex-col items-center px-5 py-14 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gray-100 text-gray-400">
              <Wallet size={30} />
            </div>

            <h4 className="mt-4 font-semibold text-gray-900">
              Nenhuma comissão registrada
            </h4>

            <p className="mt-2 max-w-sm text-sm text-gray-500">
              As comissões aparecerão aqui quando o sistema estiver
              habilitado e novos pedidos elegíveis forem registrados.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  {[
                    "Pedido",
                    "Pagamento",
                    "Valor original",
                    "Subtotal cobrado",
                    "Frete",
                    "Taxa",
                    "Comissão",
                    "Ajustes",
                    "Recebido",
                    "Saldo",
                    "Situação",
                    "Criado em",
                    "Reconhecido em",
                    ...(owner ? ["Ações"] : []),
                  ].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="px-4 py-4 font-semibold"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y divide-gray-100">
                {commissions.map((commission) => (
                  <tr
                    key={commission.id}
                    className="hover:bg-gray-50"
                  >
                    <td className="px-4 py-4 font-bold text-gray-900">
                      #{commission.orderId}
                    </td>

                    <td className="px-4 py-4 text-gray-600">
                      {paymentLabels[commission.paymentMethod] ??
                        commission.paymentMethod}
                    </td>

                    <td className="px-4 py-4">
                      {commission.baseSubtotalInCents !== null
                        ? currency(commission.baseSubtotalInCents)
                        : "—"}
                    </td>

                    <td className="px-4 py-4">
                      {currency(commission.subtotalInCents)}
                    </td>

                    <td className="px-4 py-4">
                      {currency(commission.deliveryFeeInCents)}
                    </td>

                    <td className="px-4 py-4">
                      {formatRate(commission.rateBps)}
                      <p className="mt-1 text-xs text-gray-400">
                        {commission.baseSubtotalInCents === null
                          ? "Modelo anterior"
                          : "Sobre o preço original"}
                      </p>
                    </td>

                    <td className="px-4 py-4 font-semibold">
                      {currency(commission.amountInCents)}
                    </td>

                    <td className="px-4 py-4">
                      {currency(commission.adjustmentsInCents)}
                    </td>

                    <td className="px-4 py-4 font-semibold text-green-700">
                      {currency(commission.receivedInCents)}
                    </td>

                    <td className="px-4 py-4 font-semibold">
                      {currency(commission.balanceInCents)}
                    </td>

                    <td className="px-4 py-4">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${
                          statusStyles[commission.status] ??
                          "bg-gray-100 text-gray-700"
                        }`}
                      >
                        {statusLabels[commission.status] ??
                          commission.status}
                      </span>
                    </td>

                    <td className="px-4 py-4 text-gray-500">
                      {formatDate(commission.createdAt)}
                    </td>

                    <td className="px-4 py-4 text-gray-500">
                      {formatDate(commission.recognizedAt)}
                    </td>

                    {owner && (
                    <td className="px-4 py-4">
                      {commission.status === "RECOGNIZED" &&
                      commission.availableInCents > 0 ? (
                        <CommissionSettlementForm
                          commissionId={commission.id}
                          orderId={commission.orderId}
                          balanceInCents={commission.availableInCents}
                        />
                      ) : (
                        <span className="text-xs text-gray-400">
                          {commission.status === "RECOGNIZED" &&
                          commission.balanceInCents === 0
                            ? "Quitada"
                            : "Indisponível"}
                        </span>
                      )}
                    </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {owner && (
        <CommissionSettingsForm
          commissionEnabled={restaurant.commissionEnabled}
          commissionRateBps={restaurant.commissionRateBps}
          activationAllowed={canActivateCommissions()}
        />
      )}

      <section className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 p-5">
          <h3 className="text-lg font-bold text-gray-900">
            Histórico de repasses
          </h3>

          <p className="mt-1 text-sm text-gray-500">
            Últimas 100 movimentações financeiras registradas.
          </p>
        </div>

        {settlements.length === 0 ? (
          <div className="flex flex-col items-center px-5 py-14 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gray-100 text-gray-400">
              <Banknote size={30} />
            </div>

            <h4 className="mt-4 font-semibold text-gray-900">
              Nenhum repasse registrado
            </h4>

            <p className="mt-2 max-w-sm text-sm text-gray-500">
              Os recebimentos registrados aparecerão neste histórico.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  {[
                    "Pedido",
                    "Valor",
                    "Método",
                    ...(owner ? ["Referência"] : []),
                    "Situação",
                    "Registrado em",
                    "Confirmado em",
                    ...(owner ? ["Observações"] : []),
                    ...(owner ? ["Ações"] : []),
                  ].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="px-4 py-4 font-semibold"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody className="divide-y divide-gray-100">
                {settlements.map((settlement) => {
                  const reversal = reversalBySettlement.get(settlement.id);

                  const isReversed = Boolean(
                    reversal &&
                    reversal.commissionId === settlement.commission.id &&
                    reversal.amountInCents === -settlement.amountInCents
                  );

                  const canReverse =
                    !reversal &&
                    settlement.status === "CONFIRMED" &&
                    Boolean(settlement.confirmedAt) &&
                    settlement.commission.status === "RECOGNIZED" &&
                    Boolean(settlement.commission.recognizedAt) &&
                    manualSettlementMethods.includes(settlement.method);

                  return (
                  <tr
                    key={settlement.id}
                    className="hover:bg-gray-50"
                  >
                    <td className="px-4 py-4 font-bold text-gray-900">
                      #{settlement.commission.orderId}
                    </td>

                    <td className="px-4 py-4 font-semibold">
                      {currency(settlement.amountInCents)}
                    </td>

                    <td className="px-4 py-4 text-gray-600">
                      {settlementMethodLabels[settlement.method] ??
                        settlement.method}
                    </td>

                    {owner && (
                    <td className="max-w-xs whitespace-normal break-all px-4 py-4 text-gray-600">
                      {settlement.externalReference || "—"}
                    </td>
                    )}

                    <td className="px-4 py-4">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${
                          isReversed
                            ? "bg-red-100 text-red-800"
                            : settlement.status === "CONFIRMED"
                            ? "bg-green-100 text-green-800"
                            : settlement.status === "CANCELED"
                              ? "bg-red-100 text-red-800"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {isReversed
                          ? "Revertido"
                          : settlementStatusLabels[settlement.status] ??
                            settlement.status}
                      </span>
                    </td>

                    <td className="px-4 py-4 text-gray-500">
                      {formatDate(settlement.createdAt)}
                    </td>

                    <td className="px-4 py-4 text-gray-500">
                      {formatDate(settlement.confirmedAt)}
                    </td>

                    {owner && (
                    <td className="max-w-xs whitespace-normal break-words px-4 py-4 text-gray-500">
                      {settlement.notes || "—"}

                      {isReversed && reversal && (
                        <div className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-800">
                          <p className="font-semibold">
                            Reversão registrada
                          </p>

                          <p className="mt-1">
                            {reversal.reason}
                          </p>

                          <p className="mt-1">
                            {formatDate(reversal.createdAt)}
                          </p>

                          <p className="mt-1 font-semibold">
                            {currency(reversal.amountInCents)}
                          </p>
                        </div>
                      )}
                    </td>
                    )}

                    {owner && (
                    <td className="px-4 py-4">
                      {canReverse ? (
                        <CommissionReversalButton
                          settlementId={settlement.id}
                          orderId={settlement.commission.orderId}
                          amountInCents={settlement.amountInCents}
                        />
                      ) : (
                        <span className="text-xs text-gray-400">
                          {isReversed
                            ? "Reversão concluída"
                            : reversal
                              ? "Requer conciliação"
                              : "Indisponível"}
                        </span>
                      )}
                    </td>
                    )}
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="px-1 text-xs leading-relaxed text-gray-500">
        Este painel apresenta exclusivamente o controle das comissões.
        Os valores não representam o faturamento total do restaurante
        nem o saldo bancário do Mercado Pago. O reconhecimento de uma
        comissão não confirma sua transferência financeira.
      </p>
    </div>
  );
}
