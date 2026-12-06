import { useSyncExternalStore } from "react";

import de from "./i18n/de.json";
import en from "./i18n/en.json";
import es from "./i18n/es.json";
import fr from "./i18n/fr.json";
import ru from "./i18n/ru.json";

/** Uygulamada desteklenen diller. */
export type Language = "tr" | "en" | "de" | "es" | "fr" | "ru";

export const LANGUAGE_IDS: Language[] = ["tr", "en", "de", "es", "fr", "ru"];

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGE_IDS as string[]).includes(value);
}

export interface LanguageOption {
  id: Language;
  /** Kendi dilinde görünen ad. */
  label: string;
  /** Tarih/saat biçimlendirmesinde kullanılan yerel ayar. */
  locale: string;
}

export const LANGUAGES: LanguageOption[] = [
  { id: "tr", label: "Türkçe", locale: "tr-TR" },
  { id: "en", label: "English", locale: "en-US" },
  { id: "de", label: "Deutsch", locale: "de-DE" },
  { id: "es", label: "Español", locale: "es-ES" },
  { id: "fr", label: "Français", locale: "fr-FR" },
  { id: "ru", label: "Русский", locale: "ru-RU" },
];

const DICTS: Record<Exclude<Language, "tr">, Record<string, string>> = {
  en,
  de,
  es,
  fr,
  ru,
};

let current: Language = "tr";
const listeners = new Set<() => void>();

/** Dili değiştirir; abone bileşenler yeniden çizilir. */
export function setLanguage(language: Language): void {
  if (language === current) return;
  current = language;
  if (typeof document !== "undefined") {
    document.documentElement.lang = language;
  }
  for (const listener of listeners) listener();
}

/** Etkin dil. */
export function getLanguage(): Language {
  return current;
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React bileşenlerinde dil değişimini izler. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

/** Etkin dilin yerel ayarı (tarih/saat için). */
export function localeFor(language: Language = current): string {
  return LANGUAGES.find((item) => item.id === language)?.locale ?? "tr-TR";
}

/** Kayıtlı dili uygular; geçersiz/boş değerde Türkçe ile başlar. */
export function initLanguage(value: unknown, fallback: Language = "tr"): Language {
  const language = isLanguage(value) ? value : fallback;
  setLanguage(language);
  return language;
}

/** Etkin dilin kendi dilindeki adı. */
export function languageName(language: Language = current): string {
  return LANGUAGES.find((item) => item.id === language)?.label ?? "Türkçe";
}

const DIRECTIVES: Record<Language, string> = {
  tr: "Önemli: Tüm yanıtlarını, raporlarını ve ürettiğin dosyaları Türkçe yaz.",
  en: "Important: Write all responses, reports and generated files in English.",
  de: "Wichtig: Schreibe alle Antworten, Berichte und erzeugten Dateien auf Deutsch.",
  es: "Importante: Escribe todas las respuestas, informes y archivos generados en español.",
  fr: "Important : rédige toutes les réponses, rapports et fichiers générés en français.",
  ru: "Важно: пиши все ответы, отчёты и создаваемые файлы на русском языке.",
};

/**
 * Şirket portalı ajanlarına eklenen dil yönergesi. Ajan istemlerinin geri
 * kalanı Türkçe kalsa bile üretilen metin ve dosyalar seçilen dilde olur.
 */
export function agentLanguageDirective(): string {
  return DIRECTIVES[current];
}

/**
 * Türkçe kaynak metni etkin dile çevirir.
 *
 * Sözlükte anahtar yoksa kaynak metin gösterilir; böylece eksik bir çeviri
 * uygulamayı bozmaz. `{ad}` biçimindeki yer tutucular `vars` ile doldurulur.
 */
export function t(source: string, vars?: Record<string, string | number>): string {
  const dictionary = current === "tr" ? null : DICTS[current];
  let text = dictionary?.[source] ?? source;
  if (vars) {
    for (const [key, value] of Object.entries(vars)) {
      text = text.split(`{${key}}`).join(String(value));
    }
  }
  return text;
}
