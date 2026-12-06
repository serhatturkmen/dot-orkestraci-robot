use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::model::Settings;
use crate::platform;
use crate::store;

/// Windows'ta kurulum, uygulama kapandıktan sonra çalışacak şekilde
/// zamanlandığında yeniden başlatmanın iki kez tetiklenmesini engeller.
#[cfg(windows)]
static PENDING_INSTALL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// ---------------------------------------------------------------------------
//  GitHub tabanlı güncelleme
//
//  Varsayılan yol **GitHub Releases**'tır (release modu):
//    * `api.github.com/repos/<owner/repo>/releases/latest` sorgulanır
//    * yayındaki platform paketi indirilir (Linux'ta `.deb`, Windows'ta
//      `…-setup.exe`) ve kurulur
//    * yerel git klonu, Rust ve npm gerekmez; güncelleme saniyeler sürer
//
//  İsteğe bağlı **git modu** kaynak ağacından çalışanlar içindir:
//    * `git fetch` ile `origin/<dal>` karşılaştırılır (varsayılan dal: master)
//    * `git merge --ff-only origin/<dal>` ile hızlı ileri alınır
//    * istenirse `npm run app:build` + `pkexec apt-get install` ile derlenip kurulur
//
//  Gizli depolar için GitHub token gerekir. Token, curl yapılandırma dosyasıyla
//  verilir; süreç argümanlarına yazılmaz.
// ---------------------------------------------------------------------------

pub fn current_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    pub repo: bool,
    pub dir: String,
    /// `owner/repo` (GitHub ise) veya origin adresi.
    pub remote: String,
    pub branch: String,
    pub commit: String,
    /// `origin/<dal>` üzerindeki son commit başlığı.
    pub latest_commit: String,
    pub behind: u32,
    pub ahead: u32,
    pub dirty: bool,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub mode: String,
    pub current_version: String,
    pub latest_version: String,
    pub available: bool,
    pub notes: String,
    pub git: Option<GitInfo>,
    pub error: String,
    pub checked_at: i64,
    /// Sunucunun bildirdiği SHA-256 (güvenli sunucu modu).
    pub sha256: String,
    /// Paket boyutu (bayt).
    pub size: u64,
    /// `linux-x86_64` gibi platform anahtarı.
    pub target: String,
    pub arch: String,
    /// Yayın tarihi (RFC 3339).
    pub date: String,
}

// ---------------------------------------------------------------------------
//  Yardımcılar
// ---------------------------------------------------------------------------
pub fn now_ts() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn tail(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let skip = trimmed.chars().count() - max;
    trimmed.chars().skip(skip).collect()
}

/// `1.2.3` / `v1.2.3-beta` gibi sürümleri sayısal olarak karşılaştırır.
fn version_parts(text: &str) -> Vec<u64> {
    text.trim()
        .trim_start_matches('v')
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let a = version_parts(latest);
    let b = version_parts(current);
    for index in 0..a.len().max(b.len()) {
        let left = *a.get(index).unwrap_or(&0);
        let right = *b.get(index).unwrap_or(&0);
        if left != right {
            return left > right;
        }
    }
    false
}

/// Eski `manifest` ve kaldırılan `git` ayarı dâhil her şeyi release moduna taşır.
///
/// `off` kapalı demektir; diğer tüm değerler güvenli GitHub Releases akışına
/// yönlenir. Geliştirici git modu arayüzden kaldırıldı.
pub fn normalize_mode(raw: &str) -> String {
    let mode = raw.trim().to_ascii_lowercase();
    match mode.as_str() {
        "off" => "off".to_string(),
        _ => "release".to_string(),
    }
}

#[cfg(not(windows))]
fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

// ---------------------------------------------------------------------------
//  Depo keşfi
// ---------------------------------------------------------------------------
fn run_in(
    dir: &Path,
    program: &str,
    args: &[&str],
    envs: &[(&str, &str)],
) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).current_dir(dir);
    for (key, value) in envs {
        cmd.env(key, value);
    }
    platform::hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|err| format!("{program} çalıştırılamadı: {err}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let message = if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        };
        Err(tail(&message, 600))
    }
}

