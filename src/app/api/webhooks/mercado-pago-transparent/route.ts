import {
  createHmac,
  timingSafeEqual,
} from "node:crypto";

import { NextResponse } from "next/server";

import {
  reconcileTransparentPayment,
} from "@/lib/payment-reconciliation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validateSignature(
  request: Request,
  dataId: string,
  secret: string,
) {
  const signature =
    request.headers.get("x-signature");

  const requestId =
    request.headers.get("x-request-id");

  if (!signature || !requestId) {
    return false;
  }

  const parts = signature
    .split(",")
    .map((part) => part.trim());

  const timestamps = parts.filter(
    (part) => part.startsWith("ts="),
  );

  const hashes = parts.filter(
    (part) => part.startsWith("v1="),
  );

  if (
    timestamps.length !== 1 ||
    hashes.length !== 1
  ) {
    return false;
  }

  const timestamp = timestamps[0].slice(3);
  const hash = hashes[0].slice(3);

  if (
    !/^\d{10,13}$/.test(timestamp) ||
    !/^[a-fA-F0-9]{64}$/.test(hash)
  ) {
    return false;
  }

  const manifest =
    `id:${dataId.toLowerCase()};` +
    `request-id:${requestId};` +
    `ts:${timestamp};`;

  const expected = createHmac("sha256", secret)
    .update(manifest)
    .digest();

  const received = Buffer.from(hash, "hex");

  return (
    expected.length === received.length &&
    timingSafeEqual(expected, received)
  );
}

export async function POST(request: Request) {
  const secret =
    process.env.MP_TRANSPARENT_WEBHOOK_SECRET?.trim();

  if (!secret) {
    return NextResponse.json(
      { error: "Webhook não configurado." },
      { status: 503 },
    );
  }

  const url = new URL(request.url);

  const dataId = url.searchParams.get("data.id");

  if (
    !dataId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(dataId)
  ) {
    return NextResponse.json(
      { error: "Identificador inválido." },
      { status: 400 },
    );
  }

  if (!validateSignature(request, dataId, secret)) {
    return NextResponse.json(
      { error: "Assinatura inválida." },
      { status: 401 },
    );
  }

  try {
    const body = await request.json();

    if (body?.type !== "order") {
      return NextResponse.json({
        received: true,
        ignored: true,
      });
    }

    if (
      typeof body.data?.id !== "string" ||
      body.data.id !== dataId
    ) {
      return NextResponse.json(
        { error: "Notificação inconsistente." },
        { status: 400 },
      );
    }

    const result =
      await reconcileTransparentPayment(dataId);

    if (
      "reconciliationRequired" in result &&
      result.reconciliationRequired === true
    ) {
      console.warn(
        "Webhook exige conciliacao financeira:",
        dataId,
      );

      return NextResponse.json(
        {
          received: true,
          reconciliationRequired: true,
        },
        { status: 503 },
      );
    }

    return NextResponse.json({
      received: true,
      ...result,
    });
  } catch {
    console.error(
      "Falha na conciliação do Checkout Transparente.",
      dataId,
    );

    // Não confirmar o recebimento bem-sucedido
    // quando a conciliação falhar.

    return NextResponse.json(
      {
        error:
          "Não foi possível processar a notificação.",
      },
      { status: 503 },
    );
  }
}
