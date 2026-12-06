#!/usr/bin/env node
/**
 * Sürüm etiketini oluşturur ve GitHub'a gönderir.
 *
 * Varsayılan akış (önerilen):
 *   1. Sürümü artır:      npm run version:bump 1.0.7
 *   2. Değişiklikleri commit et.
 *   3. Release'i başlat:  npm run release
 *
 * `npm run release` şunları yapar:
 *   * beş dosyadaki sürüm numarasının aynı olduğunu doğrular
 *   * çalışma ağacının temiz olduğunu doğrular
 *   * `src/releases.ts` kaydından release notu üretir
 *   * `v<sürüm>` etiketini oluşturup dal ile birlikte push eder
 *
 * Etiket push edilince `.github/workflows/release.yml` devreye girer; imzalı
 * Windows/Linux güncelleme paketlerini, `.sig` imzalarını, `SHA256SUMS.txt`
 * ve güncelleme manifestlerini üretip bu (public) depoya yükler.
 *
 * Yerel alternatif (CI istemiyorsan):
 *   npm run release -- --local
 *   Yerelde imzalı derler, paketleri, `.sig` imzalarını, SHA256SUMS.txt
 *   ve güncelleme manifestlerini bu depoya yükler. TAURI_SIGNING_PRIVATE_KEY
 *   zorunludur; imzasız release güncelleme kanalını bozacağı için reddedilir.
 *   Yerel mod yalnızca üzerinde çalıştığınız platformun paketlerini üretir;
 *   bu yüzden varsayılan olarak **ön sürüm (prerelease)** oluşturur ve
 *   kararlı kanala girmez. Kararlı yayın için `--stable` ekleyin; tüm
 *   platformlar için CI kullanın.
 *   Token sırası: --token=… → GITHUB_TOKEN / GH_TOKEN → uygulama ayarları.
 *
 * Diğer bayraklar: --dry-run, --no-push, --force, --stable
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";

import { notesFor, root } from "./release-notes.mjs";
import { normalizeAssetName, writeUpdaterManifests } from "./updater-manifests.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const noPush = args.includes("--no-push");
const local = args.includes("--local");
const force = args.includes("--force");
const stable = args.includes("--stable");
const argValue = (name) => {
  const hit = args.find((arg) => arg.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : "";
};

const git = (...gitArgs) =>
  execFileSync("git", gitArgs, { cwd: root, encoding: "utf8" }).trim();
const run = (command, commandArgs) =>
  execFileSync(command, commandArgs, { cwd: root, stdio: "inherit" });
// npm betiği yerine Tauri CLI'yi doğrudan Node ile çağırmak hem Windows'ta
// (.cmd/execFile sorunu) hem Linux'ta güvenilirdir.
const tauriCli = join(root, "node_modules/@tauri-apps/cli/tauri.js");

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function readVersion() {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const found = {
    "package.json": JSON.parse(read("package.json")).version,
    "src/api.ts": read("src/api.ts").match(/APP_VERSION\s*=\s*"([^"]+)"/)?.[1],
    "src-tauri/Cargo.toml": read("src-tauri/Cargo.toml").match(
      /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m,
    )?.[1],
    "src-tauri/Cargo.lock": read("src-tauri/Cargo.lock").match(
      /name = "dot-orkestraci"\r?\nversion = "([^"]+)"/,
    )?.[1],
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  };

  const versions = new Set(Object.values(found));
  if (versions.size !== 1 || [...versions][0] === undefined) {
    console.error("Sürüm numaraları uyuşmuyor:");
    for (const [file, value] of Object.entries(found)) {
      console.error(`  ${file}: ${value ?? "(bulunamadı)"}`);
    }
    console.error("\nDüzeltmek için: npm run version:bump <sürüm>");
    process.exit(1);
  }
  return [...versions][0];
}

function repoSlug() {
  const url = git("remote", "get-url", "origin");
  const match = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}` : "";
}

function findBundles(version) {
  const isWin = platform() === "win32";
  const base = join(root, "src-tauri/target/release/bundle");
  const dirs = isWin
    ? [
        { dir: join(base, "nsis"), suffix: ".exe" },
        { dir: join(base, "msi"), suffix: ".msi" },
      ]
    : [
        { dir: join(base, "appimage"), suffix: ".appimage" },
        { dir: join(base, "deb"), suffix: ".deb" },
      ];

  const found = [];
  for (const { dir, suffix } of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.toLowerCase().endsWith(suffix)) continue;
      if (!name.includes(`_${version}_`)) continue;
      found.push(join(dir, name));
    }
  }
  return found.sort();
}

/** Paketlerin SHA-256 listesini `sha256sum` biçiminde üretir. */
function writeChecksums(files, path) {
  const rows = files
    .filter((file) => !file.endsWith(".sig"))
    .map((file) => {
      const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
      return `${digest}  ${basename(file)}`;
    });
  writeFileSync(path, `${rows.join("\n")}\n`, "utf8");
  return path;
}

