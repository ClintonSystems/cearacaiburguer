import { CommissionSettlementMethod } from "@prisma/client";
import { NextResponse } from "next/server";

import {
  registerCommissionSettlement,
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
      typeof body.commissionId !== "string" ||
      typeof body.amountInCents !== "number" ||
      typeof body.method !== "string" ||
      typeof body.externalReference !== "string" ||
      (
        body.notes !== undefined &&
        typeof body.notes !== "string"
      )
    ) {
      return NextResponse.json(
        { error: "Dados do repasse inválidos." },
        { status: 400 },
      );
    }

    const commissionId = body.commissionId.trim();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        commissionId,
      )
    ) {
      return NextResponse.json(
        { error: "Identificador da comissão inválido." },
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

    const result = await registerCommissionSettlement({
      restaurantId: restaurant.id,
      commissionId,
      amountInCents: body.amountInCents,
      method: body.method as CommissionSettlementMethod,
      externalReference: body.externalReference,
      notes: body.notes,
    });

    return NextResponse.json(
      {
        message: result.alreadyRegistered
          ? "Repasse já registrado anteriormente."
          : "Repasse registrado com sucesso!",

        settlement: result.settlement,

        alreadyRegistered: result.alreadyRegistered,
      },

      {
        status: result.alreadyRegistered ? 200 : 201,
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
      "Erro ao registrar repasse financeiro:",
      error,
    );

    return NextResponse.json(
      {
        error: "Não foi possível registrar o repasse.",
      },
      { status: 500 },
    );
  }
}
