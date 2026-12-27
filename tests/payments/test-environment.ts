import "server-only";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parse } from "dotenv";

const EXPECTED_DATABASE_HOSTS = {
  DATABASE_URL: "ep-soft-leaf-acsnan7l-pooler.sa-east-1.aws.neon.tech",

  DIRECT_URL: "ep-soft-leaf-acsnan7l.sa-east-1.aws.neon.tech",
} as const;

const EXPECTED_DATABASE_NAME = "/neondb";

export function configurePaymentTestEnvironment(): void {
  // Exige ambiente de testes antes de qualquer operação.
  if (process.env.NODE_ENV !== "test") {
    throw new Error(
      "[SEGURANÇA] O processo deve ser iniciado com NODE_ENV=test.",
    );
  }

  const envPath = resolve(process.cwd(), ".env.payment-tests");

  const testEnv = parse(readFileSync(envPath));

  for (const [key, expectedHost] of Object.entries(EXPECTED_DATABASE_HOSTS)) {
    const value = testEnv[key];

    if (!value) {
      throw new Error(
        `[SEGURANÇA] Variável ${key} ausente no ambiente de testes.`,
      );
    }

    let url: URL;

    try {
      url = new URL(value);
    } catch {
      throw new Error(`[SEGURANÇA] URL inválida em ${key}.`);
    }

    if (
      url.protocol !== "postgresql:" ||
      url.hostname !== expectedHost ||
      url.pathname !== EXPECTED_DATABASE_NAME ||
      (url.port !== "" && url.port !== "5432")
    ) {
      throw new Error(`[SEGURANÇA] Destino não autorizado em ${key}.`);
    }

    if (!url.username || !url.password) {
      throw new Error(`[SEGURANÇA] Credenciais ausentes em ${key}.`);
    }
  }

  // Configura as conexões somente após validar ambas.
  process.env.DATABASE_URL = testEnv.DATABASE_URL;
  process.env.DIRECT_URL = testEnv.DIRECT_URL;

  // Desabilita as notificações.
  process.env.WHATSAPP_ENABLED = "false";
  process.env.WHATSAPP_MODE = "manual";

  // Substitui credenciais de integrações externas.
  const disabledVariables = [
    "MP_ACCESS_TOKEN",
    "MP_WEBHOOK_SECRET",
    "MP_TRANSPARENT_ACCESS_TOKEN",
    "MP_TRANSPARENT_WEBHOOK_SECRET",
    "NEXT_PUBLIC_MP_TRANSPARENT_PUBLIC_KEY",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
    "GOOGLE_MAPS_API_KEY",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
    "CLOUDINARY_CLOUD_NAME",
  ];

  for (const key of disabledVariables) {
    process.env[key] = "disabled-for-payment-tests";
  }

  console.log("[SEGURANÇA] Ambiente de testes configurado.");
  console.log("[SEGURANÇA] Banco isolado autorizado.");
  console.log("[SEGURANÇA] Credenciais externas substituídas.");
}
