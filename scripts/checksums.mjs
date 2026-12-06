#!/usr/bin/env node
/**
 * Release paketlerinin SHA-256 listesini üretir.
 *
 * Kullanım:
 *   node scripts/checksums.mjs <klasör> [<klasör>...] [--out <dosya>]
 *
 * Çıktı biçimi `sha256sum` ile uyumludur:
 *   <64 karakter özet>  <dosya adı>
 *
 * Yalnızca güncelleme paketleri listelenir; `.sig` imzaları ve mevcut
 * SHA256SUMS dosyaları atlanır.
 */
import { createHash } from "node:crypto";
import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const args = process.argv.slice(2);
const dirs = [];
let out = "SHA256SUMS.txt";

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--out") {
    out = args[index + 1];
    index += 1;
  } else if (arg.startsWith("--out=")) {
    out = arg.slice("--out=".length);
  } else {
    dirs.push(resolve(arg));
  }
}

if (dirs.length === 0) {
  console.error("Kullanım: node scripts/checksums.mjs <klasör> [--out SHA256SUMS.txt]");
  process.exit(1);
}

function walk(dir, acc) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, acc);
    else if (entry.isFile()) acc.push(path);
  }
  return acc;
}

function isUpdaterPackage(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".sig")) return false;
  if (lower === "sha256sums.txt") return false;
  return (
    lower.endsWith(".exe") ||
    lower.endsWith(".msi") ||
    lower.endsWith(".appimage") ||
    lower.endsWith(".deb") ||
    lower.endsWith(".rpm") ||
    lower.endsWith(".appimage.tar.gz") ||
    lower.endsWith(".app.tar.gz")
  );
}

function sha256(path) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

const files = [];
for (const dir of dirs) {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`✗ Klasör bulunamadı: ${dir}`);
    process.exit(1);
  }
  walk(dir, files);
}

const selected = files.filter((path) => isUpdaterPackage(basename(path)));
if (selected.length === 0) {
  console.error("✗ SHA-256 üretilecek paket bulunamadı");
  process.exit(1);
}

const seen = new Set();
const rows = [];
for (const path of selected.sort((a, b) => basename(a).localeCompare(basename(b)))) {
  const name = basename(path);
  if (seen.has(name)) {
    console.error(`✗ Aynı ada sahip birden fazla paket: ${name}`);
    process.exit(1);
  }
  seen.add(name);
  rows.push(`${await sha256(path)}  ${name}`);
}

writeFileSync(out, `${rows.join("\n")}\n`, "utf8");
console.log(`✓ ${rows.length} paket için SHA-256 yazıldı: ${out}`);