/// Git komutlarını terminal istemini kapatarak çalıştırır; GUI'de soru sorulamaz.
fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    // Hata metinleri İngilizce olsun ki dal/kimlik ayrımını güvenle yapabilelim.
    run_in(
        dir,
        "git",
        args,
        &[("GIT_TERMINAL_PROMPT", "0"), ("LC_ALL", "C"), ("LANG", "C")],
    )
}

/// Bir klasörün içinde bulunduğu git deposunun kökünü döndürür.
fn work_tree_root(dir: &Path) -> Option<PathBuf> {
    if !dir.is_dir() {
        return None;
    }
    git(dir, &["rev-parse", "--show-toplevel"])
        .ok()
        .map(|value| PathBuf::from(value.trim()))
        .filter(|root| root.is_dir())
}

/// Bir klasörün bu proje olup olmadığını `src-tauri/Cargo.toml` ile doğrular.
fn project_root(dir: &Path) -> Option<PathBuf> {
    let root = work_tree_root(dir)?;
    let manifest = fs::read_to_string(root.join("src-tauri/Cargo.toml")).ok()?;
    let ours = manifest
        .lines()
        .any(|line| line.trim() == "name = \"dot-orkestraci\"");
    if ours {
        Some(root)
    } else {
        None
    }
}

/// Depo klasörünü çözer.
///
/// Açıkça verilen klasör (ayar veya `DOT_ORKESTRACI_REPO`) güvenilir kabul edilir.
/// Otomatik adaylarda ise yalnızca bu projenin deposu seçilir; böylece başka bir
/// projenin klasöründen açıldığında yanlış depo güncellenmez.
fn repo_dir(settings: &Settings) -> PathBuf {
    for raw in [
        settings.update_git_dir.clone(),
        std::env::var("DOT_ORKESTRACI_REPO").unwrap_or_default(),
    ] {
        if raw.trim().is_empty() {
            continue;
        }
        let dir = store::expand(&raw);
        return work_tree_root(&dir).unwrap_or(dir);
    }

    let mut auto: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        auto.push(cwd);
    }
    auto.push(store::home().join(".local/share/dot-orkestraci/repo"));
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.trim().is_empty() {
                auto.push(PathBuf::from(local).join("dot-orkestraci/repo"));
            }
        }
    }
    if let Some(parent) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        auto.push(parent.to_path_buf());
    }

    for dir in &auto {
        if let Some(root) = project_root(dir) {
            return root;
        }
    }

    auto.into_iter()
        .next()
        .unwrap_or_else(|| PathBuf::from("."))
}

fn origin_url(dir: &Path) -> String {
    git(dir, &["remote", "get-url", "origin"])
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

/// `git@github.com:owner/repo.git` / `https://github.com/owner/repo.git` → `owner/repo`
fn github_slug(url: &str) -> Option<String> {
    let cleaned = url.trim().trim_end_matches(".git");
    let rest = if let Some(rest) = cleaned.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = cleaned.strip_prefix("ssh://git@github.com/") {
        rest
    } else if let Some(rest) = cleaned.strip_prefix("https://github.com/") {
        rest
    } else {
        cleaned.strip_prefix("http://github.com/")?
    };
    let parts: Vec<&str> = rest
        .trim_start_matches('/')
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() >= 2 {
        Some(format!("{}/{}", parts[0], parts[1]))
    } else {
        None
    }
}

fn https_url(slug: &str) -> String {
    format!("https://github.com/{slug}.git")
}

/// Token'ı süreç argümanına koymadan git'e veren geçici askpass betiği.
struct Askpass(PathBuf);

impl Drop for Askpass {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(windows)]
fn make_askpass() -> Result<(Askpass, PathBuf), String> {
    let path = std::env::temp_dir().join(format!(
        "dot-dor-askpass-{}-{}.cmd",
        std::process::id(),
        now_ts()
    ));
    // Git önce kullanıcı adı, sonra parola sorar. GitHub token'ı parola
    // olarak verilir; kullanıcı adı sabit kalır.
    let body = "@echo off\r\n\
                echo %~1 | findstr /I \"sername\" >nul\r\n\
                if %errorlevel%==0 (\r\n\
                \x20 echo x-access-token\r\n\
                ) else (\r\n\
                \x20 echo %DOT_DOR_TOKEN%\r\n\
                )\r\n";
    fs::write(&path, body).map_err(|err| format!("askpass yazılamadı: {err}"))?;
    Ok((Askpass(path.clone()), path))
}

#[cfg(not(windows))]
fn make_askpass() -> Result<(Askpass, PathBuf), String> {
    let path = std::env::temp_dir().join(format!(
        "dot-dor-askpass-{}-{}.sh",
        std::process::id(),
        now_ts()
    ));
    let body = "#!/bin/sh\ncase \"$1\" in\n  *sername*) printf '%s\\n' 'x-access-token' ;;\n  *) printf '%s\\n' \"$DOT_DOR_TOKEN\" ;;\nesac\n";
    fs::write(&path, body).map_err(|err| format!("askpass yazılamadı: {err}"))?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o700));
    }
    Ok((Askpass(path.clone()), path))
}

