#!/usr/bin/env node
/**
 * Sürüm numarasını tek yerden günceller.
 *
 * Güncelleme denetimi "uzaktaki sürüm, kurulu sürümden yeni mi?" sorusuna
 * dayanır. Sürüm artırılmazsa depo güncel görünür ve uygulama yeni kodu hiç
 * fark etmez; bu yüzden her yayında bu betiği çalıştır.
 *
 * Kullanım:
 *   node scripts/bump-version.mjs 1.1.0
 *   node scripts/bump-version.mjs            # yamayı bir artır (1.0.3 → 1.0.4)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const FILES = {
  packageJson: join(root, "package.json"),
  apiTs: join(root, "src/api.ts"),
  cargoToml: join(root, "src-tauri/Cargo.toml"),
  cargoLock: join(root, "src-tauri/Cargo.lock"),
  tauriConf: join(root, "src-tauri/tauri.conf.json"),
};

const read = (path) => readFileSync(path, "utf8");
const write = (path, text) => writeFileSync(path, text);

function currentVersion() {
  const match = read(FILES.apiTs).match(/APP_VERSION\s*=\s*"([^"]+)"/);
  if (!match) throw new Error("src/api.ts içinde APP_VERSION bulunamadı");
  return match[1];
}

function nextPatch(version) {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  return parts.slice(0, 3).join(".");
}

/** Yalnızca ilk eşleşmeyi değiştirir; biçimlendirmeyi korur. */
function replaceOnce(path, pattern, replacement, label) {
  const text = read(path);
  if (!pattern.test(text)) throw new Error(`${label} içinde sürüm alanı bulunamadı`);
  write(path, text.replace(pattern, replacement));
}

const from = currentVersion();
const to = (process.argv[2] || nextPatch(from)).trim().replace(/^v/, "");
if (!/^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(to)) {
  console.error(`Geçersiz sürüm: ${to}\nÖrnek: 1.1.0`);
  process.exit(1);
}

replaceOnce(FILES.packageJson, /("version":\s*")[^"]+(")/, `$1${to}$2`, "package.json");
replaceOnce(FILES.apiTs, /(APP_VERSION\s*=\s*")[^"]+(")/, `$1${to}$2`, "src/api.ts");
replaceOnce(
  FILES.cargoToml,
  /(^\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
  `$1${to}$2`,
  "src-tauri/Cargo.toml",
);
replaceOnce(
  FILES.cargoLock,
  /(name = "dot-orkestraci"\r?\nversion = ")[^"]+(")/,
  `$1${to}$2`,
  "src-tauri/Cargo.lock",
);
replaceOnce(FILES.tauriConf, /("version":\s*")[^"]+(")/, `$1${to}$2`, "tauri.conf.json");

console.log(`Sürüm ${from} → ${to}`);
console.log("");
console.log("Sırada:");
console.log(`  1. src/releases.ts dosyasına "${to}" kaydını ekle (release notu ve yenilikler penceresi buradan gelir).`);
console.log("  2. Değişiklikleri commit et.");
console.log("  3. npm run release");
console.log("");
console.log("`npm run release` etiketi push eder; GitHub Actions .deb paketini derleyip");
console.log("GitHub Release'ine ekler. Kurulu uygulama bu paketi doğrudan indirir.");
