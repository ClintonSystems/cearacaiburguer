import "server-only";

export type WhatsappMode = "disabled" | "manual" | "automatic";

export function getWhatsappMode(): WhatsappMode {
  const mode = process.env.WHATSAPP_MODE;

  if (mode === "manual") {
    return "manual";
  }

  if (mode === "automatic" && process.env.WHATSAPP_ENABLED === "true") {
    return "automatic";
  }

  return "disabled";
}