fn is_missing_ref(error: &str) -> bool {
    let lower = error.to_lowercase();
    lower.contains("couldn't find remote ref")
        || lower.contains("remote ref does not exist")
        || lower.contains("could not find remote branch")
}

fn friendly_git_error(error: &str) -> String {
    let lower = error.to_lowercase();
    let auth = lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("permission denied")
        || lower.contains("repository not found")
        || lower.contains("403")
        || lower.contains("access denied");
    if auth {
        format!(
            "Depoya erişilemedi. Depo gizliyse SSH anahtarını veya GitHub token'ını gir (Ayarlar → Güncelleme). Ayrıntı: {error}"
        )
    } else {
        error.to_string()
    }
}

// ---------------------------------------------------------------------------
//  Fetch / dal çözümleme
// ---------------------------------------------------------------------------
fn fetch_branch(dir: &Path, settings: &Settings, branch: &str) -> Result<(), String> {
    let token = settings.update_git_token.trim();
    if !token.is_empty() {
        let slug = github_slug(&origin_url(dir)).ok_or_else(|| {
            "GitHub token'ı yalnızca github.com depoları için kullanılabilir".to_string()
        })?;
        let url = https_url(&slug);
        let refspec = format!("+refs/heads/{branch}:refs/remotes/origin/{branch}");
        let (_guard, script) = make_askpass()?;
        let mut cmd = Command::new("git");
        cmd.current_dir(dir)
            .args([
                "-c",
                "credential.helper=",
                "fetch",
                "--prune",
                "--quiet",
                &url,
                &refspec,
            ])
            .env("GIT_ASKPASS", &script)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("DOT_DOR_TOKEN", token);
        platform::hide_console(&mut cmd);
        let out = cmd
            .output()
            .map_err(|err| format!("git çalıştırılamadı: {err}"))?;
        if out.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        let message = if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        };
        return Err(tail(&message, 600));
    }

    git(dir, &["fetch", "--prune", "--quiet", "origin", branch]).map(|_| ())
}

