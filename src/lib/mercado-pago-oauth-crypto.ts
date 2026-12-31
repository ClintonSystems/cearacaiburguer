import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const MAX_SECRET_BYTES = 8192;

export interface OAuthSecretContext {
  restaurantId: string;
  applicationId: string;
  environment: "TEST" | "PRODUCTION";
  purpose: "access_token" | "refresh_token" | "code_verifier";
  bindingId: string;
}

function decodeBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Codificação inválida.");
  }

  const buffer = Buffer.from(value, "base64url");

  if (buffer.toString("base64url") !== value) {
    throw new Error("Codificação inválida.");
  }

  return buffer;
}

function getEncryptionKey(environment: OAuthSecretContext["environment"]): Buffer {
  const encoded = environment === "PRODUCTION"
    ? process.env.MP_SPLIT_PRODUCTION_OAUTH_ENCRYPTION_KEY
    : process.env.MP_OAUTH_ENCRYPTION_KEY;

  if (environment === "PRODUCTION" &&
      encoded === process.env.MP_OAUTH_ENCRYPTION_KEY) {
    throw new Error("Chave OAuth de producao nao pode ser reutilizada.");
  }

  if (!encoded || !/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
    throw new Error("Chave de criptografia OAuth inválida.");
  }

  const key = decodeBase64Url(encoded);

  if (key.length !== 32) {
    throw new Error("Chave de criptografia OAuth inválida.");
  }

  return key;
}

function getContext(context: OAuthSecretContext): Buffer {
  const values = [
    context.restaurantId,
    context.applicationId,
    context.environment,
    context.purpose,
    context.bindingId,
  ];

  if (
    values.some(
      (value) =>
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 256,
    ) ||
    !["TEST", "PRODUCTION"].includes(context.environment) ||
    ![
      "access_token",
      "refresh_token",
      "code_verifier",
    ].includes(context.purpose)
  ) {
    throw new Error("Contexto OAuth inválido.");
  }

  return Buffer.from(
    JSON.stringify(["mercado-pago-oauth-v1", ...values]),
    "utf8",
  );
}

export function encryptOAuthSecret(
  plainText: string,
  context: OAuthSecretContext,
): string {
  if (
    typeof plainText !== "string" ||
    !plainText.length ||
    Buffer.byteLength(plainText, "utf8") > MAX_SECRET_BYTES
  ) {
    throw new Error("Credencial OAuth inválida.");
  }

  const iv = randomBytes(12);

  const cipher = createCipheriv(
    "aes-256-gcm",
    getEncryptionKey(context.environment),
    iv,
    { authTagLength: 16 },
  );

  cipher.setAAD(getContext(context));

  const encrypted = Buffer.concat([
    cipher.update(plainText, "utf8"),
    cipher.final(),
  ]);

  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptOAuthSecret(
  value: string,
  context: OAuthSecretContext,
): string {
  try {
    if (
      typeof value !== "string" ||
      value.length > 16000
    ) {
      throw new Error("Formato inválido.");
    }

    const parts = value.split(".");

    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error("Formato inválido.");
    }

    const iv = decodeBase64Url(parts[1]);
    const authTag = decodeBase64Url(parts[2]);
    const encrypted = decodeBase64Url(parts[3]);

    if (
      iv.length !== 12 ||
      authTag.length !== 16 ||
      encrypted.length > MAX_SECRET_BYTES
    ) {
      throw new Error("Formato inválido.");
    }

    const decipher = createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(context.environment),
      iv,
      { authTagLength: 16 },
    );

    decipher.setAAD(getContext(context));
    decipher.setAuthTag(authTag);

    const plainText = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");

    if (!plainText.length) {
      throw new Error("Credencial inválida.");
    }

    return plainText;
  } catch {
    throw new Error(
      "Não foi possível autenticar a credencial OAuth.",
    );
  }
}

export function generateOAuthNonce(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOAuthNonce(value: string): string {
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(value) ||
    decodeBase64Url(value).length !== 32
  ) {
    throw new Error("Identificador OAuth inválido.");
  }

  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

export function matchesOAuthNonce(
  value: string,
  expectedHash: string,
): boolean {
  try {
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
      return false;
    }

    return timingSafeEqual(
      Buffer.from(hashOAuthNonce(value), "hex"),
      Buffer.from(expectedHash, "hex"),
    );
  } catch {
    return false;
  }
}

export function createOAuthPkce() {
  const verifier = generateOAuthNonce();

  const challenge = createHash("sha256")
    .update(verifier, "ascii")
    .digest("base64url");

  return {
    verifier,
    challenge,
    method: "S256" as const,
  };
}
