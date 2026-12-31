export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function cents(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

export function validateSplitFee(
  response: unknown,
  expectedFeeInCents: number,
) {
  if (!Number.isSafeInteger(expectedFeeInCents) || expectedFeeInCents < 0) {
    throw new Error("Comissao esperada invalida.");
  }
  const provider = record(response);
  const rootFeePresent = provider.application_fee != null;
  const rootFee = cents(provider.application_fee);
  const feeDetails = provider.fee_details;
  const marketplaceFees = Array.isArray(feeDetails)
    ? feeDetails.map(record).filter((fee) => fee.type === "application_fee")
    : [];
  const detailFee =
    marketplaceFees.length === 1 ? cents(marketplaceFees[0].amount) : null;
  const feeReported = rootFeePresent || marketplaceFees.length > 0;
  const reportedFee = rootFee ?? detailFee;
  const feeInvalid =
    (feeDetails != null && !Array.isArray(feeDetails)) ||
    (rootFeePresent && rootFee === null) ||
    marketplaceFees.length > 1 ||
    (marketplaceFees.length === 1 && detailFee === null) ||
    (rootFee !== null && detailFee !== null && rootFee !== detailFee);
  const feeMismatch =
    feeInvalid || (feeReported && reportedFee !== expectedFeeInCents);
  const feeConfirmed =
    !feeMismatch && (feeReported || expectedFeeInCents === 0);
  return { feeReported, reportedFee, feeInvalid, feeMismatch, feeConfirmed };
}

type SplitPaymentMethod = "PIX" | "CARD";

export function validateSplitPaidAmount(
  response: unknown,
  expectedAmountInCents: number,
  method: SplitPaymentMethod,
) {
  if (
    !Number.isSafeInteger(expectedAmountInCents) ||
    expectedAmountInCents <= 0
  ) {
    throw new Error("Valor esperado invalido.");
  }
  const provider = record(response);
  const paid = cents(record(provider.transaction_details).total_paid_amount);
  const installments = provider.installments;
  const charges = Array.isArray(provider.charges_details)
    ? provider.charges_details.map(record)
    : [];
  const chargesValid =
    provider.charges_details == null || Array.isArray(provider.charges_details);

  function readCharge(name: string, from: string, to: string) {
    const matches = charges.filter((charge) => {
      const accounts = record(charge.accounts);
      return (
        charge.name === name && accounts.from === from && accounts.to === to
      );
    });
    if (matches.length === 0) return { present: false, valid: true, amount: 0 };
    const charge = matches[0];
    const amounts = record(charge.amounts);
    const original = cents(amounts.original);
    const valid =
      matches.length === 1 &&
      charge.type === "fee" &&
      original !== null &&
      cents(amounts.refunded) === 0;
    return { present: true, valid, amount: valid ? original! : 0 };
  }

  const processing = readCharge("processing_fee", "payer", "mp");
  const transfer = readCharge("financing_transfer", "payer", "collector");
  const financing = readCharge("financing_fee", "collector", "mp");
  const payerProcessingFeeInCents = processing.amount;
  const payerProcessingFeeValid = chargesValid && processing.valid;
  const financingFeeValid =
    chargesValid &&
    transfer.valid &&
    financing.valid &&
    (!transfer.present ||
      (financing.present && transfer.amount === financing.amount));
  const payerFinancingFeeInCents = transfer.amount;
  const isCreditCard =
    method === "CARD" && provider.payment_type_id === "credit_card";
  const isInstallment =
    typeof installments === "number" &&
    Number.isSafeInteger(installments) &&
    installments > 1;
  const exactAmountMatches = paid === expectedAmountInCents;
  const totalWithProcessing = expectedAmountInCents + processing.amount;
  const totalWithFinancing = totalWithProcessing + transfer.amount;
  const amountWithProcessingFeeMatches =
    paid !== null &&
    isCreditCard &&
    payerProcessingFeeValid &&
    financingFeeValid &&
    transfer.amount === 0 &&
    processing.amount > 0 &&
    Number.isSafeInteger(totalWithProcessing) &&
    paid === totalWithProcessing;
  // O financiamento do comprador entra uma unica vez no total.
  // A tarifa collector -> mp comprova a transferencia, mas nao e somada novamente.
  const installmentAmountMatches =
    paid !== null &&
    isCreditCard &&
    isInstallment &&
    payerProcessingFeeValid &&
    financingFeeValid &&
    transfer.present &&
    transfer.amount > 0 &&
    Number.isSafeInteger(totalWithFinancing) &&
    paid === totalWithFinancing;
  const paidMatches =
    exactAmountMatches ||
    amountWithProcessingFeeMatches ||
    installmentAmountMatches;
  return {
    paid,
    paidMatches,
    exactAmountMatches,
    amountWithProcessingFeeMatches,
    installmentAmountMatches,
    payerProcessingFeeInCents,
    payerProcessingFeeValid,
    payerFinancingFeeInCents,
    financingFeeValid,
  };
}
