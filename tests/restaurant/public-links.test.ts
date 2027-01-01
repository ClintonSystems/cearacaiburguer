import assert from "node:assert/strict";
import test from "node:test";

import {
  readRestaurantPublicLinks,
  validateRestaurantSocialUrl,
} from "../../src/lib/restaurant-public-links";

const slug = "ceara-acai-burguer";
const instagram = "https://www.instagram.com/cearacaiburguer/";
const google = "https://share.google/EyrsPcmIoUOlagRbP";

test("Ceara exibe os dois links fornecidos e omite Facebook ate ser cadastrado", () => {
  assert.deepEqual(readRestaurantPublicLinks(slug), [
    { network: "instagram", href: instagram },
    { network: "google", href: google },
  ]);
});

test("outro restaurante nao herda os links do Ceara", () => {
  for (const name of ["iluminado-cafe", "unknown", "constructor", "__proto__"]) {
    assert.deepEqual(readRestaurantPublicLinks(name), []);
  }
});

test("Facebook configurado usa a URL aprovada sem alterar as demais redes", () => {
  const facebook = "https://www.facebook.com/fixture-restaurant";
  assert.deepEqual(readRestaurantPublicLinks(slug, {
    RESTAURANT_PUBLIC_LINKS_SLUG: slug,
    RESTAURANT_FACEBOOK_URL: facebook,
  }), [
    { network: "instagram", href: instagram },
    { network: "facebook", href: facebook },
    { network: "google", href: google },
  ]);
});

test("variaveis so podem modificar o slug explicitamente configurado", () => {
  const env = {
    RESTAURANT_PUBLIC_LINKS_SLUG: "iluminado-cafe",
    RESTAURANT_INSTAGRAM_URL: "https://www.instagram.com/fixture-cafe/",
  };
  assert.deepEqual(readRestaurantPublicLinks(slug, env), readRestaurantPublicLinks(slug));
  assert.deepEqual(readRestaurantPublicLinks("iluminado-cafe", env), [
    { network: "instagram", href: env.RESTAURANT_INSTAGRAM_URL },
  ]);
  assert.deepEqual(readRestaurantPublicLinks("iluminado-cafe", {
    RESTAURANT_INSTAGRAM_URL: env.RESTAURANT_INSTAGRAM_URL,
  }), []);
});

test("valor vazio desativa link e URL invalida falha de forma segura", () => {
  assert.deepEqual(readRestaurantPublicLinks(slug, {
    RESTAURANT_PUBLIC_LINKS_SLUG: slug,
    RESTAURANT_INSTAGRAM_URL: "",
    RESTAURANT_GOOGLE_PROFILE_URL: "https://example.com",
  }), []);
});

test("aceita URLs usuais de perfis e compartilhamento do Google", () => {
  for (const url of [
    google,
    "https://maps.app.goo.gl/Example",
    "https://www.google.com/maps/place/Example",
    "https://www.google.com.br/maps?cid=123",
    "https://www.google.com/search?q=Example",
    "https://g.page/example",
    "https://goo.gl/maps/Example",
    "https://maps.google.com/?q=Example",
  ]) assert.equal(validateRestaurantSocialUrl("google", url), url);
  assert.equal(validateRestaurantSocialUrl("facebook", "https://web.facebook.com/Example"), "https://web.facebook.com/Example");
  assert.equal(validateRestaurantSocialUrl("instagram", "  " + instagram + "  "), instagram);
});

test("bloqueia esquemas perigosos, dominios parecidos e credenciais embutidas", () => {
  for (const url of [
    null, 42, "",
    "javascript:alert(1)",
    "data:text/html,foo",
    "//www.instagram.com/cearacaiburguer",
    "https:www.instagram.com/cearacaiburguer",
    "http://www.instagram.com/cearacaiburguer/",
    "https://www.instagram.com.evil.invalid/cearacaiburguer/",
    "https://evil.invalid/?instagram.com",
    "https://evil.invalid@www.instagram.com/cearacaiburguer/",
    "https://www.instagram.com@evil.invalid/cearacaiburguer/",
    "https://www.instagram.com:8443/cearacaiburguer/",
    "https://www.instagram.com/restaurant#fragment",
    "https://www.instagram.com/restaurant\tother",
    "https://www.instagram.com/" + String.fromCharCode(1),
    "https://www.instagram.com/restaurant/\\other",
    "https://www.instagram.com/",
    "https://www.instagram.com/" + "a".repeat(2048),
  ]) assert.equal(validateRestaurantSocialUrl("instagram", url), null);
});

test("links de rede diferente e endpoints de redirecionamento nao sao aceitos", () => {
  assert.equal(validateRestaurantSocialUrl("instagram", google), null);
  assert.equal(validateRestaurantSocialUrl("facebook", instagram), null);
  assert.equal(validateRestaurantSocialUrl("google", instagram), null);
  assert.equal(validateRestaurantSocialUrl("google", "https://google.com/url?q=https://example.com"), null);
  assert.equal(validateRestaurantSocialUrl("google", "https://www.google.com/"), null);
  assert.equal(validateRestaurantSocialUrl("facebook", "https://www.facebook.com/l.php?u=https://example.com"), null);
});
