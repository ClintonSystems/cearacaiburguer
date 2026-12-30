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

  const received = Buffer.from(hash, "hex");

  function matchesSignature(id: string) {
    const manifest =
      `id:${id};` +
      `request-id:${requestId};` +
      `ts:${timestamp};`;

    const expected = createHmac("sha256", secret)
      .update(manifest)
      .digest();

    return (
      expected.length === received.length &&
      timingSafeEqual(expected, received)
    );
  }

  // Formato utilizado pelas notificações automáticas.
  if (matchesSignature(dataId.toLowerCase())) {
    return true;
  }

  // Compatibilidade exclusiva com o simulador
  // da homologação local.
  if (
    process.env.NODE_ENV !== "development" ||
    !/^ORDTST[A-Z0-9]+$/.test(dataId)
  ) {
    return false;
  }

  try {
    const database = new URL(
      process.env.DATABASE_URL || ""
    );

    const direct = new URL(
      process.env.DIRECT_URL || ""
    );

    const isolatedSandbox =
      database.hostname ===
        "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech" &&
      direct.hostname ===
        "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech" &&
      database.pathname === "/neondb" &&
      direct.pathname === "/neondb" &&
      process.env.MP_ACCESS_TOKEN === "disabled-for-sandbox";

    return (
      isolatedSandbox &&
      matchesSignature(dataId)
    );
  } catch {
    return false;
  }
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

  const dataIds = url.searchParams.getAll("data.id");
  const dataId = dataIds[0];

  if (
    dataIds.length !== 1 ||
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