fn current_branch(dir: &Path) -> String {
    git(dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

/// Ayar dalını dener; bulunamazsa master → main sırasıyla geri düşer.
fn fetch_with_fallback(dir: &Path, settings: &Settings) -> Result<String, String> {
    let configured = settings.update_git_branch.trim();
    let primary = if configured.is_empty() {
        current_branch(dir)
    } else {
        configured.to_string()
    };

    let mut candidates = vec![primary, "master".to_string(), "main".to_string()];
    candidates.retain(|branch| !branch.trim().is_empty());
    candidates.dedup();

    let mut last_error = String::new();
    for branch in &candidates {
        match fetch_branch(dir, settings, branch) {
            Ok(()) => return Ok(branch.clone()),
            Err(error) => {
                last_error = error;
                // Yalnızca dal yoksa sıradaki adayı dene; kimlik hatasında tekrar denemek anlamsız.
                if !is_missing_ref(&last_error) {
                    break;
                }
            }
        }
    }
    Err(last_error)
}

fn remote_version(dir: &Path, branch: &str) -> String {
    let spec = format!("origin/{branch}:src-tauri/Cargo.toml");
    let Ok(content) = git(dir, &["show", spec.as_str()]) else {
        return String::new();
    };
    for line in content.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("version") {
            if let Some(value) = rest.split('"').nth(1) {
                return value.trim().to_string();
            }
        }
    }
    String::new()
}

fn git_info(settings: &Settings) -> GitInfo {
    let dir = repo_dir(settings);
    let mut info = GitInfo {
        dir: dir.to_string_lossy().to_string(),
        ..Default::default()
    };

    if work_tree_root(&dir).is_none() {
        info.error =
            "Git deposu bulunamadı. Ayarlar → Güncelleme bölümünden depo klasörünü seç.".into();
        return info;
    }

    info.repo = true;
    let origin = origin_url(&dir);
    info.remote = github_slug(&origin).unwrap_or_else(|| origin.clone());
    info.commit = git(&dir, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();
    info.dirty = git(&dir, &["status", "--porcelain"])
        .map(|text| !text.trim().is_empty())
        .unwrap_or(false);

    let branch = match fetch_with_fallback(&dir, settings) {
        Ok(branch) => branch,
        Err(error) => {
            info.error = friendly_git_error(&error);
            return info;
        }
    };
    info.branch = branch.clone();
    let remote_ref = format!("origin/{branch}");

    info.latest_commit =
        git(&dir, &["log", "-1", "--format=%s", remote_ref.as_str()]).unwrap_or_default();

    if let Ok(counts) = git(
        &dir,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("HEAD...{remote_ref}"),
        ],
    ) {
        let mut parts = counts.split_whitespace();
        info.ahead = parts
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        info.behind = parts
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
    }

    info
}

// ---------------------------------------------------------------------------
//  Kontrol
// ---------------------------------------------------------------------------
pub fn check(settings: &Settings) -> UpdateCheck {
    let mode = normalize_mode(&settings.update_mode);
    let mut result = UpdateCheck {
        mode: mode.clone(),
        current_version: current_version(),
        checked_at: now_ts(),
        ..Default::default()
    };

    if mode == "off" {
        result.error = "Güncelleme kaynağı kapalı (Ayarlar → Güncelleme)".into();
        return result;
    }

    if mode != "git" {
        // Güvenli sunucu modu `commands::update_check` içinde Tauri updater
        // eklentisiyle yürütülür. Buraya yalnızca kapalı mod gelir.
        result.error =
            "Güvenli güncelleme için güncelleme sunucusu kullanılmalı (Ayarlar → Güncelleme)"
                .into();
        return result;
    }

    let info = git_info(settings);
    let latest = if info.repo && info.error.is_empty() {
        remote_version(Path::new(&info.dir), &info.branch)
    } else {
        String::new()
    };

    result.latest_version = if latest.is_empty() {
        result.current_version.clone()
    } else {
        latest.clone()
    };
    result.available = info.repo
        && info.error.is_empty()
        && (info.behind > 0 || (!latest.is_empty() && is_newer(&latest, &result.current_version)));

    result.notes = if !info.error.is_empty() {
        info.error.clone()
    } else if info.behind > 0 {
        let mut note = format!(
            "origin/{} dalında {} yeni commit var",
            info.branch, info.behind
        );
        if !info.latest_commit.is_empty() {
            note.push_str(&format!(" · son: {}", info.latest_commit));
        }
        note
    } else {
        "Depo güncel".into()
    };

    if !info.repo || !info.error.is_empty() {
        result.error = info.error.clone();
    }
    result.git = Some(info);
    result
}

// ---------------------------------------------------------------------------
//  Çekme
// ---------------------------------------------------------------------------
pub fn git_pull(settings: &Settings) -> Result<String, String> {
    let info = git_info(settings);
    if !info.repo {
        return Err(if info.error.is_empty() {
            "Git deposu bulunamadı".into()
        } else {
            info.error
        });
    }
    if !info.error.is_empty() {
        return Err(info.error);
    }
    if info.behind == 0 {
        return Ok(format!(
            "Depo zaten güncel (origin/{}, {}).",
            info.branch, info.commit
        ));
    }
    if info.dirty {
        return Err(
            "Çalışma ağacında kaydedilmemiş değişiklikler var; önce commit/stash yap".into(),
        );
    }

    let dir = PathBuf::from(&info.dir);
    let remote_ref = format!("origin/{}", info.branch);
    let before = info.commit.clone();
    let output = git(&dir, &["merge", "--ff-only", remote_ref.as_str()])?;
    let after = git(&dir, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();

    Ok(format!(
        "{before} → {after} (origin/{})\n{}\n\nYeni sürüm için “Derle ve kur” düğmesini kullan.",
        info.branch,
        tail(&output, 400)
    ))
}

// ---------------------------------------------------------------------------
//  Derleme + kurulum
// ---------------------------------------------------------------------------
#[cfg(target_os = "linux")]
fn run_shell(script: &str, timeout_s: u64) -> Result<String, String> {
    let out = Command::new("timeout")
        .arg(timeout_s.to_string())
        .arg("bash")
        .arg("-lc")
        .arg(script)
        .output()
        .map_err(|err| format!("bash çalıştırılamadı: {err}"))?;

    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if out.status.success() {
        Ok(tail(&format!("{stdout}\n{stderr}"), 800))
    } else {
        let message = if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        };
        Err(tail(&message, 1200))
    }
}

#[cfg(target_os = "linux")]
fn newest_deb(dir: &Path) -> Result<PathBuf, String> {
    let bundle = dir.join("src-tauri/target/release/bundle/deb");
    let entries = fs::read_dir(&bundle)
        .map_err(|err| format!("Paket klasörü okunamadı ({}): {err}", bundle.display()))?;

    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("deb") {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        if best
            .as_ref()
            .map(|(time, _)| modified > *time)
            .unwrap_or(true)
        {
            best = Some((modified, path));
        }
    }

    best.map(|(_, path)| path)
        .ok_or_else(|| "Derleme bitti ama .deb paketi bulunamadı".to_string())
}

#[cfg(target_os = "linux")]
fn install_deb(path: &Path) -> Result<String, String> {
    let head = fs::read(path)
        .map_err(|err| format!("Paket okunamadı: {err}"))?
        .into_iter()
        .take(8)
        .collect::<Vec<u8>>();
    if !head.starts_with(b"!<arch>") {
        return Err("Üretilen dosya geçerli bir .deb paketi değil".into());
    }

    let output = run_in(
        Path::new("/"),
        "pkexec",
        &[
            "apt-get",
            "install",
            "-y",
            // Sürüm numarası değişmemiş olsa bile paketi yeniden kur.
            // Aksi hâlde apt "already the newest version" deyip hiçbir şey yapmaz
            // ve yeni derleme diske hiç yazılmaz.
            "--reinstall",
            "--allow-downgrades",
            "-o",
            "Dpkg::Options::=--force-confnew",
            &path.to_string_lossy(),
        ],
        &[],
    );

    match output {
        Ok(text) => Ok(if text.is_empty() {
            "Kurulum tamamlandı.".to_string()
        } else {
            format!("Kurulum tamamlandı.\n{}", tail(&text, 600))
        }),
        Err(err) => {
            if err.contains("dismissed") || err.contains("Not authorized") || err.contains("polkit")
            {
                Err("Kurulum iptal edildi veya yetkilendirme reddedildi".into())
            } else {
                Err(format!("Kurulum başarısız: {err}"))
            }
        }
    }
}

#[cfg(windows)]
fn install_bundle(path: &Path) -> Result<String, String> {
    schedule_windows_install(path)
}

#[cfg(windows)]
fn ps_quote(text: &str) -> String {
    text.replace('\'', "''")
}

#[cfg(windows)]
fn strip_verbatim(text: &str) -> String {
    text.strip_prefix(r"\\?\").unwrap_or(text).to_string()
}

/// Windows kurulumunu, uygulama kapandıktan sonra çalışacak şekilde planlar.
///
/// Çalışan `.exe` kilitli olduğu için kurulum doğrudan başlatılamaz; ayrı bir
/// PowerShell süreci önce uygulamanın kapanmasını bekler, sonra NSIS
/// kurulumunu sessizce çalıştırır ve uygulamayı yeniden açar.
#[cfg(windows)]
fn schedule_windows_install(path: &Path) -> Result<String, String> {
    use std::sync::atomic::Ordering;

    let exe = std::env::current_exe().map_err(|err| format!("Uygulama yolu bulunamadı: {err}"))?;
    let exe = strip_verbatim(&exe.to_string_lossy());
    let installer = strip_verbatim(&path.to_string_lossy());

    let script = format!(
        "Start-Sleep -Seconds 1; \
         $p = Get-Process -Id {pid} -ErrorAction SilentlyContinue; \
         if ($p) {{ $p.WaitForExit(120000) | Out-Null }}; \
         Start-Process -FilePath '{installer}' -ArgumentList '/S' -Wait; \
         Start-Process -FilePath '{exe}'",
        pid = std::process::id(),
        installer = ps_quote(&installer),
        exe = ps_quote(&exe),
    );

    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    platform::hide_console(&mut cmd);
    cmd.spawn()
        .map_err(|err| format!("Kurulum başlatılamadı: {err}"))?;

    PENDING_INSTALL.store(true, Ordering::SeqCst);
    Ok("Kurulum hazırlandı; uygulama kapanınca otomatik olarak kurulup yeniden açılacak.".into())
}

#[cfg(windows)]
fn newest_windows_installer(dir: &Path) -> Result<PathBuf, String> {
    let bundle = dir.join("src-tauri/target/release/bundle/nsis");
    let entries = fs::read_dir(&bundle)
        .map_err(|err| format!("Paket klasörü okunamadı ({}): {err}", bundle.display()))?;

    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_exe = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("exe"))
            .unwrap_or(false);
        if !is_exe {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        if best
            .as_ref()
            .map(|(time, _)| modified > *time)
            .unwrap_or(true)
        {
            best = Some((modified, path));
        }
    }

    best.map(|(_, path)| path)
        .ok_or_else(|| "Derleme bitti ama Windows kurulum paketi bulunamadı".to_string())
}

#[cfg(target_os = "linux")]
pub fn build_install(settings: &Settings) -> Result<String, String> {
    let dir = repo_dir(settings);
    if work_tree_root(&dir).is_none() {
        return Err(
            "Git deposu bulunamadı. Ayarlar → Güncelleme bölümünden depo klasörünü seç.".into(),
        );
    }
    // Not: derleme, çalışma ağacındaki kaydedilmemiş değişiklikleri de içerir.
    // Çekme işlemi ise kirli ağaçta reddedilir (git_pull).

    // Bu makinede sudo olmadan derleme için yerel sysroot varsa onu da yükle.
    let script = format!(
        "cd {dir} && \
         if [ -f \"$HOME/.local/sysroot/env.sh\" ]; then . \"$HOME/.local/sysroot/env.sh\"; fi && \
         if [ -f \"$HOME/.cargo/env\" ]; then . \"$HOME/.cargo/env\"; fi && \
         if ! command -v npm >/dev/null 2>&1; then echo 'npm bulunamadı' >&2; exit 127; fi && \
         npm run app:build",
        dir = shell_quote(&dir.to_string_lossy())
    );

    run_shell(&script, 1800)?;
    let deb = newest_deb(&dir)?;
    let install = install_deb(&deb)?;

    Ok(format!(
        "Derleme tamamlandı.\nPaket: {}\n{}\n\nYeni sürüm için uygulamayı yeniden başlatın.",
        deb.display(),
        install
    ))
}

/// Windows'ta derlemeyi `cmd /C` üzerinden çalıştırır.
#[cfg(windows)]
fn run_build(dir: &Path) -> Result<(), String> {
    let mut cmd = platform::shell_command("npm run app:build");
    cmd.current_dir(dir).stdin(std::process::Stdio::null());
    platform::hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|err| format!("npm çalıştırılamadı: {err}"))?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let stdout = String::from_utf8_lossy(&out.stdout);
    let message = if stderr.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    Err(tail(&message, 1200))
}

