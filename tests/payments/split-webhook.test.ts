import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  handleSplitWebhook,
  readSplitWebhookReference,
} from "../../src/lib/mercado-pago-split-webhook";

const SECRET = "unit-test-only-not-a-real-secret";
const NOW = 1760000000000;
const ID = "1234567890";
const REQUEST_ID = "8aa57d72-e50e-4fd9-b2bb-3d20431fc004";
const URL = "http://localhost/api/webhooks/mercado-pago-split";

function signedRequest(
  options: {
    query?: string;
    signedId?: string;
    body?: unknown;
    raw?: string;
    timestamp?: string;
    signature?: string | null;
    requestId?: string | null;
    contentType?: string;
    signatureSuffix?: string;
    signingSecret?: string;
  } = {},
) {
  const query = options.query ?? `data.id=${ID}&type=payment`;
  const ts = options.timestamp ?? String(NOW / 1000);
  const signature = createHmac("sha256", options.signingSecret ?? SECRET)
    .update(`id:${options.signedId ?? ID};request-id:${REQUEST_ID};ts:${ts};`)
    .digest("hex");

  const headers = new Headers({
    "content-type": options.contentType ?? "application/json",
  });
  if (options.requestId !== null)
    headers.set("x-request-id", options.requestId ?? REQUEST_ID);
  if (options.signature !== null)
    headers.set(
      "x-signature",
      options.signature ??
        `ts=${ts},v1=${signature}${options.signatureSuffix ?? ""}`,
    );

  return new Request(`${URL}?${query}`, {
    method: "POST",
    headers,
    body:
      options.raw ??
      JSON.stringify(options.body ?? { type: "payment", data: { id: ID } }),
  });
}

function harness(
  result: { recognized: boolean; reconciliationRequired?: boolean } | Error = {
    recognized: true,
  },
) {
  const calls: string[] = [];
  const deps = {
    enabled: true,
    secret: SECRET,
    now: () => NOW,
    reconcile: async (id: string) => {
      calls.push(id);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { calls, deps };
}

test("assinatura valida em segundos encaminha exclusivamente o ID assinado", async () => {
  const { calls, deps } = harness();
  const response = await handleSplitWebhook(signedRequest(), deps);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true, recognized: true });
  assert.deepEqual(calls, [ID]);
});

test("assinatura valida em milissegundos", async () => {
  const { calls, deps } = harness();
  assert.equal(
    (await handleSplitWebhook(signedRequest({ timestamp: String(NOW) }), deps))
      .status,
    200,
  );
  assert.deepEqual(calls, [ID]);
});

test("ID numerico seguro no corpo", async () => {
  const { calls, deps } = harness();
  assert.equal(
    (
      await handleSplitWebhook(
        signedRequest({ body: { type: "payment", data: { id: Number(ID) } } }),
        deps,
      )
    ).status,
    200,
  );
  assert.deepEqual(calls, [ID]);
});

test("nao confia no valor, vendedor ou status do corpo", async () => {
  const { calls, deps } = harness({ recognized: false });
  const response = await handleSplitWebhook(
    signedRequest({
      body: {
        type: "payment",
        data: { id: ID },
        status: "approved",
        user_id: 1,
        live_mode: true,
        transaction_amount: 0,
      },
    }),
    deps,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    received: true,
    recognized: false,
  });
  assert.deepEqual(calls, [ID]);
});

test("reenvio antigo assinado consulta novamente sem criar cobranca", async () => {
  const { calls, deps } = harness({ recognized: false });
  const options = { timestamp: String(NOW / 1000 - 3600) };
  for (let i = 0; i < 2; i++) {
    assert.equal(
      (await handleSplitWebhook(signedRequest(options), deps)).status,
      200,
    );
  }
  assert.deepEqual(calls, [ID, ID]);
});

test("outro topico autenticado nao chega a conciliacao", async () => {
  const { calls, deps } = harness();
  const response = await handleSplitWebhook(
    signedRequest({ body: { type: "order", data: { id: ID } } }),
    deps,
  );
  assert.deepEqual(await response.json(), { received: true, ignored: true });
  assert.deepEqual(calls, []);
});

const invalidCases: Array<
  [string, Parameters<typeof signedRequest>[0], number]
