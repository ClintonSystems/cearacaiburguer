import { NextResponse } from "next/server";

import {
  authorizeFinance,
  validateFinanceOrigin,
} from "@/lib/finance-api";
import {
  verifyFinancePassword,
} from "@/lib/finance-auth";
import { canActivateCommissions } from "@/lib/finance-session";
import { db } from "@/lib/prisma";

export const runtime = "nodejs";

export async function PATCH(request: Request) {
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
      typeof body !== "object" ||
      Array.isArray(body) ||
      "commissionEnabled" in body ||
      typeof body.commissionRateBps !== "number" ||
      typeof body.password !== "string" ||
      body.confirmed !== true
    ) {
      return NextResponse.json(
        { error: "Configuração financeira inválida." },
        { status: 400 },
      );
    }

    if (!verifyFinancePassword(body.password)) {
      return NextResponse.json(
        { error: "Autorização financeira inválida." },
        { status: 403 },
      );
    }

    const rate = body.commissionRateBps;

    if (
      !Number.isSafeInteger(rate) ||
      rate < 1000 ||
      rate > 1500
    ) {
      return NextResponse.json(
        {
          error: "A comissão deve estar entre 10% e 15%.",
        },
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

    const configuration = await db.restaurant.update({
      where: {
        id: restaurant.id,
      },

      data: {
        ...(canActivateCommissions()
          ? { commissionEnabled: true }
          : {}),
        commissionRateBps: rate,
      },

      select: {
        id: true,
        commissionEnabled: true,
        commissionRateBps: true,
      },
    });

    return NextResponse.json({
      message: "Configuração financeira atualizada!",
      configuration,
    });
  } catch (error) {
    console.error(
      "Erro ao atualizar configuração financeira:",
      error,
    );

    return NextResponse.json(
      {
        error:
          "Não foi possível atualizar a configuração financeira.",
      },
      { status: 500 },
    );
  }
}
