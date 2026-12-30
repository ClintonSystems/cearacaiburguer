const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dotenv = require("dotenv");
const { spawnSync } = require("node:child_process");

process.chdir(path.resolve(__dirname, ".."));

function fail(message) {
  console.error("[ERRO]", message);
  process.exit(1);
}

const mode = process.argv[2] || "--dry-run";

if (!["--dry-run", "--start"].includes(mode)) {
  fail("Modo inválido.");
}

const sandboxFile = ".env.checkout-sandbox.local";

if (!fs.existsSync(sandboxFile)) {
  fail("Arquivo de homologação não encontrado.");
}

const ignored = spawnSync(
  "git",
  ["check-ignore", "-q", "--", sandboxFile]
);

if (ignored.status !== 0) {
  fail("O arquivo de homologação precisa estar no .gitignore.");
}

fs.chmodSync(sandboxFile, 0o600);

const sandbox = dotenv.parse(
  fs.readFileSync(sandboxFile)
);

const expectedHosts = {
  DATABASE_URL:
    "ep-lucky-boat-b6kpz4yf-pooler.c-2.sa-east-1.aws.neon.tech",
  DIRECT_URL:
    "ep-lucky-boat-b6kpz4yf.c-2.sa-east-1.aws.neon.tech"
};

for (const [key, host] of Object.entries(expectedHosts)) {
  let url;

  try {
    url = new URL(sandbox[key]);
  } catch {
    fail("Conexão inválida: " + key);
  }

  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== host ||
    url.pathname !== "/neondb" ||
    (url.port && url.port !== "5432") ||
    (url.searchParams.get("schema") || "public") !== "public"
  ) {
    fail("Banco não autorizado: " + key);
  }
}

console.log("[OK] Banco exclusivo de homologação confirmado.");

const required = [
  "MP_TRANSPARENT_ACCESS_TOKEN",
  "NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY",
  "ADMIN_PASSWORD",
  "FINANCE_ADMIN_PASSWORD"
];

for (const key of required) {
  if (!sandbox[key]?.trim()) {
    fail("Variável ausente: " + key);
  }
}

const token = sandbox.MP_TRANSPARENT_ACCESS_TOKEN.trim();
const publicKey = sandbox.NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY.trim();

if (!token.startsWith("APP_USR-")) {
  fail("Confira o Access Token de teste da API Orders.");
}

if (
  sandbox.ADMIN_PASSWORD.length < 15 ||
  sandbox.ADMIN_PASSWORD.length > 200 ||
  sandbox.FINANCE_ADMIN_PASSWORD.length < 15 ||
  sandbox.FINANCE_ADMIN_PASSWORD.length > 256 ||
  sandbox.ADMIN_PASSWORD === sandbox.FINANCE_ADMIN_PASSWORD
) {
  fail("Senhas administrativas inválidas ou iguais.");
}

const otherEnvs = [process.env];

for (const file of [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local"
]) {
  if (fs.existsSync(file)) {
    otherEnvs.push(
      dotenv.parse(fs.readFileSync(file))
    );
  }
}

for (const other of otherEnvs) {
  if (
    token === other.MP_ACCESS_TOKEN?.trim() ||
    token === other.MP_TRANSPARENT_ACCESS_TOKEN?.trim() ||
    publicKey === other.NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY?.trim()
  ) {
    fail("Credenciais compartilhadas com outro ambiente.");
  }

  for (const password of [
    sandbox.ADMIN_PASSWORD,
    sandbox.FINANCE_ADMIN_PASSWORD
  ]) {
    if (
      password === other.ADMIN_PASSWORD ||
      password === other.FINANCE_ADMIN_PASSWORD
    ) {
      fail("Utilize senhas exclusivas para homologação.");
    }
  }
}

console.log("[OK] Variáveis obrigatórias presentes.");
console.log("[OK] Nenhuma credencial compartilhada detectada.");

const splitEnabled =
  sandbox.MP_SPLIT_OAUTH_ENABLED === "true";

if (
  sandbox.MP_SPLIT_OAUTH_ENABLED &&
  !["true", "false"].includes(sandbox.MP_SPLIT_OAUTH_ENABLED)
) {
  fail("Flag OAuth inválida.");
}