> = [
  ["assinatura ausente", { signature: null }, 401],
  ["request-id ausente", { requestId: null }, 401],
  ["request-id alterado", { requestId: "different" }, 401],
  ["segredo incorreto", { signingSecret: "outro-segredo" }, 401],
  ["hash malformado", { signature: "ts=1760000000,v1=xyz" }, 401],
  ["timestamp duplicado", { signatureSuffix: ",ts=1760000000" }, 401],
  ["hash duplicado", { signatureSuffix: ",v1=" + "0".repeat(64) }, 401],
  ["timestamp invalido", { timestamp: "12345" }, 401],
  ["timestamp futuro", { timestamp: String(NOW / 1000 + 301) }, 401],
  ["data.id ausente", { query: "type=payment" }, 400],
  ["data.id duplicado", { query: `data.id=${ID}&data.id=${ID}` }, 400],
  ["ID nao canonico", { query: "data.id=01" }, 400],
  ["ID alterado", { query: "data.id=999" }, 401],
  [
    "ID do corpo divergente",
    { body: { type: "payment", data: { id: "999" } } },
    400,
  ],
  ["ID do corpo ausente", { body: { type: "payment" } }, 400],
  ["topico ausente", { body: { data: { id: ID } } }, 400],
  ["JSON invalido", { raw: "{" }, 400],
  ["corpo muito grande", { raw: "x".repeat(16385) }, 413],
  ["content-type invalido", { contentType: "text/plain" }, 415],
];

for (const [name, options, status] of invalidCases) {
  test(name, async () => {
    const { calls, deps } = harness();
    assert.equal(
      (await handleSplitWebhook(signedRequest(options), deps)).status,
      status,
    );
    assert.deepEqual(calls, []);
  });
}

test("flag desativada bloqueia mesmo evento assinado", async () => {
  const { calls, deps } = harness();
  assert.equal(
    (await handleSplitWebhook(signedRequest(), { ...deps, enabled: false }))
      .status,
    503,
  );
  assert.deepEqual(calls, []);
});

test("segredo ausente bloqueia o webhook", async () => {
  const { calls, deps } = harness();
  assert.equal(
    (await handleSplitWebhook(signedRequest(), { ...deps, secret: " " }))
      .status,
    503,
  );
  assert.deepEqual(calls, []);
});

test("falha temporaria retorna 503 para permitir reenvio", async () => {
  const { calls, deps } = harness(new Error("erro privado"));
  const response = await handleSplitWebhook(signedRequest(), deps);
  assert.equal(response.status, 503);
  assert.equal((await response.text()).includes("erro privado"), false);
  assert.deepEqual(calls, [ID]);
});

test("divergencia financeira retorna 503", async () => {
  const { calls, deps } = harness({
    recognized: false,
    reconciliationRequired: true,
  });
  const response = await handleSplitWebhook(signedRequest(), deps);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    received: true,
    reconciliationRequired: true,
  });
  assert.deepEqual(calls, [ID]);
});

const REFERENCE = "ed73aecd-d0e4-4d57-8568-b8c6c06f11ea";
const SELLER_ID = "789456123";
const PROVIDER = {
  id: Number(ID),
  external_reference: REFERENCE,
  collector_id: Number(SELLER_ID),
  live_mode: false,
  currency_id: "BRL",
};

test("referencia local obtida da resposta autenticada", () => {
  assert.equal(readSplitWebhookReference(PROVIDER, ID, SELLER_ID), REFERENCE);
});

test("referencia convencional nao pertence ao Split", () => {
  assert.equal(
    readSplitWebhookReference(
      { ...PROVIDER, external_reference: "42" },
      ID,
      SELLER_ID,
    ),
    null,
  );
});

test("referencia ausente nao identifica reserva", () => {
  assert.equal(
    readSplitWebhookReference(
      { ...PROVIDER, external_reference: null },
      ID,
      SELLER_ID,
    ),
    null,
  );
});

for (const [name, changes] of [
  ["identificador remoto divergente", { id: 999 }],
  ["vendedor remoto divergente", { collector_id: 1 }],
  ["resposta de producao", { live_mode: true }],
  ["ambiente nao comprovado", { live_mode: null }],
  ["moeda divergente", { currency_id: "USD" }],
] as const) {
  test(name, () => {
    assert.throws(() =>
      readSplitWebhookReference({ ...PROVIDER, ...changes }, ID, SELLER_ID),
    );
  });
}
