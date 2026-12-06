#!/usr/bin/env node
/**
 * `src/releases.ts` içindeki kayıttan release notu üretir.
 *
 * Kullanım:
 *   node scripts/release-notes.mjs 1.0.7            # Markdown olarak yazdır
 *   node scripts/release-notes.mjs 1.0.7 > notes.md
 *
 * Kayıt yoksa boş çıktı verir; release yine de oluşturulabilir.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Çift tırnaklı TS dizgisindeki kaçışları çözer. */
function unescape(text) {
  return text.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n");
}

/** `key: [ "a", "b" ]` dizisindeki metinleri döndürür. */
function stringArray(body, key) {
  const match = body.match(new RegExp(`${key}:\\s*\\[([\\s\\S]*?)\\n\\s*\\]`));
  if (!match) return [];
  return [...match[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((item) => unescape(item[1]));
}

export function notesFor(version, baseDir = root) {
  const source = readFileSync(join(baseDir, "src/releases.ts"), "utf8");
  const pattern = /\{\s*version:\s*"([^"]+)",([\s\S]*?)\n\s{2}\},/g;

  for (const match of source.matchAll(pattern)) {
    if (match[1] !== version) continue;
    const body = match[2];
    const title = body.match(/title:\s*"((?:[^"\\]|\\.)*)"/);
    const highlights = stringArray(body, "highlights");
    const notes = stringArray(body, "notes");
    const date = body.match(/date:\s*"((?:[^"\\]|\\.)*)"/);

    const lines = [];
    lines.push(`## ${title ? unescape(title[1]) : `Sürüm ${version}`}`);
    lines.push("");
    if (date) {
      lines.push("");
      lines.push(`_${unescape(date[1])}_`);
    }
    if (highlights.length) {
      if (lines[lines.length - 1] !== "") lines.push("");
      lines.push(...highlights.map((item) => `- ${item}`));
    }
    if (notes.length) {
      lines.push("");
      lines.push("### Notlar");
      lines.push("");
      lines.push(...notes.map((item) => `- ${item}`));
    }
    return lines.join("\n").trim() + "\n";
  }

  return "";
}

if (process.argv[1] && process.argv[1].endsWith("release-notes.mjs")) {
  const version = (process.argv[2] || "").trim().replace(/^v/, "");
  if (!version) {
    console.error("Kullanım: node scripts/release-notes.mjs <sürüm>");
    process.exit(1);
  }
  process.stdout.write(notesFor(version));
}
