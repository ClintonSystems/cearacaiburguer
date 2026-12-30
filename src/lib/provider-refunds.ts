import type {
  MercadoPagoOrderResponse,
} from "@/lib/mercado-pago-transparent";

export interface ConfirmedProviderRefund {
  id: string;
  amountInCents: number;
}

function amount(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^\d+(\.\d{1,2})?$/.test(value)
  ) {
    return null;
  }

  const [whole, fraction = ""] = value.split(".");

  const cents =
    Number(whole) * 100 +
    Number(fraction.padEnd(2, "0"));

  return Number.isSafeInteger(cents)
    ? cents
    : null;
}

export function readConfirmedProviderRefunds(
  provider: MercadoPagoOrderResponse,
  providerPaymentId: string,
  principalInCents: number,
  mode: "partial" | "full",
) {
  const payments = provider.transactions?.payments;

  const entry =
    Array.isArray(payments) && payments.length === 1
      ? payments[0]
      : null;

  const expectedStatus =
    mode === "partial" ? "processed" : "refunded";

  const expectedDetail =
    mode === "partial" ? "partially_refunded" : "refunded";

  if (
    !entry ||
    entry.id !== providerPaymentId ||
    provider.status !== expectedStatus ||
    provider.status_detail !== expectedDetail ||
    entry.status !== expectedStatus ||
    entry.status_detail !== expectedDetail
  ) {
    return null;
  }

  const orderPaid = amount(provider.total_paid_amount);
  const paymentPaid = amount(entry.paid_amount);
  const refunded = amount(entry.refunded_amount);

  if (
    !Number.isSafeInteger(principalInCents) ||
    principalInCents <= 0 ||
    orderPaid === null ||
    paymentPaid === null ||
    refunded === null ||
    orderPaid < principalInCents ||
    paymentPaid < principalInCents ||
    Math.abs(orderPaid - paymentPaid) > 1 ||
    refunded <= 0 ||
    (
      mode === "partial"
        ? refunded >= Math.min(orderPaid, paymentPaid)
        : refunded !== paymentPaid
    )
  ) {
    return null;
  }

  const refunds = provider.transactions?.refunds;

  if (
    !Array.isArray(refunds) ||
    refunds.length === 0 ||
    refunds.length > 1000
  ) {
    return null;
  }

  const ids = new Set<string>();
  const items: ConfirmedProviderRefund[] = [];
  let cumulative = 0;

  for (const refund of refunds) {
    if (!refund || typeof refund !== "object") {
      return null;
    }

    const cents = amount(refund.amount);

    if (
      typeof refund.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(refund.id) ||
      ids.has(refund.id) ||
      refund.transaction_id !== providerPaymentId ||
      (
        refund.status !== "processed" &&
        refund.status !== "failed"
      ) ||
      cents === null ||
      cents <= 0 ||
      cents > 2147483647
    ) {
      return null;
    }

    ids.add(refund.id);

    // Tentativas recusadas podem permanecer no histórico.
    // Validamos sua identidade, mas não contabilizamos
    // valores que não foram efetivamente reembolsados.
    if (refund.status === "failed") {
      continue;
    }

    cumulative += cents;

    if (!Number.isSafeInteger(cumulative)) {
      return null;
    }

    items.push({
      id: refund.id,
      amountInCents: cents,
    });
  }

  if (items.length === 0 || cumulative !== refunded) {
    return null;
  }

  return {
    items,
    totalRefundedInCents: refunded,
    exactPrincipal:
      orderPaid === principalInCents &&
      paymentPaid === principalInCents,
  };
}
