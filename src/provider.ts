import type { ProviderMode, Settings } from "./types";

export type { ProviderMode };

/** Kayıtlı ayarlardan sağlayıcı modunu çıkarır (eski kayıtlar için). */
export function inferProviderMode(settings: Settings): ProviderMode {
  const env = settings.envExtra || {};
  const base = (env.ANTHROPIC_BASE_URL || "").trim().toLowerCase();
  const token = (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || "").trim();
  if (!base && !token) return "login";
  if (!base || base.includes("api.anthropic.com")) return "anthropic";
  return "custom";
}

/** Sağlayıcı modunu kayıtlı değerden veya ortamdan okur. */
export function resolveProviderMode(settings: Settings): ProviderMode {
  const mode = settings.providerMode;
  if (mode === "login" || mode === "anthropic" || mode === "custom") return mode;
  return inferProviderMode(settings);
}
