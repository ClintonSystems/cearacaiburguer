import { NextResponse } from "next/server";

import {
  reverseCommissionSettlement,
} from "@/lib/commission-reversal";
import {
  SettlementError,
} from "@/lib/commission-settlement";
import {
  authorizeFinance,
  validateFinanceOrigin,
} from "@/lib/finance-api";
import { db } from "@/lib/prisma";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const unauthorized = await authorizeFinance();

  if (unauthorized) return unauthorized;

  if (!validateFinanceOrigin(request)) {
    return NextResponse.json(
      { error: "Origem da requisição inválida." },
      { status: 403 },
    );
  }

  try {
    const body = await request.json().catch(() => null);

    if (
      !body ||
      typeof body.settlementId !== "string" ||
      typeof body.reason !== "string" ||
      body.confirmed !== true
    ) {
      return NextResponse.json(
        { error: "Dados da reversão inválidos." },
        { status: 400 },
      );
    }

    const settlementId = body.settlementId.trim();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        settlementId,
      )
    ) {
      return NextResponse.json(
        { error: "Identificador do repasse inválido." },
        { status: 400 },
      );
    }

    const restaurant = await db.restaurant.findFirst({
      select: {
        id: true,
      },
    });

    if (!restaurant) {
      return NextResponse.json(
        { error: "Restaurante não encontrado." },
        { status: 404 },
      );
    }

    const result = await reverseCommissionSettlement({
      restaurantId: restaurant.id,
      settlementId,
      reason: body.reason,
    });

    return NextResponse.json(
      {
        message: result.alreadyReversed
          ? "Reversão já registrada anteriormente."
          : "Repasse revertido com sucesso!",

        adjustment: result.adjustment,

        alreadyReversed: result.alreadyReversed,
      },

      {
        status: result.alreadyReversed ? 200 : 201,
      },
    );
  } catch (error) {
    if (error instanceof SettlementError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }

    console.error(
      "Erro ao reverter repasse financeiro:",
      error,
    );

    return NextResponse.json(
      { error: "Não foi possível registrar a reversão." },
      { status: 500 },
    );
  }
}
