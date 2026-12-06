#!/usr/bin/env node
/**
 * Tauri updater manifestlerini üretir.
 *
 * Tauri dinamik formatta `version`, `url` ve `signature` alanlarını okur.
 * `target`, `arch`, `bundle`, `sha256` ve `size` istemcinin ek doğrulaması
 * için eklenir.
 *
 * Önemli: GitHub, release varlıklarının adlarındaki boşlukları noktaya
 * çevirir. Bu yüzden dosya adları manifest üretilmeden önce normalize edilir;
 * manifestteki `url` her zaman gerçekten yüklenen ada işaret eder.
 *
 * Kullanım (CI):
 *   node scripts/updater-manifests.mjs release-assets \
 *     --tag v1.0.0 --slug sahip/repo --rename
 *
 * Kullanım (yerel):
 *   node scripts/updater-manifests.mjs <dizin> --tag v1.0.0 --slug sahip/repo
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** GitHub varlık adlarında güvenli olmayan karakterleri noktaya çevirir. */
export function normalizeAssetName(name) {
  return name.replace(/[ %#?]+/g, ".");
}

/** Paket türünü dosya adından çıkarır; yoksa boş döner. */
function bundleFromName(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".msi")) return "msi";
  if (lower.endsWith("-setup.exe") || lower.endsWith(".exe")) return "nsis";
  if (lower.endsWith(".appimage")) return "appimage";
  if (lower.endsWith(".deb")) return "deb";
  if (lower.endsWith(".rpm")) return "rpm";
  return "";
}

/** Paket türünden işletim sistemini çıkarır. */
function osFromBundle(bundle) {
  if (bundle === "msi" || bundle === "nsis") return "windows";
  if (bundle === "appimage" || bundle === "deb" || bundle === "rpm") return "linux";
  return "";
}

/** Dosya adından mimariyi çıkarır. */
function archFromName(name) {
  const lower = name.toLowerCase();
  if (lower.includes("aarch64") || lower.includes("arm64")) return "aarch64";
  if (lower.includes("i686") || lower.includes("i386")) return "i686";
  return "x86_64";
}

/**
 * Dizindeki paketler için manifest üretir.
 *
 * @param {object} options
 * @param {string} options.dir Yüklenecek dosyaların bulunduğu klasör.
 * @param {string} options.version Sürüm (başındaki `v` olmadan).
 * @param {string} options.tag Release etiketi (`v1.0.0`).
 * @param {string} options.slug GitHub deposu (`sahip/repo`).
 * @param {boolean} [options.rename] Dosya adlarını yerinde normalize et.
 * @returns {string[]} Üretilen manifest dosyalarının yolları.
 */
export function writeUpdaterManifests({ dir, version, tag, slug, rename = false }) {
  const baseUrl = `https://github.com/${slug}/releases/download/${tag}`;
  const manifests = [];

  const entries = readdirSync(dir).filter((name) => {
    if (name.endsWith(".sig")) return false;
    if (name.endsWith(".json")) return false;
    if (name.startsWith("SHA256SUMS")) return false;
    return bundleFromName(name) !== "";
  });

  for (const original of entries) {
    let name = original;
    const wanted = normalizeAssetName(original);
    if (rename && wanted !== original) {
      renameSync(join(dir, original), join(dir, wanted));
      // İmza dosyası paket adını birebir izlemeli; aksi halde adres 404 verir.
      if (existsSync(join(dir, `${original}.sig`))) {
        renameSync(join(dir, `${original}.sig`), join(dir, `${wanted}.sig`));
      }
      name = wanted;
    }

    const filePath = join(dir, name);
    const sigPath = `${filePath}.sig`;
    if (!existsSync(sigPath)) {
      throw new Error(`İmza dosyası yok: ${basename(sigPath)}`);
    }

    const data = readFileSync(filePath);
    const bundle = bundleFromName(name);
    const os = osFromBundle(bundle);
    const arch = archFromName(name);
    const url = `${baseUrl}/${encodeURIComponent(name)}`;

    const manifest = {
      version,
      notes: "",
      pub_date: new Date().toISOString(),
      target: `${os}-${arch}`,
      arch,
      bundle,
      sha256: createHash("sha256").update(data).digest("hex"),
      size: data.length,
      url,
      download_url: url,
      signature: readFileSync(sigPath, "utf8").trim(),
    };

    const manifestName = `update-${os}-${arch}-${bundle}.json`;
    const manifestPath = join(dir, manifestName);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    manifests.push(manifestPath);
    console.log(`  ✓ ${manifestName}  <-  ${name}`);
  }

  return manifests;
}

// Doğrudan çağrıldığında komut satırı arayüzü olarak çalışır.
const isDirect = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("scripts/updater-manifests.mjs");
if (isDirect) {
  const args = process.argv.slice(2);
  const dir = args.find((arg) => !arg.startsWith("--"));
  const value = (flag) => {
    const eq = args.find((arg) => arg.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const index = args.indexOf(flag);
    if (index >= 0 && args[index + 1] && !args[index + 1].startsWith("--")) {
      return args[index + 1];
    }
    return "";
  };

  const tag = value("--tag");
  const slug = value("--slug") || process.env.GITHUB_REPOSITORY || "";
  const version = (value("--version") || tag.replace(/^v/, "")).trim();
  const rename = args.includes("--rename");

  if (!dir || !tag || !slug || !version) {
    console.error(
      "Kullanım: node scripts/updater-manifests.mjs <dizin> --tag v1.0.0 --slug sahip/repo [--rename]",
    );
    process.exit(1);
  }

  const produced = writeUpdaterManifests({ dir, version, tag, slug, rename });
  if (produced.length === 0) {
    console.error("Hiçbir paket bulunamadı; manifest üretilmedi.");
    process.exit(1);
  }
  console.log(`Toplam ${produced.length} manifest üretildi.`);
}