#[cfg(windows)]
pub fn build_install(settings: &Settings) -> Result<String, String> {
    let dir = repo_dir(settings);
    if work_tree_root(&dir).is_none() {
        return Err(
            "Git deposu bulunamadı. Ayarlar → Güncelleme bölümünden depo klasörünü seç.".into(),
        );
    }
    // Not: derleme, çalışma ağacındaki kaydedilmemiş değişiklikleri de içerir.
    // Çekme işlemi ise kirli ağaçta reddedilir (git_pull).

    run_build(&dir)?;
    let installer = newest_windows_installer(&dir)?;
    let install = install_bundle(&installer)?;

    Ok(format!(
        "Derleme tamamlandı.\nPaket: {}\n{}\n\nYeni sürüm için uygulamayı yeniden başlatın.",
        installer.display(),
        install
    ))
}

#[cfg(all(not(windows), not(target_os = "linux")))]
pub fn build_install(_settings: &Settings) -> Result<String, String> {
    Err("Bu platformda derleme ve kurulum desteklenmiyor.".into())
}

/// Uygulamayı kapatıp kısa bir gecikmeyle yeniden başlatır.
///
/// Yeni ikili, mevcut süreç henüz kapanmadan başlatılırsa iki pencere açılır;
/// bu yüzden bağımsız bir kabuk bir saniye bekledikten sonra uygulamayı açar.
#[cfg(not(windows))]
pub fn schedule_restart() -> Result<(), String> {
    let raw = std::env::current_exe()
        .map_err(|err| format!("Uygulama yolu bulunamadı: {err}"))?
        .to_string_lossy()
        .to_string();
    // Kurulum ikiliyi değiştirdiğinde `/proc/self/exe` "... (deleted)" dönebilir.
    let exe = raw.trim_end_matches(" (deleted)");

    Command::new("sh")
        .arg("-c")
        .arg(format!(
            "sleep 1; exec {} >/dev/null 2>&1",
            shell_quote(exe)
        ))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|err| format!("Yeniden başlatma başlatılamadı: {err}"))?;
    Ok(())
}