const splitFields = [
  "MP_SPLIT_CLIENT_ID",
  "MP_SPLIT_CLIENT_SECRET",
  "MP_SPLIT_REDIRECT_URI",
  "MP_SPLIT_RESTAURANT_SLUG",
  "MP_SPLIT_TEST_SELLER_ID",
  "MP_OAUTH_ENCRYPTION_KEY"
];

const splitEnv = Object.fromEntries(
  splitFields.map(key => [key, ""])
);

splitEnv.MP_SPLIT_OAUTH_ENABLED =
  splitEnabled ? "true" : "false";

splitEnv.MP_SPLIT_ENVIRONMENT = "TEST";
const splitTestRequested = process.argv[3] === "--split-test";

if (
  process.argv.length > 4 ||
  (process.argv[3] && !splitTestRequested)
) {
  fail("Argumento de teste invalido.");
}

splitEnv.MP_SPLIT_PAYMENTS_ENABLED =
  splitTestRequested ? "true" : "false";

if (splitEnabled) {
  if (sandbox.MP_SPLIT_ENVIRONMENT !== "TEST") {
    fail("OAuth permitido somente no ambiente TEST.");
  }

  for (const key of splitFields) {
    if (!sandbox[key]?.trim()) {
      fail("Variável OAuth ausente: " + key);
    }

    splitEnv[key] = sandbox[key].trim();
  }

  if (
    !/^[0-9]{1,32}$/.test(splitEnv.MP_SPLIT_CLIENT_ID) ||
    !/^[0-9]{1,32}$/.test(splitEnv.MP_SPLIT_TEST_SELLER_ID)
  ) {
    fail("Credenciais Split incompatíveis.");
  }

  const redirect = new URL(
    splitEnv.MP_SPLIT_REDIRECT_URI
  );

  if (
    redirect.protocol !== "https:" ||
    !redirect.hostname.endsWith(".trycloudflare.com") ||
    redirect.pathname !== "/api/mercado-pago/oauth/callback" ||
    redirect.search ||
    redirect.hash ||
    redirect.username ||
    redirect.password
  ) {
    fail("URL OAuth de homologação inválida.");
  }

  const key = splitEnv.MP_OAUTH_ENCRYPTION_KEY;
  const decoded = Buffer.from(key, "base64url");

  if (
    decoded.length !== 32 ||
    decoded.toString("base64url") !== key
  ) {
    fail("Chave de criptografia OAuth inválida.");
  }

  for (const other of otherEnvs) {
    if (
      key === other.MP_OAUTH_ENCRYPTION_KEY?.trim()
    ) {
      fail("Chave OAuth compartilhada com outro ambiente.");
    }
  }

  console.log("[OK] Configuração OAuth de teste confirmada.");
} else {
  console.log("[OK] OAuth desativado.");
}

const randomSecret = () =>
  crypto.randomBytes(32).toString("hex");

const env = {
  ...process.env,

  ...splitEnv,

  NODE_ENV: "development",

  DATABASE_URL: sandbox.DATABASE_URL,
  DIRECT_URL: sandbox.DIRECT_URL,

  NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3003",

  ADMIN_PASSWORD: sandbox.ADMIN_PASSWORD,
  FINANCE_ADMIN_PASSWORD: sandbox.FINANCE_ADMIN_PASSWORD,
  ADMIN_SESSION_SECRET: randomSecret(),

  COMMISSION_ACTIVATION_ALLOWED: "true",

  ORDERS_ENABLED: "true",

  MP_ACCESS_TOKEN: "disabled-for-sandbox",
  MP_WEBHOOK_SECRET: randomSecret(),

  MP_TRANSPARENT_ENABLED: "true",
  MP_TRANSPARENT_CARD_ENABLED: "true",

  MP_TRANSPARENT_ACCESS_TOKEN: token,
  NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY: publicKey,
  MP_TRANSPARENT_WEBHOOK_SECRET:
    require("dotenv").parse(
      require("node:fs").readFileSync(
        require("node:path").join(
          __dirname,
          "../.env.checkout-sandbox.local"
        )
      )
    ).MP_TRANSPARENT_WEBHOOK_SECRET?.trim() || randomSecret(),

  MP_PIX_TEST_APPROVAL: "false",
  MP_PIX_CANCEL_ENABLED: "true",
  MP_REFUNDS_ENABLED: "true",

  WHATSAPP_ENABLED: "false",
  WHATSAPP_MODE: "manual",
  WHATSAPP_ACCESS_TOKEN: "",
  WHATSAPP_PHONE_NUMBER_ID: "",

  GOOGLE_MAPS_API_KEY: "",

  CLOUDINARY_CLOUD_NAME: "",
  CLOUDINARY_API_KEY: "",
  CLOUDINARY_API_SECRET: ""
};

