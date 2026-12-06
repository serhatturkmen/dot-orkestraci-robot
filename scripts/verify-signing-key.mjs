#!/usr/bin/env node
/**
 * GitHub Actions'taki imzalama anahtarının, `tauri.conf.json` içindeki public
 * key ile eşleştiğini doğrular.
 *
 * Neden gerekli: gizli anahtar ile public key farklı olursa derleme başarılı
 * olur ama üretilen `.sig` dosyaları istemcide reddedilir. Bu adım, hatayı
 * yayından önce ve anlaşılır bir mesajla yakalar.
 *
 * Anahtar parolasızdır; `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` tanımlanmamalıdır.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

/** Minisign base64 metninin ikinci satırından 8 baytlık key id'yi çıkarır. */
function keyIdFromBase64(encoded) {
  const text = Buffer.from(encoded.trim(), "base64").toString("utf8");
  const line = text.split("\n").find((entry) => entry.trim() !== "" && !entry.startsWith("untrusted comment:"));
  if (!line) return "";
  const bytes = Buffer.from(line.trim(), "base64");
  if (bytes.length < 10) return "";
  return bytes.subarray(2, 10).toString("hex");
}

const key = (process.env.TAURI_SIGNING_PRIVATE_KEY || "").trim();
if (!key) {
  fail(
    "TAURI_SIGNING_PRIVATE_KEY tanımlı değil.\n" +
      "  GitHub → Settings → Secrets and variables → Actions → Repository secrets\n" +
      "  içine anahtar dosyasının içeriğini ekleyin.",
  );
}

const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const confPath = join(root, "src-tauri/tauri.conf.json");
const pubkey = JSON.parse(readFileSync(confPath, "utf8")).plugins?.updater?.pubkey || "";
if (!pubkey) fail("tauri.conf.json içinde plugins.updater.pubkey boş.");

const dir = mkdtempSync(join(tmpdir(), "dor-sign-check-"));
const probe = join(dir, "probe.txt");
writeFileSync(probe, "dor signing key probe\n");

const cli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
try {
  execFileSync(
    process.execPath,
    [cli, "signer", "sign", probe, "--app-version", version],
    {
      cwd: root,
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY: key,
        // Anahtar parolasız. Parola secret'ı tanımlıysa yok say.
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
      },
    },
  );
} catch (error) {
  const detail = String(error.stderr || error.message || error).trim();
  fail(
    "Private key çözülemedi. Anahtar bozuk veya parola korumalı.\n" +
      "Bu proje parolasız anahtar kullanır; TAURI_SIGNING_PRIVATE_KEY_PASSWORD\n" +
      "secret'ını silin ve TAURI_SIGNING_PRIVATE_KEY'i yeniden yükleyin.\n\n" +
      detail,
  );
}

const signature = readFileSync(`${probe}.sig`, "utf8");
const secretId = keyIdFromBase64(signature);
const publicId = keyIdFromBase64(pubkey);

if (!secretId || !publicId) {
  fail("İmzalama anahtarı okunamadı; anahtar dosyası biçimi beklenenden farklı.");
}

if (secretId !== publicId) {
  fail(
    "Secret'taki private key, tauri.conf.json'daki public key ile eşleşmiyor.\n" +
      `  secret key id : ${secretId}\n` +
      `  public key id : ${publicId}\n` +
      "TAURI_SIGNING_PRIVATE_KEY secret'ını depodaki doğru anahtarla değiştirin.",
  );
}

console.log(`✓ İmzalama anahtarı doğrulandı (key id ${secretId}).`);