/**
 * Paketleri, GitHub'ın kullandığı normalize adlarla geçici bir klasöre kopyalar.
 *
 * GitHub release varlıklarında boşlukları noktaya çevirir; manifestteki
 * indirme adresinin gerçek varlıkla eşleşmesi için adlar burada normalize
 * edilir. Orijinal derleme çıktılarına dokunulmaz.
 */
function stageAssets(bundles) {
  const dir = join(root, "src-tauri/target/release/bundle/updates-assets");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const files = [];
  for (const bundlePath of bundles) {
    const name = normalizeAssetName(basename(bundlePath));
    const target = join(dir, name);
    copyFileSync(bundlePath, target);
    copyFileSync(`${bundlePath}.sig`, `${target}.sig`);
    files.push(target, `${target}.sig`);
  }
  return { dir, files };
}

function settingsToken() {
  const isWin = platform() === "win32";
  const base = isWin
    ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const path = join(base, "dot-orkestraci", "state.json");
  try {
    return JSON.parse(readFileSync(path, "utf8")).settings?.updateGitToken || "";
  } catch {
    return "";
  }
}

async function github(path, init, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    // Asılı kalan GitHub istekleri release betiğini kilitlemesin.
    signal: init?.signal ?? AbortSignal.timeout(30_000),
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "dot-orkestraci-release",
      Authorization: `Bearer ${token}`,
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub ${response.status}: ${body.slice(0, 500)}`);
  }
  return response.json();
}

async function createReleaseLocally(version, slug, token, files, prerelease) {
  const tag = `v${version}`;
  const body = notesFor(version) || `Sürüm ${version}`;

  let release;
  try {
    release = await github(
      `/repos/${slug}/releases`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tag_name: tag,
          name: tag,
          body,
          draft: false,
          prerelease,
        }),
      },
      token,
    );
  } catch (error) {
    // Release zaten varsa (ör. CI oluşturduysa) mevcut kaydı kullan.
    if (!String(error.message).includes("422")) throw error;
    release = await github(`/repos/${slug}/releases/tags/${tag}`, {}, token);
    // Kararlı bir release'i yerel mod yüzünden ön sürüme düşürme. Yalnızca
    // açıkça --stable istendiğinde ön sürümü kararlıya yükselt.
    if (release.prerelease && !prerelease) {
      release = await github(
        `/repos/${slug}/releases/${release.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prerelease: false }),
        },
        token,
      );
    }
  }

  const names = new Set(files.map((file) => basename(file)));
  const assets = await github(`/repos/${slug}/releases/${release.id}/assets`, {}, token);
  for (const asset of assets) {
    if (names.has(asset.name)) {
      await github(
        `/repos/${slug}/releases/assets/${asset.id}`,
        { method: "DELETE" },
        token,
      );
    }
  }

  for (const file of files) {
    const name = basename(file);
    const data = readFileSync(file);
    const uploaded = await fetch(
      `https://uploads.github.com/repos/${slug}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          "Content-Type": "application/octet-stream",
          "User-Agent": "dot-orkestraci-release",
          Authorization: `Bearer ${token}`,
        },
        body: data,
        // Büyük paketlerde yükleme uzun sürebilir; yine de sonsuza kadar asılı kalmasın.
        signal: AbortSignal.timeout(15 * 60_000),
      },
    );
    if (!uploaded.ok) {
      throw new Error(`Paket yüklenemedi (${uploaded.status}): ${await uploaded.text()}`);
    }
    console.log(`  ✓ Yüklendi: ${name} (${(data.length / 1024 / 1024).toFixed(1)} MB)`);
  }
}

async function main() {
  const version = readVersion();
  const tag = `v${version}`;
  const slug = repoSlug();
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");

  console.log(`Sürüm: ${version}   Dal: ${branch}   Depo: ${slug || "(bulunamadı)"}`);

  if (!slug) fail("GitHub deposu çözümlenemedi; remote origin kontrol edin.");

  const dirty = git("status", "--porcelain");
  if (dirty && !force) {
    fail(
      `Çalışma ağacında kaydedilmemiş değişiklikler var:\n${dirty}\n\nÖnce commit et (veya --force kullan).`,
    );
  }

  const note = notesFor(version);
  if (!note) {
    console.warn(`  ! src/releases.ts içinde "${version}" kaydı yok; release notu boş olacak.`);
  }

  const existingTag = execFileSync("git", ["tag", "--list", tag], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  if (existingTag && !force) fail(`${tag} etiketi zaten var. Sürümü artır veya --force kullan.`);
  if (existingTag && force && !local) fail(`${tag} etiketi var; --force yalnızca --local ile kullanılabilir.`);

  if (local) {
    const token = argValue("--token") || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || settingsToken();
    if (!token) {
      fail(
        "Yerel release için GitHub token gerekli.\n" +
          "  GITHUB_TOKEN=ghp_… npm run release -- --local\n" +
          "  veya uygulamada Ayarlar → Güncelleme → GitHub token alanını doldur.",
      );
    }
    if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
      fail(
        "Yerel release imzalı olmalı. TAURI_SIGNING_PRIVATE_KEY tanımlayın (anahtar parolasız):\n" +
          "  TAURI_SIGNING_PRIVATE_KEY=… npm run release -- --local\n" +
          "Parolalı anahtar kullanıyorsanız TAURI_SIGNING_PRIVATE_KEY_PASSWORD de tanımlanır.\n" +
          "İmzasız release güncelleme kanalını bozar; üretim için CI kullanın.",
      );
    }

    const isWin = platform() === "win32";
    const bundlesArg = isWin ? "nsis,msi" : "appimage,deb";
    console.log(`→ Yerel imzalı derleme başlıyor (${bundlesArg})…`);
    if (!dryRun) {
      run(process.execPath, [
        tauriCli,
        "build",
        "--bundles",
        bundlesArg,
        "--config",
        "src-tauri/tauri.updater.conf.json",
      ]);
    }

    const bundles = findBundles(version);
    if (bundles.length === 0) {
      fail(`Derleme bitti ama "_${version}_" içeren platform paketi bulunamadı.`);
    }
    const missingSig = bundles.filter((bundle) => !existsSync(`${bundle}.sig`));
    if (missingSig.length > 0) {
      fail(
        "İmza dosyası üretilmedi: " +
          missingSig.map((bundle) => basename(bundle)).join(", ") +
          "\nTAURI_SIGNING_PRIVATE_KEY değerini ve (varsa) parolasını denetleyin.",
      );
    }
    const staged = stageAssets(bundles);
    const checksums = writeChecksums(staged.files, join(staged.dir, "SHA256SUMS.txt"));
    const manifests = writeUpdaterManifests({
      dir: staged.dir,
      version,
      tag,
      slug,
    });
    const files = [...staged.files, ...manifests, checksums];
    for (const file of files) console.log(`  • ${basename(file)}`);

    if (!dryRun) {
      if (!existingTag) {
        git("tag", "-a", tag, "-m", `Sürüm ${version}`);
      }
      if (!noPush) {
        git("push", "origin", branch);
        git("push", "origin", tag);
      }
      await createReleaseLocally(version, slug, token, files, !stable);
    }
    console.log(`\n✓ ${tag} yayınlandı (yerel mod).\n`);
    if (!stable) {
      console.log(
        "  ! Yerel mod yalnızca bu platformun paketlerini ürettiği için ön sürüm\n" +
          "    (prerelease) olarak işaretlendi; kararlı kanal bunu görmez.\n" +
          "    Kararlı yayın için --stable ekleyin; tüm platformlar için CI kullanın.\n",
      );
    } else {
      console.log(
        "  ! Yerel mod yalnızca bu platformun paketlerini yükler. Tüm platformlar için CI kullanın.\n",
      );
    }
    if (!noPush) {
      console.log(
        "  ! Etiket push edildiği için release workflow'u da tetiklendi.\n" +
          "    Yalnızca yerel yayın istiyorsanız --no-push kullanın.\n",
      );
    }
    return;
  }

  if (dryRun) {
    console.log("\n--dry-run: yapılacaklar");
    console.log(`  git tag -a ${tag} -m "Sürüm ${version}"`);
    console.log(`  git push origin ${branch}`);
    console.log(`  git push origin ${tag}`);
    console.log("  → GitHub Actions güncelleme paketlerini derleyip release deposuna ekleyecek.");
    return;
  }

  if (!existingTag) {
    git("tag", "-a", tag, "-m", `Sürüm ${version}`);
    console.log(`  ✓ Etiket oluşturuldu: ${tag}`);
  }

  if (!noPush) {
    git("push", "origin", branch);
    git("push", "origin", tag);
    console.log("  ✓ Dal ve etiket push edildi.");
    console.log(
      `\n→ GitHub Actions derlemeyi başlattı. İzle: https://github.com/${slug}/actions`,
    );
    console.log(`→ Release: https://github.com/${slug}/releases/tag/${tag}\n`);
  } else {
    console.log(`\n--no-push: ${tag} yerelde oluşturuldu, push edilmedi.\n`);
  }
}

main().catch((error) => {
  fail(error?.stack || String(error));
});