console.log("\n===== HOMOLOGAÇÃO CEARÁ AÇAÍ BURGUER =====\n");

if (
  env.MP_SPLIT_PAYMENTS_ENABLED !==
    (splitTestRequested ? "true" : "false")
) {
  fail("Flag Split nao encaminhada corretamente.");
}

if (splitTestRequested) {
  if (
    env.MP_SPLIT_OAUTH_ENABLED !== "true" ||
    env.MP_SPLIT_ENVIRONMENT !== "TEST"
  ) {
    fail("Credenciais Split de teste invalidas.");
  }

  env.MP_PIX_CANCEL_ENABLED = "false";
  env.MP_REFUNDS_ENABLED = "false";

  console.log("[OK] Modo Split TEST habilitado.");
  console.log("[OK] Cancelamentos e estornos bloqueados durante o teste.");
}

console.table({
  ambiente: env.NODE_ENV,
  endereco: env.NEXT_PUBLIC_APP_URL,
  banco: expectedHosts.DIRECT_URL,
  pixTeste: "Sem aprovação automática",
  cartao: "Habilitado em homologação",
  cancelamentos: splitTestRequested ? "Bloqueados" : "Habilitados em homologação",
  estornos: splitTestRequested ? "Bloqueados" : "Habilitados em homologação",
  whatsappAutomatico: "Desabilitado",
  googleMaps: "Desabilitado",
  cloudinary: "Desabilitado",
  checkoutLegado: "Bloqueado",
  modo: mode
});

if (mode === "--dry-run") {
  console.log("[OK] Validação local concluída.");
  console.log("[OK] Nenhum servidor iniciado.");
  console.log("[OK] Nenhuma cobrança executada.");
  process.exit(0);
}

if (!process.stdin.isTTY) {
  fail("Execute diretamente em um terminal interativo.");
}

// Confirma as credenciais copiadas diretamente da aba Teste.
// Os valores são digitados sem exibição no terminal.

const sha256 = value =>
  crypto.createHash("sha256").update(value).digest("hex");

const verification = spawnSync(
  "python3",
  ["-c", `
import getpass
import hashlib
import hmac
import json
import sys
import warnings

warnings.simplefilter("error", getpass.GetPassWarning)

expected = json.load(sys.stdin)

print("Abra a aba TESTE da aplicação no Mercado Pago.")

for key in ["Access Token", "Public Key"]:
    value = getpass.getpass("Cole " + key + " de TESTE: ").strip()
    digest = hashlib.sha256(value.encode()).hexdigest()

    if not hmac.compare_digest(digest, expected[key]):
        sys.exit(1)

print("[OK] Credenciais conferidas.")
`],
  {
    input: JSON.stringify({
      "Access Token": sha256(token),
      "Public Key": sha256(publicKey)
    }),
    stdio: ["pipe", "inherit", "inherit"]
  }
);

if (verification.status !== 0) {
  fail("Conferência das credenciais não aprovada.");
}

console.log("[OK] Inicializando servidor local de homologação.");

const result = spawnSync(
  process.execPath,
  [
    "./node_modules/next/dist/bin/next",
    "dev",
    "--hostname",
    "127.0.0.1",
    "--port",
    "3003"
  ],
  {
    env,
    stdio: "inherit"
  }
);

if (result.error) {
  fail("Não foi possível iniciar o servidor.");
}

process.exitCode = result.status ?? 1;
