import "server-only";

import { createHash } from "node:crypto";

import {
  CommissionAdjustmentType,
  CommissionSettlementMethod,
  CommissionSettlementStatus,
  CommissionStatus,
  Prisma,
} from "@prisma/client";

import { db } from "@/lib/prisma";

const MANUAL_METHODS: CommissionSettlementMethod[] = [
  CommissionSettlementMethod.MANUAL_PIX,
  CommissionSettlementMethod.BANK_TRANSFER,
  CommissionSettlementMethod.OTHER,
];

interface SettlementInput {
  restaurantId: string;
  commissionId: string;
  amountInCents: number;
  method: CommissionSettlementMethod;
  externalReference: string;
  notes?: string;
}

export class SettlementError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "SettlementError";
  }
}

export async function registerCommissionSettlement(
  input: SettlementInput,
) {
  const reference = input.externalReference.trim();
  const notes = input.notes?.trim() || null;

  if (
    !Number.isSafeInteger(input.amountInCents) ||
    input.amountInCents <= 0 ||
    input.amountInCents > 2147483647
  ) {
    throw new SettlementError("Valor do repasse inválido.");
  }

  if (!MANUAL_METHODS.includes(input.method)) {
    throw new SettlementError("Forma de repasse inválida.");
  }

  if (reference.length < 3 || reference.length > 200) {
    throw new SettlementError(
      "Informe uma referência de 3 a 200 caracteres.",
    );
  }

  if (notes && notes.length > 1000) {
    throw new SettlementError(
      "As observações devem ter até 1000 caracteres.",
    );
  }

  const idempotencyKey =
    "manual-settlement:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          input.restaurantId,
          input.method,
          reference,
        ]),
      )
      .digest("hex");

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(
        async (tx) => {
          const commission = await tx.commission.findFirst({
            where: {
              id: input.commissionId,
              order: {
                restaurantId: input.restaurantId,
              },
            },

            include: {
              order: {
                select: {
                  paymentIntegration: true,
                },
              },
              settlements: true,
              adjustments: true,
            },
          });

          if (!commission) {
            throw new SettlementError(
              "Comissão não encontrada.",
              404,
            );
          }

          if (
            commission.order.paymentIntegration ===
            "CHECKOUT_TRANSPARENT_SPLIT"
          ) {
            throw new SettlementError(
              "Comissoes Split nao permitem repasses manuais.",
              409,
            );
          }

          const existing =
            await tx.commissionSettlement.findUnique({
              where: {
                idempotencyKey,
              },
            });

          if (existing) {
            if (
              existing.commissionId !== commission.id ||
              existing.amountInCents !== input.amountInCents ||
              existing.method !== input.method ||
              existing.externalReference !== reference ||
              existing.notes !== notes ||
              existing.status !==
                CommissionSettlementStatus.CONFIRMED
            ) {
              throw new SettlementError(
                "Referência já utilizada em outro registro.",
                409,
              );
            }

            return {
              settlement: existing,
              alreadyRegistered: true,
            };
          }

          if (
            commission.status !== CommissionStatus.RECOGNIZED ||
            !commission.recognizedAt
          ) {
            throw new SettlementError(
              "Somente comissões reconhecidas podem receber repasses.",
              409,
            );
          }

          // Não liberar novos repasses durante revisão de reembolso.

          const pendingRefundReview = await tx.payment.findFirst({
            where: {
              orderId: commission.orderId,
              OR: [
                { refundReviewRequired: true },
                {
                  refunds: {
                    some: {
                      classificationStatus: "PENDING_REVIEW",
                    },
                  },
                },
              ],
            },
            select: { id: true },
          });

          if (pendingRefundReview) {
            throw new SettlementError(
              "Existe um reembolso aguardando conciliação financeira.",
              409,
            );
          }

          const receivedInCents = commission.settlements
            .filter(
              (settlement) =>
                settlement.status ===
                CommissionSettlementStatus.CONFIRMED,
            )
            .reduce(
              (sum, settlement) =>
                sum + settlement.amountInCents,
              0,
            );

          const pendingInCents = commission.settlements
            .filter(
              (settlement) =>
                settlement.status ===
                CommissionSettlementStatus.PENDING,
            )
            .reduce(
              (sum, settlement) =>
                sum + settlement.amountInCents,
              0,
            );

          const adjustmentsInCents = commission.adjustments
            .filter(
              (adjustment) =>
                adjustment.type !==
                CommissionAdjustmentType.SETTLEMENT_REVERSAL,
            )
            .reduce(
              (sum, adjustment) =>
                sum + adjustment.amountInCents,
              0,
            );

          const reversalsInCents = commission.adjustments
            .filter(
              (adjustment) =>
                adjustment.type ===
                CommissionAdjustmentType.SETTLEMENT_REVERSAL,
            )
            .reduce(
              (sum, adjustment) =>
                sum + adjustment.amountInCents,
              0,
            );

          const netReceivedInCents =
            receivedInCents + reversalsInCents;

          const balanceInCents =
            commission.amountInCents +
            adjustmentsInCents -
            netReceivedInCents;

          const availableInCents =
            balanceInCents - pendingInCents;

          if (
            !Number.isSafeInteger(availableInCents) ||
            netReceivedInCents < 0
          ) {
            throw new SettlementError(
              "Saldo inconsistente. Necessária conciliação financeira.",
              409,
            );
          }

          if (
            availableInCents <= 0 ||
            input.amountInCents > availableInCents
          ) {
            throw new SettlementError(
              "O valor informado supera o saldo disponível.",
              409,
            );
          }

          const settlement =
            await tx.commissionSettlement.create({
              data: {
                commissionId: commission.id,
                amountInCents: input.amountInCents,
                method: input.method,
                status: CommissionSettlementStatus.CONFIRMED,
                idempotencyKey,
                externalReference: reference,
                notes,
                confirmedAt: new Date(),
              },
            });

          return {
            settlement,
            alreadyRegistered: false,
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
    "Não foi possível registrar o repasse.",
    409,
  );
}
