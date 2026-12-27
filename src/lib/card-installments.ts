export const MAX_CARD_INSTALLMENTS = 12;

export function isValidCardInstallments(
  paymentType: unknown,
  installments: unknown,
): installments is number {
  if (
    typeof installments !== "number" ||
    !Number.isSafeInteger(installments) ||
    installments < 1
  ) {
    return false;
  }

  if (paymentType === "debit_card") {
    return installments === 1;
  }

  if (paymentType === "credit_card") {
    return installments <= MAX_CARD_INSTALLMENTS;
  }

  return false;
}
