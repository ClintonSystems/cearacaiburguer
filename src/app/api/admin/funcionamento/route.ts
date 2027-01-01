import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import { authorizeAdmin, validateRequestOrigin } from "@/lib/admin-api";
import { db } from "@/lib/prisma";
import {
  getRestaurantAvailability,
  parseRestaurantAvailabilityUpdate,
} from "@/lib/restaurant-availability";

export const runtime = "nodejs";

export async function PATCH(request: Request) {
  const unauthorized = await authorizeAdmin();
  if (unauthorized) return unauthorized;

  if (!validateRequestOrigin(request)) {
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  }

  const update = parseRestaurantAvailabilityUpdate(
    await request.json().catch(() => null),
  );

  if (!update) {
    return NextResponse.json(
      { error: "Configuração de funcionamento inválida." },
      { status: 400 },
    );
  }

  try {
    // A instalação atual tem um restaurante. Não escolhe um restaurante
    // arbitrário se futuramente o banco passar a ter mais de um.
    const restaurants = await db.restaurant.findMany({
      take: 2,
      select: { id: true },
    });

    if (restaurants.length !== 1) {
      return NextResponse.json(
        { error: "Não foi possível identificar o restaurante." },
        { status: 409 },
      );
    }

    const restaurant = restaurants[0];
    const settings = await db.restaurant.update({
      where: { id: restaurant.id },
      data: update,
      select: { ordersPaused: true, closedWeekdays: true },
    });

    revalidatePath("/admin");
    revalidatePath("/[slug]", "page");
    revalidatePath("/[slug]/menu", "page");
    revalidatePath("/[slug]/menu/[productId]", "page");

    return NextResponse.json(
      {
        settings,
        availability: getRestaurantAvailability(settings, new Date()),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Não foi possível confirmar a alteração." },
      { status: 503 },
    );
  }
}