/// Windows'ta uygulamayı kapatıp kısa bir gecikmeyle yeniden başlatır.
///
/// Bekleyen bir kurulum varsa yeni süreç başlatılmaz: kurulum betiği zaten
/// uygulamanın kapanmasını bekleyip kurulumdan sonra uygulamayı açar.
#[cfg(windows)]
pub fn schedule_restart() -> Result<(), String> {
    use std::sync::atomic::Ordering;

    if PENDING_INSTALL.load(Ordering::SeqCst) {
        return Ok(());
    }

    let exe = std::env::current_exe().map_err(|err| format!("Uygulama yolu bulunamadı: {err}"))?;
    let exe = strip_verbatim(&exe.to_string_lossy());
    let script = format!(
        "Start-Sleep -Seconds 1; Start-Process -FilePath '{}'",
        ps_quote(&exe)
    );

    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    platform::hide_console(&mut cmd);
    cmd.spawn()
        .map_err(|err| format!("Yeniden başlatma başlatılamadı: {err}"))?;
    Ok(())
}

/// Geliştirici git modunda güncelleme.
///
/// Son kullanıcı akışı (`release`) `crate::updater` üzerinden yürür; burada
/// yalnızca depo çekilip yerelde derlenir.
pub fn apply(settings: &Settings) -> Result<String, String> {
    let mode = normalize_mode(&settings.update_mode);
    if mode == "off" {
        return Err("Güncelleme kaynağı kapalı (Ayarlar → Güncelleme)".into());
    }
    if mode != "git" {
        return Err("Güvenli güncelleme akışı güncelleme sunucusu üzerinden yürütülür".into());
    }

    store::backup_state();
    let result = apply_git(settings);
    // Kurulum durum dosyasına dokunduysa son yedekten geri getir.
    store::restore_backup_if_missing();
    result
}

