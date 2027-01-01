import assert from "node:assert/strict";
import test from "node:test";

import { readOAuthInvitationResponse } from "../../src/lib/mercado-pago-oauth-invitation-client";

const now = Date.parse("2027-01-01T12:00:00.000Z");
const origin = "https://www.cearacaiburguer.com.br";
const path = "/api/mercado-pago/oauth/authorize";
const nonce = "A".repeat(43);
const url = origin + path + "#" + nonce;
const valid = { url, expiresAt: new Date(now + 600000).toISOString() };

test("painel aceita convite de uso unico da origem produtiva exata", () => {
  assert.deepEqual(readOAuthInvitationResponse(valid, origin, now), {
    url,
    expiresAtMs: now + 600000,
  });
});

test("painel rejeita troca entre dominio raiz e www", () => {
  assert.equal(readOAuthInvitationResponse(valid, "https://cearacaiburguer.com.br", now), null);
});

test("painel rejeita destino alternativo mesmo se o codigo estiver bem formado", () => {
  for (const badUrl of [
    "https://example.com" + path + "#" + nonce,
    "https://www.cearacaiburguer.com.br.example.com" + path + "#" + nonce,
    "http://www.cearacaiburguer.com.br" + path + "#" + nonce,
    origin + ":8443" + path + "#" + nonce,
    "https://user@www.cearacaiburguer.com.br" + path + "#" + nonce,
    origin + "/api/mercado-pago/oauth/callback#" + nonce,
    origin + path + "?state=" + nonce + "#" + nonce,
    origin + path + "#short",
    origin + path,
    origin + path + "#" + nonce + "%00",
    "javascript:alert(1)",
    "invalid",
  ]) {
    assert.equal(readOAuthInvitationResponse({ ...valid, url: badUrl }, origin, now), null);
  }
});

test("painel nao copia convite ja expirado", () => {
  for (const expiry of [now, now - 1]) {
    assert.equal(readOAuthInvitationResponse({
      ...valid, expiresAt: new Date(expiry).toISOString(),
    }, origin, now), null);
  }
});

test("painel rejeita validade anormal ou data invalida", () => {
  for (const expiresAt of ["invalid", null, 42, new Date(now + 660001).toISOString()]) {
    assert.equal(readOAuthInvitationResponse({ ...valid, expiresAt }, origin, now), null);
  }
});

test("painel falha de forma segura com resposta malformada", () => {
  for (const input of [null, [], "invalid", {}, { url: null }, { ...valid, url: "a".repeat(1025) }]) {
    assert.equal(readOAuthInvitationResponse(input, origin, now), null);
  }
});
