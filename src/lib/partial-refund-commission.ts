interface PartialCommissionInput {
  originalCommissionInCents: number;
  originalProductTotalInCents: number;
  previousRefundedProductsInCents: number;
  newRefundedProductsInCents: number;
}

export function calculatePartialCommissionReversal({
  originalCommissionInCents,
  originalProductTotalInCents,
  previousRefundedProductsInCents,
  newRefundedProductsInCents,
}: PartialCommissionInput) {
  const values = [
    originalCommissionInCents,
    originalProductTotalInCents,
    previousRefundedProductsInCents,
    newRefundedProductsInCents,
  ];

  if (
    values.some(
      (value) => !Number.isSafeInteger(value) || value < 0,
    ) ||
    originalProductTotalInCents <= 0 ||
    originalCommissionInCents > originalProductTotalInCents ||
    previousRefundedProductsInCents > originalProductTotalInCents ||
    newRefundedProductsInCents >
      originalProductTotalInCents - previousRefundedProductsInCents
  ) {
    throw new Error("Valores inválidos para reversão proporcional.");
  }

  const cumulativeRefundedProductsInCents =
    previousRefundedProductsInCents + newRefundedProductsInCents;

  // BigInt evita imprecisão na multiplicação de valores em centavos.
  // O arredondamento considera o valor acumulado dos reembolsos.

  function proportionalReversal(refundedInCents: number) {
    const numerator =
      BigInt(originalCommissionInCents) * BigInt(refundedInCents);

    const denominator = BigInt(originalProductTotalInCents);

    return Number(
      (numerator * BigInt(2) + denominator) /
      (denominator * BigInt(2)),
    );
  }

  const previousReversalInCents = proportionalReversal(
    previousRefundedProductsInCents,
  );

  const cumulativeReversalInCents = proportionalReversal(
    cumulativeRefundedProductsInCents,
  );

  const difference =
    cumulativeReversalInCents - previousReversalInCents;

  return {
    cumulativeRefundedProductsInCents,
    previousReversalInCents,
    cumulativeReversalInCents,
    adjustmentInCents: difference === 0 ? 0 : -difference,
    remainingCommissionInCents:
      originalCommissionInCents - cumulativeReversalInCents,
  };
}