/// Git modunda çekme + derleme/kurulum.
fn apply_git(settings: &Settings) -> Result<String, String> {
    let info = git_info(settings);
    if !info.repo {
        return Err(if info.error.is_empty() {
            "Git deposu bulunamadı".into()
        } else {
            info.error
        });
    }
    if !info.error.is_empty() {
        return Err(info.error);
    }

    let mut parts: Vec<String> = Vec::new();
    if info.behind > 0 {
        parts.push(git_pull(settings)?);
    }
    parts.push(build_install(settings)?);
    Ok(parts.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison() {
        assert!(is_newer("1.0.1", "1.0.0"));
        assert!(is_newer("1.10.0", "1.9.9"));
        assert!(is_newer("v2.0.0", "1.99.99"));
        assert!(!is_newer("1.0.0", "1.0.0"));
        assert!(!is_newer("0.9.9", "1.0.0"));
        assert!(is_newer("1.2", "1.1.9"));
        assert_eq!(version_parts("v1.2.3-beta"), vec![1, 2, 3]);
    }

    #[test]
    fn github_remote_forms_are_parsed() {
        assert_eq!(
            github_slug("git@github.com:serhatturkmen/dot-orkestraci-robot.git").as_deref(),
            Some("serhatturkmen/dot-orkestraci-robot")
        );
        assert_eq!(
            github_slug("https://github.com/serhatturkmen/dot-orkestraci-robot.git").as_deref(),
            Some("serhatturkmen/dot-orkestraci-robot")
        );
        assert_eq!(
            github_slug("ssh://git@github.com/serhatturkmen/dot-orkestraci-robot").as_deref(),
            Some("serhatturkmen/dot-orkestraci-robot")
        );
        assert_eq!(github_slug("https://gitlab.com/a/b.git"), None);
        assert_eq!(
            https_url("serhatturkmen/dot-orkestraci-robot"),
            "https://github.com/serhatturkmen/dot-orkestraci-robot.git"
        );
    }

    #[test]
    fn legacy_modes_move_to_release() {
        assert_eq!(normalize_mode("manifest"), "release");
        assert_eq!(normalize_mode(""), "release");
        assert_eq!(normalize_mode("release"), "release");
        assert_eq!(normalize_mode("git"), "release");
        assert_eq!(normalize_mode("off"), "off");
    }

    #[test]
    fn off_mode_reports_disabled() {
        let settings = Settings {
            update_mode: "off".into(),
            ..Settings::default()
        };
        let result = check(&settings);
        assert_eq!(result.mode, "off");
        assert!(result.error.contains("kapalı"));
    }

    #[cfg(unix)]
    #[test]
    fn shell_quote_escapes_single_quotes() {
        assert_eq!(shell_quote("/tmp/a b"), "'/tmp/a b'");
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
    }

    #[test]
    #[ignore]
    fn repo_dir_resolves_to_repository_root() {
        let dir = repo_dir(&Settings::default());
        println!("çözümlenen depo: {}", dir.display());
        assert!(dir.join("src-tauri/Cargo.toml").is_file());
    }

    /// Geçersiz token'ın anlaşılır hata verdiğini doğrular (elle, ağ gerekir).
    #[test]
    #[ignore]
    fn check_with_invalid_token_is_friendly() {
        let Ok(dir) = std::env::var("DOT_DOR_REPO") else {
            return;
        };
        let settings = Settings {
            update_git_dir: dir,
            update_git_branch: "master".into(),
            update_git_token: "ghp_invalid_token_for_test".into(),
            ..Settings::default()
        };
        let result = check(&settings);
        println!("error={}", result.error);
        assert!(!result.error.is_empty());
        let lower = result.error.to_lowercase();
        assert!(
            result.error.contains("Depoya erişilemedi")
                || lower.contains("authentication")
                || lower.contains("repository not found")
        );
    }

    /// Kayıtlı `state.json` ayarlarıyla gerçek kontrol (elle doğrulama).
    #[test]
    #[ignore]
    fn check_saved_settings() {
        let state = store::load();
        let result = check(&state.settings);
        println!(
            "mode={} available={} latest={} error={}",
            result.mode, result.available, result.latest_version, result.error
        );
        if let Some(git) = &result.git {
            println!(
                "repo={} dir={} remote={} branch={} behind={} dirty={} error={}",
                git.repo, git.dir, git.remote, git.branch, git.behind, git.dirty, git.error
            );
        }
    }

    /// Gerçek depoyu (gizli GitHub) kontrol eder:
    /// `DOT_DOR_REPO=/yol/depo cargo test check_real_repo -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn check_real_repo() {
        let Ok(dir) = std::env::var("DOT_DOR_REPO") else {
            return;
        };
        let settings = Settings {
            update_git_dir: dir,
            update_git_branch: "main".into(), // master'a geri düşmeli
            ..Settings::default()
        };
        let result = check(&settings);
        println!(
            "mode={} available={} latest={} error={}",
            result.mode, result.available, result.latest_version, result.error
        );
        if let Some(git) = &result.git {
            println!(
                "repo={} remote={} branch={} commit={} behind={} ahead={} dirty={} last={}",
                git.repo,
                git.remote,
                git.branch,
                git.commit,
                git.behind,
                git.ahead,
                git.dirty,
                git.latest_commit
            );
        }
        assert!(result.git.as_ref().map(|git| git.repo).unwrap_or(false));
    }
}
