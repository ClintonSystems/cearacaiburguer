import "server-only";

import {
  CommissionAdjustmentType,
  CommissionSettlementMethod,
  CommissionSettlementStatus,
  CommissionStatus,
  Prisma,
} from "@prisma/client";

import { SettlementError } from "@/lib/commission-settlement";
import { db } from "@/lib/prisma";

interface ReversalInput {
  restaurantId: string;
  settlementId: string;
  reason: string;
}

const MANUAL_METHODS: CommissionSettlementMethod[] = [
  CommissionSettlementMethod.MANUAL_PIX,
  CommissionSettlementMethod.BANK_TRANSFER,
  CommissionSettlementMethod.OTHER,
];

export async function reverseCommissionSettlement(
  input: ReversalInput,
) {
  const reason = input.reason.trim();

  if (reason.length < 5 || reason.length > 1000) {
    throw new SettlementError(
      "Informe um motivo de 5 a 1000 caracteres.",
    );
  }

  const idempotencyKey =
    `settlement-reversal:${input.settlementId}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          const settlement =
            await tx.commissionSettlement.findFirst({
              where: {
                id: input.settlementId,
                commission: {
                  order: {
                    restaurantId: input.restaurantId,
                  },
                },
              },

              include: {
                commission: {
                  include: {
                    settlements: true,
                    adjustments: true,
                  },
                },
              },
            });

          if (!settlement) {
            throw new SettlementError(
              "Repasse não encontrado.",
              404,
            );
          }

          const existing =
            await tx.commissionAdjustment.findUnique({
              where: {
                idempotencyKey,
              },
            });

          if (existing) {
            if (
              existing.commissionId !== settlement.commissionId ||
              existing.type !==
                CommissionAdjustmentType.SETTLEMENT_REVERSAL ||
              existing.amountInCents !== -settlement.amountInCents ||
              existing.externalReference !== settlement.id ||
              existing.reason !== reason
            ) {
              throw new SettlementError(
                "O repasse já possui uma reversão registrada.",
                409,
              );
            }

            return {
              adjustment: existing,
              alreadyReversed: true,
            };
          }

          if (
            settlement.status !==
              CommissionSettlementStatus.CONFIRMED ||
            !settlement.confirmedAt
          ) {
            throw new SettlementError(
              "Somente repasses confirmados podem ser revertidos.",
              409,
            );
          }

          if (!MANUAL_METHODS.includes(settlement.method)) {
            throw new SettlementError(
              "Este método exige conciliação com o provedor financeiro.",
              409,
            );
          }

          if (
            settlement.commission.status !==
              CommissionStatus.RECOGNIZED ||
            !settlement.commission.recognizedAt
          ) {
            throw new SettlementError(
              "A comissão não está reconhecida.",
              409,
            );
          }

          if (
            !Number.isSafeInteger(settlement.amountInCents) ||
            settlement.amountInCents <= 0
          ) {
            throw new SettlementError(
              "Valor original do repasse inválido.",
              409,
            );
          }

          const confirmedSettlements =
            settlement.commission.settlements.filter(
              (item) =>
                item.status ===
                CommissionSettlementStatus.CONFIRMED,
            );

          const reversals =
            settlement.commission.adjustments.filter(
              (item) =>
                item.type ===
                CommissionAdjustmentType.SETTLEMENT_REVERSAL,
            );

          const reversedIds = new Set<string>();

          for (const reversal of reversals) {
            const original = confirmedSettlements.find(
              (item) =>
                item.id === reversal.externalReference,
            );

            if (
              !original ||
              reversal.amountInCents !== -original.amountInCents ||
              reversedIds.has(original.id)
            ) {
              throw new SettlementError(
                "Histórico de reversões inconsistente. Necessária conciliação.",
                409,
              );
            }

            reversedIds.add(original.id);
          }

          if (reversedIds.has(settlement.id)) {
            throw new SettlementError(
              "Este repasse já foi revertido.",
              409,
            );
          }

          const receivedInCents =
            confirmedSettlements.reduce(
              (sum, item) => sum + item.amountInCents,
              0,
            );

          const reversedInCents = reversals.reduce(
            (sum, item) => sum + item.amountInCents,
            0,
          );

          const netReceivedInCents =
            receivedInCents + reversedInCents;

          if (
            !Number.isSafeInteger(netReceivedInCents) ||
            netReceivedInCents < settlement.amountInCents
          ) {
            throw new SettlementError(
              "O valor da reversão supera o total líquido recebido.",
              409,
            );
          }

          const adjustment =
            await tx.commissionAdjustment.create({
              data: {
                commissionId: settlement.commissionId,

                amountInCents:
                  -settlement.amountInCents,

                type:
                  CommissionAdjustmentType.SETTLEMENT_REVERSAL,

                reason,

                externalReference: settlement.id,

                idempotencyKey,
              },
            });

          return {
            adjustment,
            alreadyReversed: false,
          };
        },

        {
          isolationLevel:
            Prisma.TransactionIsolationLevel.Serializable,

          maxWait: 5000,
          timeout: 10000,
        },
      );
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2034", "P2002"].includes(error.code);

      if (!retryable) {
        throw error;
      }

      if (attempt === 2) {
        throw new SettlementError(
          "Conflito financeiro. Tente novamente.",
          409,
        );
      }
    }
  }

  throw new SettlementError(
    "Não foi possível registrar a reversão.",
    409,
  );
}
