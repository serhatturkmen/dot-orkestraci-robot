use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::model::{
    DiscoveredSession, Message, Session, SessionActivity, Settings, TerminalResult, ToolRef,
};
use crate::platform;
use crate::store;
use crate::{AppState, PendingPermission, Runner, Runners, TerminalRuns};

// ---------------------------------------------------------------------------
//  Yollar
// ---------------------------------------------------------------------------
pub fn encode_cwd(cwd: &str) -> String {
    cwd.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Claude Code'un klasör adından çalışma dizinini geri üretir.
///
/// Windows'ta `C--Users-NST-proje` biçimindeki adlar `C:\Users\NST\proje`
/// olarak çözülür; diğer platformlarda eski `/…/…` davranışı korunur.
fn decode_cwd(encoded: &str) -> String {
    #[cfg(windows)]
    {
        let mut chars = encoded.chars();
        if let (Some(drive), Some('-')) = (chars.next(), chars.next()) {
            if drive.is_ascii_alphabetic() {
                let rest: String = chars.map(|ch| if ch == '-' { '\\' } else { ch }).collect();
                return format!("{drive}:{rest}");
            }
        }
    }
    format!("/{}", encoded.trim_start_matches('-').replace('-', "/"))
}

pub fn projects_dir(settings: &Settings) -> PathBuf {
    if !settings.projects_dir.trim().is_empty() {
        return store::expand(&settings.projects_dir);
    }
    if let Ok(custom) = std::env::var("DOT_CLAUDE_PROJECTS_DIR") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    store::home().join(".claude").join("projects")
}

pub fn find_bin(settings: &Settings) -> String {
    locate(settings).unwrap_or_else(|| "claude".to_string())
}

/// Claude Code çalıştırılabilir dosyasını arar; bulamazsa `None` döner.
///
/// Sıra: ayarlardaki açık yol → `CLAUDE_BIN` → bilinen kurulum konumları →
/// `PATH` (Windows'ta `PATHEXT` uzantılarıyla, ör. npm'in `claude.cmd`'si).
fn locate(settings: &Settings) -> Option<String> {
    let explicit = settings.claude_bin.trim();
    if !explicit.is_empty() {
        let p = store::expand(explicit);
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    if let Ok(env_bin) = std::env::var("CLAUDE_BIN") {
        let p = store::expand(&env_bin);
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    let mut candidates: Vec<PathBuf> = vec![
        store::home().join(".local/bin/claude"),
        store::home().join(".claude/local/claude"),
    ];
    #[cfg(windows)]
    {
        // Claude Code Windows'ta ya yerel bir .exe (resmî kurulum) ya da
        // npm'in ürettiği claude.cmd sarmalayıcısı olarak kurulur.
        candidates.push(store::home().join(".local/bin/claude.exe"));
        candidates.push(store::home().join(".local/bin/claude.cmd"));
        candidates.push(store::home().join(".claude/local/claude.exe"));
        candidates.push(store::home().join(".claude/local/claude.cmd"));
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                candidates.push(PathBuf::from(&appdata).join("npm/claude.cmd"));
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if !local.trim().is_empty() {
                candidates.push(PathBuf::from(&local).join("Programs/claude/claude.exe"));
                candidates.push(PathBuf::from(&local).join("Programs/Claude/claude.exe"));
            }
        }
    }
    #[cfg(unix)]
    {
        candidates.push(PathBuf::from("/usr/local/bin/claude"));
        candidates.push(PathBuf::from("/usr/bin/claude"));
    }
    for c in candidates {
        if c.is_file() {
            return Some(c.to_string_lossy().to_string());
        }
    }
    platform::which("claude")
}

/// Claude Code bu makinede kullanılabilir mi?
pub fn is_installed(settings: &Settings) -> bool {
    locate(settings).is_some()
}

// ---------------------------------------------------------------------------
//  Kurulum durumu ve günlüğü
//
//  Kurulum sessiz çalışır: kullanıcıya soru sorulmaz. Ancak "sessiz" ile
//  "görünmez" aynı şey değildir; native Claude Code ~380 MB indirdiği için
//  dakikalarca sürebilir. Arayüz bu durumu okuyup ilerlemeyi gösterebilsin,
//  başarısızlık da sonradan teşhis edilebilsin diye durum bellekte ve
//  yapılandırma klasöründeki `install.log` dosyasında tutulur.
// ---------------------------------------------------------------------------

/// Kurulumun o anki aşaması.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    /// Claude Code çalıştırılabilir dosyası bulundu mu?
    pub installed: bool,
    /// `idle` | `installing` | `ok` | `error`
    pub phase: String,
    /// Kullanıcıya gösterilebilecek kısa açıklama.
    pub message: String,
    /// Son güncelleme zamanı (unix saniye).
    pub updated_at: i64,
    /// Kurulum günlüğünün yolu (varsa).
    pub log_path: String,
}

static INSTALL_STATE: Mutex<Option<(String, String, i64)>> = Mutex::new(None);

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Kurulum günlüğünün yolu: `<yapılandırma>/install.log`.
pub fn install_log_path() -> PathBuf {
    store::config_dir().join("install.log")
}

/// Kurulum günlüğüne zaman damgalı bir satır ekler.
///
/// Günlük yazılamazsa sessizce yok sayılır; kurulum akışı bozulmaz.
fn install_log(line: &str) {
    let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    let entry = format!("[{stamp}] {line}\n");
    let path = install_log_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = file.write_all(entry.as_bytes());
    }
}

fn set_install_phase(phase: &str, message: &str) {
    if let Ok(mut guard) = INSTALL_STATE.lock() {
        *guard = Some((phase.to_string(), message.to_string(), now_secs()));
    }
    install_log(&format!("{phase}: {message}"));
}

/// Son kurulum durumunu döndürür.
pub fn install_status(settings: &Settings) -> InstallStatus {
    let installed = is_installed(settings);
    let (phase, message, updated_at) = INSTALL_STATE
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .unwrap_or_else(|| ("idle".to_string(), String::new(), 0));

    let (phase, message) = if installed && phase != "installing" {
        ("ok".to_string(), message)
    } else {
        (phase, message)
    };

    InstallStatus {
        installed,
        phase,
        message,
        updated_at,
        log_path: install_log_path().to_string_lossy().to_string(),
    }
}

/// Claude Code kurulu değilse sessizce kurar; kuruluysa hiçbir şey yapmaz.
///
/// Kurulum iki platformda da kullanıcıya soru sormadan çalışır:
/// resmî kurulum betiği (Node.js gerektirmez), olmazsa npm'e düşer.
pub fn ensure_installed(settings: &Settings) -> Result<String, String> {
    if is_installed(settings) {
        let bin = find_bin(settings);
        set_install_phase("ok", &format!("Claude Code zaten kurulu: {bin}"));
        return Ok(format!("Claude Code zaten kurulu: {bin}"));
    }

    set_install_phase(
        "installing",
        "Claude Code indiriliyor ve kuruluyor (ilk seferde birkaç dakika sürebilir)…",
    );

    let mut errors: Vec<String> = Vec::new();
    if let Err(err) = run_native_install() {
        errors.push(format!("resmî kurulum: {err}"));
        set_install_phase(
            "installing",
            &format!("Resmî kurulum başarısız, npm deneniyor: {err}"),
        );
    }

    // Resmî betik başarısız olduysa (ya da kurulu yolu bulunamadıysa) npm dene.
    if !is_installed(settings) {
        if let Err(err) = run_npm_install() {
            errors.push(format!("npm kurulumu: {err}"));
        }
    }

    if is_installed(settings) {
        let bin = find_bin(settings);
        set_install_phase("ok", &format!("Claude Code kuruldu: {bin}"));
        Ok(format!("Claude Code kuruldu: {bin}"))
    } else {
        let detail = if errors.is_empty() {
            "Kurulum betiği çalıştı ama çalıştırılabilir dosya bulunamadı.".to_string()
        } else {
            errors.join("; ")
        };
        let message = format!("Claude Code kurulamadı. {detail}");
        set_install_phase("error", &message);
        Err(message)
    }
}

// ---------------------------------------------------------------------------
//  İlk kurulum onayları (onboarding + dizin güveni)
//
//  DOR oturumları başsız (headless) çalışır ve izin isteklerini SDK kontrol
//  protokolüyle alır. Ancak Claude Code'un ilk açılış adımları (karşılama,
//  tema, "bu klasöre güveniyor musun?" onayı) etkileşimli TUI akışının
//  parçasıdır; başsız oturuma hiç ulaşmaz. Bu yüzden temiz bir makinede ilk
//  oturum takılır ve kullanıcı soruları Terminal sekmesinde yanıtlamak zorunda
//  kalır.
//
//  Çözüm iki katmanlıdır:
//    1. Arayüz, kullanıcının seçtiği çalışma klasörü için güven onayını
//       `TrustDialog` ile açıkça sorar (`is_trusted` / `trust_folder`).
//       Onay, terminaldeki "hızlı güvenlik kontrolü" ile aynı şekilde
//       `~/.claude.json` dosyasına yazılır; bir klasör için bir kez sorulur.
//    2. `spawn` öncesindeki `ensure_onboarding` yedek olarak kalır: sorunun
//       arayüzden geçmediği akışlarda (şirket portalının kendi oluşturduğu
//       klasörler, eski kartlar) oturum yine takılmasın diye onboarding ve
//       güven alanlarını yazar. Genel izin modeli gevşetilmez;
//       `bypassPermissions` açılmaz.
// ---------------------------------------------------------------------------

fn claude_config_path() -> PathBuf {
    store::home().join(".claude.json")
}

/// `~/.claude.json` dosyasını okur; yoksa veya bozuksa boş bir nesne döner.
fn read_config() -> serde_json::Value {
    fs::read_to_string(claude_config_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| serde_json::Value::Object(serde_json::Map::new()))
}

/// `~/.claude.json` dosyasını geçici dosya üzerinden atomik olarak yazar.
fn write_config(root: &serde_json::Value) -> bool {
    let path = claude_config_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(text) = serde_json::to_string_pretty(root) else {
        return false;
    };
    let tmp = path.with_extension("json.dor-tmp");
    if !fs::write(&tmp, text).is_ok() {
        return false;
    }
    if fs::rename(&tmp, &path).is_ok() {
        true
    } else {
        let _ = fs::remove_file(&tmp);
        false
    }
}

/// `projects` haritasında bu klasörle eşleşen anahtarlar.
///
/// CLI, Windows'ta proje anahtarını ileri eğik çizgiyle tutar
/// (ör. `C:/Users/ada/proje`). Eşleşmeyi garanti etmek için hem
/// normalize edilmiş hem de ham biçim kullanılır.
fn project_keys(dir: &str) -> Vec<String> {
    let normalized = if cfg!(windows) {
        dir.replace('\\', "/")
    } else {
        dir.to_string()
    };
    let mut keys = vec![normalized];
    if keys[0] != dir {
        keys.push(dir.to_string());
    }
    keys
}

/// `~/.claude.json` içine yalnızca klasör güven onayını işler.
///
/// Saf fonksiyon: dosya G/Ç yapmaz. Dönüş değeri bir alan değiştiyse `true`
/// olur. Kök nesne değilse hiçbir şey yazmaz ve `false` döner.
fn apply_trust(root: &mut serde_json::Value, dir: &str) -> bool {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Some(map) = root.as_object_mut() else {
        return false;
    };
    let projects = map
        .entry("projects")
        .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
    let Some(projects) = projects.as_object_mut() else {
        return false;
    };

    let mut changed = false;
    for key in project_keys(trimmed) {
        let entry = projects
            .entry(key)
            .or_insert_with(|| serde_json::Value::Object(serde_json::Map::new()));
        if let Some(entry) = entry.as_object_mut() {
            if entry
                .get("hasTrustDialogAccepted")
                .and_then(|v| v.as_bool())
                != Some(true)
            {
                entry.insert(
                    "hasTrustDialogAccepted".into(),
                    serde_json::Value::Bool(true),
                );
                changed = true;
            }
        }
    }
    changed
}

/// Bu klasör için güven onayı (`hasTrustDialogAccepted`) verilmiş mi?
///
/// Saf fonksiyon: `read_config` sonucu üzerinde çalışır.
fn is_trusted_value(root: &serde_json::Value, dir: &str) -> bool {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Some(projects) = root.get("projects").and_then(|v| v.as_object()) else {
        return false;
    };
    project_keys(trimmed).iter().any(|key| {
        projects
            .get(key)
            .and_then(|entry| entry.get("hasTrustDialogAccepted"))
            .and_then(|v| v.as_bool())
            == Some(true)
    })
}

/// Güven onayının hangi klasör için geçerli olacağını belirler.
///
/// Oturum başlatırken (`spawn`) boş/geçersiz klasör ev dizinine düşer; burada
/// da aynı kural kullanılır ki yazılan anahtar spawn'ın yazdığıyla eşleşsin.
fn trust_dir(cwd: &str) -> String {
    let dir = cwd.trim();
    if !dir.is_empty() && store::is_dir(dir) {
        dir.to_string()
    } else {
        store::home().to_string_lossy().to_string()
    }
}

/// Bu klasör Claude Code'da güvenilir işaretli mi?
///
/// Arayüz, yeni oturum açmadan önce bu durumla güven onayı penceresini
/// gösterip göstermeyeceğine karar verir. Dosya okunamazsa `false` döner;
/// bu durumda arayüz onayı sorar.
pub fn is_trusted(cwd: &str) -> bool {
    is_trusted_value(&read_config(), &trust_dir(cwd))
}

/// Kullanıcının açık onayıyla klasörü güvenilir işaretler.
///
/// Yalnızca `projects.<klasör>.hasTrustDialogAccepted` yazar;
/// `hasCompletedOnboarding` gibi genel alanlara dokunmaz. Klasör zaten
/// güvenilir işaretliyse dosya değiştirilmeden `true` döner.
pub fn trust_folder(cwd: &str) -> bool {
    let dir = trust_dir(cwd);
    let mut root = read_config();
    if !apply_trust(&mut root, &dir) {
        // Değişiklik yok: ya zaten güvenilir işaretli ya da kök bozuk.
        return is_trusted_value(&root, &dir);
    }
    if write_config(&root) {
        install_log(&format!(
            "onboarding: klasor guveni kullanici onayiyla yazildi ({dir})"
        ));
        true
    } else {
        false
    }
}

/// `~/.claude.json` içeriğine onboarding ve dizin güveni alanlarını işler.
///
/// Saf fonksiyon: dosya G/Ç yapmaz, yalnızca JSON değerini günceller. Dönüş
/// değeri herhangi bir alan değiştiyse `true` olur.
fn apply_onboarding(root: &mut serde_json::Value, cwd: &str) -> bool {
    let mut changed = false;

    // Karşılama/tema adımları: bir kez tamamlandıysa tekrar sorulmaz.
    match root.as_object_mut() {
        Some(map) => {
            if map.get("hasCompletedOnboarding").and_then(|v| v.as_bool()) != Some(true) {
                map.insert(
                    "hasCompletedOnboarding".into(),
                    serde_json::Value::Bool(true),
                );
                changed = true;
            }
        }
        None => return false,
    }

    // Yalnızca kullanıcının açıkça açtığı klasör için güven onayı.
    if apply_trust(root, cwd) {
        changed = true;
    }

    changed
}

/// `~/.claude.json` içinde onboarding ve dizin güveni tamam; eksikse ekler.
///
/// Dönüş değeri dosya değiştirildiyse `true` olur. Dosya bozuksa veya
/// yazılamazsa sessizce `false` döner; oturum yine başlatılır.
pub fn ensure_onboarding(cwd: &str) -> bool {
    let mut root = read_config();
    if !apply_onboarding(&mut root, cwd) {
        return false;
    }
    if write_config(&root) {
        install_log(&format!("onboarding: guven onayi yazildi ({cwd})"));
        true
    } else {
        false
    }
}

/// Bir komutu sessizce çalıştırır ve çıktısını (hata varsa hatayı) döndürür.
fn run_capture(mut cmd: Command) -> Result<String, String> {
    platform::hide_console(&mut cmd);
    cmd.stdin(Stdio::null());
    let out = cmd
        .output()
        .map_err(|err| format!("komut başlatılamadı: {err}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(if stdout.is_empty() { stderr } else { stdout })
    } else if stderr.is_empty() {
        Err(stdout)
    } else {
        Err(stderr)
    }
}

#[cfg(windows)]
fn run_native_install() -> Result<String, String> {
    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$ErrorActionPreference='Stop'; irm 'https://claude.ai/install.ps1' | iex",
    ]);
    run_capture(cmd)
}

#[cfg(not(windows))]
fn run_native_install() -> Result<String, String> {
    // Kurulum ağdan indirme yaptığı için makul bir üst sınır koy.
    let cmd = platform::shell_command("timeout 900 curl -fsSL https://claude.ai/install.sh | bash");
    run_capture(cmd)
}

/// Son çare: npm varsa resmî paketi global olarak kur.
fn run_npm_install() -> Result<String, String> {
    if platform::which("npm").is_none() {
        return Err("npm bulunamadı".into());
    }
    let cmd = platform::command_for(
        "npm",
        &[
            "install".to_string(),
            "-g".to_string(),
            "@anthropic-ai/claude-code".to_string(),
        ],
    );
    run_capture(cmd)
}

pub fn transcript_for(session_id: &str, cwd: &str, settings: &Settings) -> Option<PathBuf> {
    let root = projects_dir(settings);
    if !root.is_dir() {
        return None;
    }
    if !cwd.trim().is_empty() {
        let direct = root
            .join(encode_cwd(cwd))
            .join(format!("{session_id}.jsonl"));
        if direct.is_file() {
            return Some(direct);
        }
    }
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            if !entry.path().is_dir() {
                continue;
            }
            let candidate = entry.path().join(format!("{session_id}.jsonl"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
//  Transkript ayrıştırma
// ---------------------------------------------------------------------------
fn ts_from(raw: &str) -> f64 {
    chrono::DateTime::parse_from_rfc3339(raw)
        .map(|d| d.timestamp_millis() as f64 / 1000.0)
        .unwrap_or(0.0)
}

fn content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|b| {
                if b.get("type").and_then(|v| v.as_str()) == Some("text") {
                    b.get("text").and_then(|v| v.as_str()).map(str::to_string)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// `<tag>içerik</tag>` bloğunun içeriğini döndürür.
fn tag_inner(text: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = text.find(&open)? + open.len();
    let end = text[start..].find(&close)? + start;
    Some(text[start..end].to_string())
}

/// Claude Code'un sarmaladığı eğik çizgi komutunu okunur hâle getirir.
/// `<command-name>/model</command-name>…<command-args>x</command-args>` → `/model x`
fn command_text(text: &str) -> Option<String> {
    let name = tag_inner(text, "command-name")?;
    let name = name.trim();
    if name.is_empty() {
        return None;
    }
    let args = tag_inner(text, "command-args").unwrap_or_default();
    let args = args.trim();
    if args.is_empty() {
        Some(name.to_string())
    } else {
        Some(format!("{name} {args}"))
    }
}

/// `<local-command-stdout>…</local-command-stdout>` sarmalını açar.
fn command_output(text: &str) -> String {
    tag_inner(text, "local-command-stdout")
        .or_else(|| tag_inner(text, "local-command-stderr"))
        .unwrap_or_else(|| text.to_string())
        .trim()
        .to_string()
}

/// Claude Code'un transkripte `type: "user"` olarak yazdığı sistem
/// bildirimlerini (görev bildirimi gibi) tanır. Bu kayıtlar kullanıcı
/// mesajı değildir; `isMeta` yerine `promptSource`/`origin` ile işaretlenir.
fn is_system_injected(value: &Value) -> bool {
    if value.get("type").and_then(|v| v.as_str()) != Some("user") {
        return false;
    }
    if value.get("promptSource").and_then(|v| v.as_str()) == Some("system") {
        return true;
    }
    value
        .get("origin")
        .and_then(|o| o.get("kind"))
        .and_then(|k| k.as_str())
        == Some("task-notification")
}

/// Metne gömülü `<task-notification>…</task-notification>` bloklarını kaldırır.
/// SDK, bekleyen görev bildirimini bazen doğrudan kullanıcı promptunun içine
/// eklediği için metin temizliği gerekir.
fn strip_task_notifications(text: &str) -> String {
    const OPEN: &str = "<task-notification>";
    const CLOSE: &str = "</task-notification>";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(OPEN) {
        out.push_str(&rest[..start]);
        let Some(offset) = rest[start..].find(CLOSE) else {
            // Kapanış etiketi yoksa bozmamak için kalanı olduğu gibi bırak.
            out.push_str(&rest[start..]);
            return out;
        };
        rest = &rest[start + offset + CLOSE.len()..];
    }
    out.push_str(rest);
    out
}

/// Akıştaki `assistant` olayından gösterilecek metni çıkarır.
/// Eğik çizgi komutlarında metin `local_command_source` içinde gelir; onu da
/// kullanır. Sarmalayıcı etiketler temizlenir.
pub fn assistant_text(value: &Value) -> String {
    let msg = value.get("message");
    let mut texts: Vec<String> = Vec::new();
    if let Some(blocks) = msg
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_array())
    {
        for block in blocks {
            if block.get("type").and_then(|v| v.as_str()) == Some("text") {
                if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                    if !text.trim().is_empty() {
                        texts.push(text.to_string());
                    }
                }
            }
        }
    }

    let joined = command_output(&texts.join("\n\n"));
    if !joined.trim().is_empty() {
        return joined;
    }

    // `/model` gibi komutlarda içerik boş, çıktı local_command_source'ta olur.
    for source in [
        value.get("local_command_source").and_then(|v| v.as_str()),
        msg.and_then(|m| m.get("local_command_source"))
            .and_then(|v| v.as_str()),
    ]
    .into_iter()
    .flatten()
    {
        let cleaned = command_output(source);
        if !cleaned.trim().is_empty() {
            return cleaned;
        }
    }

    String::new()
}

pub fn tool_detail(input: Option<&Value>) -> String {
    let Some(obj) = input.and_then(|v| v.as_object()) else {
        return String::new();
    };
    for key in [
        "command",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "prompt",
        "description",
    ] {
        if let Some(Value::String(s)) = obj.get(key) {
            let compact = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if compact.is_empty() {
                continue;
            }
            return if compact.chars().count() > 90 {
                format!("{}…", compact.chars().take(90).collect::<String>())
            } else {
                compact
            };
        }
    }
    String::new()
}

/// Metni en fazla `limit` karaktere indirger; uzunsa sonuna `…` ekler.
fn cap_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        format!("{}…", text.chars().take(limit).collect::<String>())
    }
}

/// Canlı akıştaki `assistant` olayındaki araç çağrıları.
///
/// Her çağrı için (`tool_use_id`, araç adı, tek satırlık özet) döner.
/// Sohbet penceresinde komut etkinliği olarak gösterilir; sonuç çıktısı
/// `tool_result` olayıyla aynı `tool_use_id` üzerinden eşleştirilir.
fn assistant_tool_calls(value: &Value) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    let Some(blocks) = value
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_array())
    else {
        return out;
    };
    for block in blocks {
        if block.get("type").and_then(|v| v.as_str()) != Some("tool_use") {
            continue;
        }
        out.push((
            block
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            block
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("araç")
                .to_string(),
            tool_detail(block.get("input")),
        ));
    }
    out
}

/// Bir içerik bloğunun düz metni: ya doğrudan string ya da text blokları.
fn block_text(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.to_string();
    }
    if let Some(blocks) = content.as_array() {
        let texts: Vec<&str> = blocks
            .iter()
            .filter(|block| block.get("type").and_then(|v| v.as_str()) == Some("text"))
            .filter_map(|block| block.get("text").and_then(|v| v.as_str()))
            .collect();
        return texts.join("\n");
    }
    String::new()
}

/// `user` olayındaki araç sonuçları: (`tool_use_id`, çıktı metni).
fn tool_results(value: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Some(blocks) = value
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_array())
    else {
        return out;
    };
    for block in blocks {
        if block.get("type").and_then(|v| v.as_str()) != Some("tool_result") {
            continue;
        }
        out.push((
            block
                .get("tool_use_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            block_text(block.get("content").unwrap_or(&Value::Null)),
        ));
    }
    out
}

pub fn parse_transcript(path: &Path, limit: Option<usize>) -> Vec<Message> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let mut out: Vec<Message> = Vec::new();

    for line in reader.lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value
            .get("isSidechain")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        if value
            .get("isMeta")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        // Görev bildirimleri kullanıcı mesajı olarak yazılır ama kullanıcıya
        // ait değildir; sohbette balon olarak gösterilmemeli.
        if is_system_injected(&value) {
            continue;
        }
        let ts = value
            .get("timestamp")
            .and_then(|v| v.as_str())
            .map(ts_from)
            .unwrap_or(0.0);

        match value.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "summary" => {
                if let Some(summary) = value.get("summary").and_then(|v| v.as_str()) {
                    if !summary.trim().is_empty() {
                        out.push(Message {
                            role: "system".into(),
                            text: summary.trim().to_string(),
                            ts,
                            tools: Vec::new(),
                            model: String::new(),
                        });
                    }
                }
            }
            "user" => {
                let raw = content_text(value.get("message").and_then(|m| m.get("content")));
                // Eğik çizgi komutları transkriptte XML olarak saklanır; sadeleştir.
                let text = command_text(&raw).unwrap_or_else(|| raw.clone());
                // Bildirim, kullanıcının kendi promptuna gömülmüş olabilir.
                let text = strip_task_notifications(&text);
                let text = text.trim();
                if !text.is_empty() {
                    out.push(Message {
                        role: "user".into(),
                        text: text.to_string(),
                        ts,
                        tools: Vec::new(),
                        model: String::new(),
                    });
                }
            }
            "system" => {
                // Komut çıktıları (`/model`, `/cost`, …) system/local_command olarak yazılır.
                if value.get("subtype").and_then(|v| v.as_str()) == Some("local_command") {
                    let raw = value
                        .get("content")
                        .and_then(|v| v.as_str())
                        .unwrap_or_default();
                    let text = command_output(raw);
                    if !text.is_empty() {
                        out.push(Message {
                            role: "assistant".into(),
                            text,
                            ts,
                            tools: Vec::new(),
                            model: String::new(),
                        });
                    }
                }
            }
            "assistant" => {
                let msg = value.get("message").cloned().unwrap_or(Value::Null);
                let mut texts: Vec<String> = Vec::new();
                let mut tools: Vec<ToolRef> = Vec::new();
                if let Some(blocks) = msg.get("content").and_then(|v| v.as_array()) {
                    for block in blocks {
                        match block.get("type").and_then(|v| v.as_str()) {
                            Some("text") => {
                                if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                                    if !text.trim().is_empty() {
                                        texts.push(text.trim().to_string());
                                    }
                                }
                            }
                            Some("tool_use") => tools.push(ToolRef {
                                name: block
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("araç")
                                    .to_string(),
                                detail: tool_detail(block.get("input")),
                            }),
                            _ => {}
                        }
                    }
                }
                let text = texts.join("\n\n");
                // Yalnızca araç çağrısı içeren asistan kayıtları geçmişte
                // boş balon olarak görünür; metni olmayanları atla.
                if !text.is_empty() {
                    out.push(Message {
                        role: "assistant".into(),
                        text,
                        ts,
                        tools,
                        model: msg
                            .get("model")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    });
                }
            }
            _ => {}
        }
    }

    if let Some(limit) = limit {
        if out.len() > limit {
            out = out.split_off(out.len() - limit);
        }
    }
    out
}

// ---------------------------------------------------------------------------
//  Oturum keşfi
// ---------------------------------------------------------------------------
pub fn discover(settings: &Settings) -> Vec<DiscoveredSession> {
    let root = projects_dir(settings);
    let mut found: Vec<DiscoveredSession> = Vec::new();
    let Ok(projects) = fs::read_dir(&root) else {
        return found;
    };

    for project in projects.flatten() {
        if !project.path().is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(project.path()) else {
            continue;
        };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let mut cwd = String::new();
            let mut title = String::new();
            let mut model = String::new();
            let mut last_ts = 0.0f64;
            let mut outputs = 0u32;

            if let Ok(fh) = fs::File::open(&path) {
                for line in BufReader::new(fh).lines().map_while(Result::ok) {
                    let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
                        continue;
                    };
                    if cwd.is_empty() {
                        if let Some(c) = value.get("cwd").and_then(|v| v.as_str()) {
                            cwd = c.to_string();
                        }
                    }
                    match value.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                        "assistant" => {
                            outputs += 1;
                            if model.is_empty() {
                                if let Some(m) = value
                                    .get("message")
                                    .and_then(|m| m.get("model"))
                                    .and_then(|v| v.as_str())
                                {
                                    model = m.to_string();
                                }
                            }
                            if let Some(t) = value.get("timestamp").and_then(|v| v.as_str()) {
                                last_ts = last_ts.max(ts_from(t));
                            }
                        }
                        "user" if title.is_empty() => {
                            if value
                                .get("isMeta")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                            {
                                continue;
                            }
                            if is_system_injected(&value) {
                                continue;
                            }
                            let raw =
                                content_text(value.get("message").and_then(|m| m.get("content")));
                            let text = strip_task_notifications(&raw);
                            let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
                            if !compact.is_empty() {
                                title = compact.chars().take(70).collect();
                            }
                        }
                        _ => {}
                    }
                }
            }

            if cwd.is_empty() {
                let encoded = project.file_name().to_string_lossy().to_string();
                cwd = decode_cwd(&encoded);
            }
            if last_ts == 0.0 {
                last_ts = file
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs_f64())
                    .unwrap_or(0.0);
            }

            found.push(DiscoveredSession {
                id: id.to_string(),
                cwd,
                title: if title.is_empty() {
                    "(boş oturum)".into()
                } else {
                    title
                },
                model,
                last_activity: last_ts,
                outputs,
                path: path.to_string_lossy().to_string(),
            });
        }
    }

    found.sort_by(|a, b| {
        b.last_activity
            .partial_cmp(&a.last_activity)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    found
}

// ---------------------------------------------------------------------------
//  Akışlı çalıştırma
// ---------------------------------------------------------------------------
#[derive(Default)]
struct UsageTotals {
    input: u64,
    output: u64,
    cache_creation: u64,
    cache_read: u64,
}

fn add_usage(totals: &mut UsageTotals, usage: &Value) {
    let get = |key: &str| usage.get(key).and_then(|v| v.as_u64()).unwrap_or(0);
    totals.input += get("input_tokens");
    totals.output += get("output_tokens");
    totals.cache_creation += get("cache_creation_input_tokens");
    totals.cache_read += get("cache_read_input_tokens");
}

fn emit(app: &AppHandle, payload: Value) {
    let _ = app.emit("runner://event", payload);
}

/// Model sağlayıcısı geçici olarak dolu/meşgulse oturum ölmesin diye
/// bu süre boyunca aynı mesaj yeniden denenir.
const RETRY_WINDOW: Duration = Duration::from_secs(30);
/// İki deneme arasındaki bekleme.
const RETRY_INTERVAL: Duration = Duration::from_secs(2);

/// Sağlayıcının "model dolu / aşırı yük" benzeri geçici hatası mı?
/// Kalıcı hatalar (bağlam taşması, kimlik doğrulama, kota bitmesi) denenmez.
fn retryable_model_error(text: &str) -> bool {
    let lower = text.to_lowercase();
    const PERMANENT: &[&str] = &[
        "context_length",
        "context length",
        "prompt is too long",
        "maximum context",
        "invalid api key",
        "authentication_error",
        "permission_error",
        "insufficient",
    ];
    if PERMANENT.iter().any(|p| lower.contains(p)) {
        return false;
    }
    const TRANSIENT: &[&str] = &[
        "overloaded",
        "rate_limit",
        "rate limit",
        "too many requests",
        "429",
        "529",
        "at capacity",
        "capacity",
        "model is full",
        "model_full",
        "model dolu",
        "temporarily unavailable",
        "try again later",
        "server is busy",
        "sunucu meşgul",
        "sunucu dolu",
        "yoğun",
        "aşırı yük",
    ];
    TRANSIENT.iter().any(|p| lower.contains(p))
}

pub fn spawn(
    app: AppHandle,
    runners: Runners,
    session: Session,
    prompt: String,
    settings: Settings,
) -> Result<(), String> {
    let bin = find_bin(&settings);
    let cwd = if store::is_dir(&session.cwd) {
        session.cwd.clone()
    } else {
        store::home().to_string_lossy().to_string()
    };

    let resume = transcript_for(&session.id, &session.cwd, &settings).is_some();

    // Temiz makinede ilk oturumun takılmaması için onboarding/dizin güveni
    // onaylarını önceden yaz (yalnızca bu çalışma klasörü için).
    ensure_onboarding(&cwd);

    // Mesaj stdin'den akış olarak verilir; böylece süreç açık kalır ve
    // araç izinleri (`can_use_tool`) ekrandaki seçeneklerle yanıtlanabilir.
    // Kısmi (token token) yanıtlar istenmez: arayüz yalnızca tamamlanmış
    // sonucu, hataları ve izin sorularını gösterir. Bu, her parçada biriken
    // metnin tümünün IPC'den geçmesini de önler.
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-prompts",
        "host",
        // Claude Code 2.1.x'te yalnızca `--permission-prompts host` yetmez: CLI
        // onay gerektiren araçları (Bash vb.) uygulamaya sormadan "This command
        // requires approval" diye reddeder. SDK'nın kullandığı stdio kanalı
        // açıkça istenince `can_use_tool` isteği ekrana ulaşır.
        "--permission-prompt-tool",
        "stdio",
    ]
    .into_iter()
    .map(String::from)
    .collect();

    if resume {
        args.push("--resume".into());
        args.push(session.id.clone());
    } else {
        args.push("--session-id".into());
        args.push(session.id.clone());
    }

    let model = if settings.ignore_session_model {
        // Sağlayıcı değişince eski kartların model adı geçersiz olabilir;
        // bu durumda ANTHROPIC_MODEL (veya CLI varsayılanı) kullanılır.
        String::new()
    } else if !session.model.trim().is_empty() {
        session.model.trim().to_string()
    } else {
        settings.default_model.trim().to_string()
    };
    if !model.is_empty() {
        args.push("--model".into());
        args.push(model);
    }

    let mode = if !session.permission_mode.trim().is_empty() {
        session.permission_mode.trim().to_string()
    } else {
        settings.default_permission_mode.trim().to_string()
    };
    if !mode.is_empty() {
        args.push("--permission-mode".into());
        args.push(mode);
    }

    let mut cmd = platform::command_for(&bin, &args);
    platform::hide_console(&mut cmd);
    cmd.current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // CLI, izin istemlerini yalnızca kendisini SDK ana makinesi olarak tanıtan
    // süreçlere yönlendirir. Bu değişken olmadan `--permission-prompts host`
    // etkisiz kalır ve istemler doğrudan reddedilir.
    cmd.env("CLAUDE_CODE_ENTRYPOINT", "sdk-ts");
    apply_env(&mut cmd, &settings.env_extra);
    // Auto mode'un sunucu taraflı güvenlik kontrolleri yalnızca Anthropic uç
    // noktasına doğrudan bağlanınca ücretsiz çalışır. Arada bir LLM gateway'i
    // varsa istekteki `safeguards` alanı ve yanıttaki `safeguard_results`
    // kaybolur; Claude Code yerel sınıflandırıcıya düşer. Headless oturumda
    // (`-p`) bu uyarı cevaplanamadığı için her oturumda sohbete düşer.
    // Kontrolü baştan istememek davranışı değiştirmez, yalnızca uyarıyı keser.
    if !settings
        .env_extra
        .contains_key("CLAUDE_CODE_AUTO_MODE_SERVER")
    {
        let direct = settings
            .env_extra
            .get("ANTHROPIC_BASE_URL")
            .map(|url| url.contains("api.anthropic.com"))
            .unwrap_or(true);
        if !direct {
            cmd.env("CLAUDE_CODE_AUTO_MODE_SERVER", "0");
        }
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            let message = format!("Claude başlatılamadı ({bin}): {err}");
            emit(
                &app,
                json!({"sessionId": session.id, "kind": "error", "text": message}),
            );
            emit(
                &app,
                json!({"sessionId": session.id, "kind": "exit", "code": -1}),
            );
            return Err(message);
        }
    };

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "stdout alınamadı".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "stderr alınamadı".to_string())?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "stdin alınamadı".to_string())?;

    // SDK ana makinesi el sıkışması: CLI'ye kontrol protokolünü konuştuğumuzu
    // bildirir. Yanıtı (`control_response`) stdout tarafında yok sayarız.
    let initialize = json!({
        "type": "control_request",
        "request_id": "initialize-1",
        "request": {"subtype": "initialize", "hooks": {}, "sdkMcpServers": []}
    });
    let initial = json!({
        "type": "user",
        "message": {
            "role": "user",
            "content": [{"type": "text", "text": prompt}]
        }
    });
    if let Err(err) = writeln!(stdin, "{initialize}")
        .and_then(|_| writeln!(stdin, "{initial}"))
        .and_then(|_| stdin.flush())
    {
        let _ = child.kill();
        let message = format!("Mesaj Claude'a iletilemedi: {err}");
        emit(
            &app,
            json!({"sessionId": session.id, "kind": "error", "text": message}),
        );
        emit(
            &app,
            json!({"sessionId": session.id, "kind": "exit", "code": -1}),
        );
        return Err(message);
    }

    let runner = Arc::new(Mutex::new(Runner {
        child,
        stdin: Some(stdin),
        pending: HashMap::new(),
    }));

    runners
        .lock()
        .map_err(|_| "kilit hatası".to_string())?
        .insert(session.id.clone(), runner.clone());

    emit(
        &app,
        json!({"sessionId": session.id, "kind": "started", "resume": resume, "cwd": cwd}),
    );

    // Süreç sonuç üretmeden kapanırsa kullanıcıya nedenini gösterebilmek için
    // stderr'in son satırları saklanır.
    let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

    // --- stderr ---------------------------------------------------------
    {
        let app = app.clone();
        let sid = session.id.clone();
        let tail = stderr_tail.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let text: String = trimmed.chars().take(500).collect();
                if let Ok(mut lines) = tail.lock() {
                    lines.push(text.clone());
                    if lines.len() > 5 {
                        lines.remove(0);
                    }
                }
                emit(
                    &app,
                    json!({"sessionId": sid, "kind": "stderr", "text": text}),
                );
            }
        });
    }

    // --- stdout ---------------------------------------------------------
    {
        let app = app.clone();
        let sid = session.id.clone();
        let runner = runner.clone();
        let retry_prompt = prompt.clone();
        let stderr_tail = stderr_tail.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            // Tur sonucu (`result`) veya eğik çizgi komutu çıktısı geldi mi?
            // Gelmeden süreç kapanırsa kullanıcıya hata gösterilir.
            let mut got_result = false;
            let mut got_local = false;
            let mut totals = UsageTotals::default();
            let mut cost = 0.0f64;
            // Tur içinde asistan/araç çıktısı üretildiyse aynı mesajı yeniden
            // göndermek bağlamı çoğaltır; bu durumda yeniden denemeyiz.
            let mut had_output = false;
            let mut retry_deadline: Option<Instant> = None;
            let mut retry_attempt = 0u32;
            let mut unsent_error: Option<String> = None;

            for line in reader.lines().map_while(Result::ok) {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(mut value) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                let kind = value
                    .get("type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if kind == "assistant" {
                    had_output = true;
                }

                if kind == "result" {
                    let is_error = value
                        .get("is_error")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let text = value
                        .get("result")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if is_error && !had_output && retryable_model_error(&text) {
                        let deadline =
                            *retry_deadline.get_or_insert_with(|| Instant::now() + RETRY_WINDOW);
                        let now = Instant::now();
                        if now < deadline {
                            retry_attempt += 1;
                            let wait = RETRY_INTERVAL.min(deadline - now);
                            emit(
                                &app,
                                json!({
                                    "sessionId": sid,
                                    "kind": "retrying",
                                    "text": format!(
                                        "Model dolu; {}. deneme {} sn içinde yapılacak",
                                        retry_attempt,
                                        wait.as_secs().max(1)
                                    ),
                                }),
                            );
                            // Aynı mesajı yeniden gönder.
                            had_output = false;
                            thread::sleep(wait);
                            let payload = json!({
                                "type": "user",
                                "message": {
                                    "role": "user",
                                    "content": [{"type": "text", "text": retry_prompt.clone()}]
                                }
                            });
                            if write_stdin(&runner, &payload).is_err() {
                                unsent_error = Some(text.clone());
                                break;
                            }
                            continue;
                        }
                        // 30 saniyelik pencere doldu; hatayı kullanıcıya bildir.
                        if let Some(obj) = value.as_object_mut() {
                            obj.insert(
                                "result".to_string(),
                                json!(format!("{text} (30 sn boyunca yeniden denendi)")),
                            );
                        }
                    }
                }

                if kind == "system"
                    && value.get("subtype").and_then(|v| v.as_str()) == Some("local_command")
                {
                    got_local = true;
                }
                handle_stream_value(&app, &sid, &runner, &value, &mut totals, &mut cost);
                if kind == "result" {
                    got_result = true;
                    // Tur tamamlandı; stdin kapanınca CLI temiz biçimde çıkar.
                    close_stdin(&runner);
                }
            }

            // Hata zaten bildirilecekse sonuçsuz kapanış için ikinci hata yayınlanmaz.
            let handled = unsent_error.is_some();
            if let Some(text) = unsent_error {
                emit(
                    &app,
                    json!({
                        "sessionId": sid,
                        "kind": "error",
                        "text": format!("{text} (yeniden deneme gönderilemedi)"),
                    }),
                );
                if let Ok(mut guard) = runner.lock() {
                    guard.stdin.take();
                    let _ = guard.child.kill();
                }
            }

            let code = {
                let mut guard = runner.lock().unwrap();
                match guard.child.wait() {
                    Ok(status) => status.code().unwrap_or(-1),
                    Err(_) => -1,
                }
            };
            // `stop()` süreci kayıttan çıkarıp öldürür: kullanıcı durdurduysa
            // sonuçsuz kapanış hata sayılmaz.
            let stopped = app
                .try_state::<AppState>()
                .and_then(|state| {
                    state.runners.lock().ok().map(|map| {
                        !map.get(&sid)
                            .map(|current| Arc::ptr_eq(current, &runner))
                            .unwrap_or(false)
                    })
                })
                .unwrap_or(false);
            drop(runner);
            if exited_without_reply(got_result, got_local, stopped, handled) {
                // stderr okuyucusunun son satırları yazmasına kısa süre tanı.
                thread::sleep(Duration::from_millis(200));
                let tail = stderr_tail
                    .lock()
                    .map(|lines| lines.clone())
                    .unwrap_or_default();
                emit(
                    &app,
                    json!({
                        "sessionId": sid,
                        "kind": "error",
                        "text": silent_exit_message(code, &tail),
                    }),
                );
            }
            emit(
                &app,
                json!({"sessionId": sid, "kind": "exit", "code": code}),
            );
            if let Some(state) = app.try_state::<AppState>() {
                if let Ok(mut map) = state.runners.lock() {
                    map.remove(&sid);
                }
            }
        });
    }

    Ok(())
}

fn handle_stream_value(
    app: &AppHandle,
    sid: &str,
    runner: &Arc<Mutex<Runner>>,
    value: &Value,
    totals: &mut UsageTotals,
    cost: &mut f64,
) {
    let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "control_request" => handle_control_request(app, sid, runner, value),
        "system" => {
            // Eğik çizgi komutunun çıktısı (ör. `/model`) doğrudan gösterilir.
            if value.get("subtype").and_then(|v| v.as_str()) == Some("local_command") {
                let raw = value
                    .get("content")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let text = command_output(raw);
                if !text.is_empty() {
                    emit(
                        app,
                        json!({"sessionId": sid, "kind": "assistant", "text": text}),
                    );
                }
                return;
            }
            if value.get("subtype").and_then(|v| v.as_str()) == Some("init") {
                emit(
                    app,
                    json!({
                        "sessionId": sid,
                        "kind": "init",
                        "model": value.get("model").cloned().unwrap_or(Value::Null),
                        "permissionMode": value.get("permissionMode").cloned().unwrap_or(Value::Null),
                    }),
                );
            }
            // CLI bir aracı onaya hiç sormadan reddettiyse bunu görünür kıl.
            // Bu ölümcül bir hata değildir: Claude alternatif yollarla devam
            // edebilir. Oturumu "HATA" durumuna düşürmek, süreç çalışmaya
            // devam ederken arayüzün donmasına yol açıyordu.
            if value.get("subtype").and_then(|v| v.as_str()) == Some("permission_denied") {
                let tool = value
                    .get("tool_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("araç");
                let reason = value
                    .get("decision_reason")
                    .or_else(|| value.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("istek ekrana ulaşmadı");
                emit(
                    app,
                    json!({
                        "sessionId": sid,
                        "kind": "notice",
                        "text": format!("{tool} için izin isteği reddedildi: {reason}"),
                    }),
                );
            }
        }
        "assistant" => {
            // Tamamlanmış asistan metni gösterilir; ayrıca araç çağrıları
            // (terminal komutları dâhil) sohbet penceresinde komut satırı
            // olarak görünür — terminaldeki deneyimle aynı.
            let text = assistant_text(value);
            if !text.trim().is_empty() {
                emit(
                    app,
                    json!({
                        "sessionId": sid,
                        "kind": "assistant",
                        "text": text,
                        "model": value
                            .get("message")
                            .and_then(|m| m.get("model"))
                            .cloned()
                            .unwrap_or(Value::Null),
                    }),
                );
            }
            for (tool_use_id, name, detail) in assistant_tool_calls(value) {
                emit(
                    app,
                    json!({
                        "sessionId": sid,
                        "kind": "tool",
                        "toolUseId": tool_use_id,
                        "name": name,
                        "detail": detail,
                    }),
                );
            }
        }
        "user" => {
            // Araç sonuçları, komut satırının altında kısa çıktı olarak
            // gösterilir. Kullanıcının kendi mesajı gönderildiği anda zaten
            // ekrana yazılır; burada yalnızca tool_result blokları işlenir.
            for (tool_use_id, text) in tool_results(value) {
                if text.trim().is_empty() {
                    continue;
                }
                emit(
                    app,
                    json!({
                        "sessionId": sid,
                        "kind": "tool_result",
                        "toolUseId": tool_use_id,
                        "text": cap_chars(&text, 400),
                    }),
                );
            }
        }
        "result" => {
            if let Some(usage) = value.get("usage") {
                add_usage(totals, usage);
            }
            if let Some(c) = value.get("total_cost_usd").and_then(|v| v.as_f64()) {
                *cost += c;
            }
            let is_error = value
                .get("is_error")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let text = value.get("result").and_then(|v| v.as_str()).unwrap_or("");
            emit(
                app,
                json!({
                    "sessionId": sid,
                    "kind": "result",
                    "isError": is_error,
                    "text": text,
                    "usage": {
                        "input": totals.input,
                        "output": totals.output,
                        "cacheCreation": totals.cache_creation,
                        "cacheRead": totals.cache_read,
                    },
                    "cost": *cost,
                    "durationMs": value.get("duration_ms").cloned().unwrap_or(Value::Null),
                }),
            );
        }
        _ => {}
    }
}

/// CLI'nin gönderdiği kontrol isteklerini işler. Araç izni istendiğinde
/// arayüze `permission_request` olayı yayınlanır ve süreç yanıt bekler.
fn handle_control_request(app: &AppHandle, sid: &str, runner: &Arc<Mutex<Runner>>, value: &Value) {
    let request_id = value
        .get("request_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if request_id.is_empty() {
        return;
    }
    let request = value.get("request").cloned().unwrap_or(Value::Null);
    let subtype = request
        .get("subtype")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    if subtype == "can_use_tool" {
        let tool = request
            .get("tool_name")
            .and_then(|v| v.as_str())
            .unwrap_or("araç")
            .to_string();
        let input = request.get("input").cloned().unwrap_or(Value::Null);
        let detail = tool_detail(Some(&input));
        let suggestions = request
            .get("permission_suggestions")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        // AskUserQuestion: Claude'un seçenekli sorusu. Aynı izin kanalından
        // gelir; arayüz seçenekleri buton olarak gösterir ve seçim
        // `updatedInput.answers` ile terminalden seçilmiş gibi iletilir.
        let questions = if tool == "AskUserQuestion" {
            input.get("questions").cloned().unwrap_or(Value::Null)
        } else {
            Value::Null
        };

        if let Ok(mut guard) = runner.lock() {
            guard.pending.insert(
                request_id.clone(),
                PendingPermission {
                    input: input.clone(),
                    suggestions: suggestions.clone(),
                },
            );
        }

        emit(
            app,
            json!({
                "sessionId": sid,
                "kind": "permission_request",
                "requestId": request_id,
                "tool": tool,
                "detail": detail,
                "input": input,
                "suggestions": suggestions,
                "questions": questions,
                "blockedPath": request.get("blocked_path").cloned().unwrap_or(Value::Null),
            }),
        );
    } else {
        // Tanımadığımız isteklerde CLI'nin sonsuza kadar beklemesini engelle.
        let _ = write_stdin(
            runner,
            &json!({
                "type": "control_response",
                "response": {
                    "subtype": "error",
                    "request_id": request_id,
                    "error": format!("desteklenmeyen kontrol isteği: {subtype}")
                }
            }),
        );
    }
}

/// Onay ekranındaki kararı CLI'ye iletir.
/// `decision`: `allow` (bir kez), `always` (önerilen izinlerle birlikte),
/// `answer` (AskUserQuestion seçimi) veya `deny`.
pub fn respond_permission(
    runners: &Runners,
    session_id: &str,
    request_id: &str,
    decision: &str,
    message: Option<String>,
    answers: Option<Value>,
) -> Result<(), String> {
    let handle = runners
        .lock()
        .map_err(|_| "kilit hatası".to_string())?
        .get(session_id)
        .cloned()
        .ok_or_else(|| "Oturum çalışmıyor".to_string())?;

    let (input, suggestions) = {
        let mut guard = handle.lock().map_err(|_| "kilit hatası".to_string())?;
        guard
            .pending
            .remove(request_id)
            .map(|pending| (pending.input, pending.suggestions))
            .ok_or_else(|| "Onay isteği bulunamadı (süre dolmuş olabilir)".to_string())?
    };

    let response = match decision {
        // AskUserQuestion: seçilen seçenekler `updatedInput.answers` içinde
        // soru metnine eşlenerek iletilir; CLI bunu terminalden seçilmiş
        // gibi değerlendirir. `questions` olduğu gibi geri gönderilir.
        "answer" => json!({
            "behavior": "allow",
            "updatedInput": {
                "questions": input.get("questions").cloned().unwrap_or(Value::Null),
                "answers": answers.unwrap_or(Value::Null),
            }
        }),
        "allow" => json!({"behavior": "allow", "updatedInput": input}),
        "always" => json!({
            "behavior": "allow",
            "updatedInput": input,
            "updatedPermissions": suggestions,
        }),
        _ => json!({
            "behavior": "deny",
            "message": message.unwrap_or_else(|| "Kullanıcı izin vermedi".to_string()),
        }),
    };

    write_stdin(
        &handle,
        &json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": response,
            }
        }),
    )
}

fn write_stdin(runner: &Arc<Mutex<Runner>>, value: &Value) -> Result<(), String> {
    let mut guard = runner.lock().map_err(|_| "kilit hatası".to_string())?;
    let stdin = guard
        .stdin
        .as_mut()
        .ok_or_else(|| "Oturum girdisi kapalı".to_string())?;
    writeln!(stdin, "{value}")
        .and_then(|_| stdin.flush())
        .map_err(|err| format!("Yanıt Claude'a iletilemedi: {err}"))
}

fn close_stdin(runner: &Arc<Mutex<Runner>>) {
    if let Ok(mut guard) = runner.lock() {
        guard.stdin.take();
    }
}

// ---------------------------------------------------------------------------
//  Yardımcı komutlar
// ---------------------------------------------------------------------------
pub fn version(bin: &str) -> String {
    let mut cmd = platform::command_for(bin, &["--version".to_string()]);
    platform::hide_console(&mut cmd);
    cmd.stdin(Stdio::null());
    match cmd.output() {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if text.is_empty() {
                String::from_utf8_lossy(&out.stderr).trim().to_string()
            } else {
                text
            }
        }
        Err(err) => format!("çalıştırılamadı: {err}"),
    }
}

pub fn open_terminal(
    cwd: &str,
    session_id: &str,
    bin: &str,
    env_extra: &BTreeMap<String, String>,
) -> Result<(), String> {
    let dir = if store::is_dir(cwd) {
        cwd.to_string()
    } else {
        store::home().to_string_lossy().to_string()
    };

    #[cfg(windows)]
    {
        // Yeni bir konsol penceresinde `cmd /K` açıp oturumu sürdür.
        let mut cmd = Command::new("cmd");
        cmd.current_dir(&dir)
            .arg("/C")
            .arg("start")
            .arg("")
            .arg("cmd")
            .arg("/K")
            .arg(bin)
            .arg("--resume")
            .arg(session_id);
        // Sağlayıcı değişkenleri terminaldeki Claude Code oturumuna da geçsin.
        apply_env(&mut cmd, env_extra);
        cmd.spawn()
            .map(|_| ())
            .map_err(|err| format!("Terminal açılamadı: {err}"))
    }

    #[cfg(not(windows))]
    {
        let script = format!(
            "cd {} && {} --resume {}",
            shell_quote(&dir),
            shell_quote(bin),
            shell_quote(session_id)
        );

        let terminals: [(&str, Vec<&str>); 7] = [
            ("x-terminal-emulator", vec!["-e"]),
            ("gnome-terminal", vec!["--"]),
            ("konsole", vec!["-e"]),
            ("xfce4-terminal", vec!["-x"]),
            ("kitty", vec![]),
            ("alacritty", vec!["-e"]),
            ("xterm", vec!["-e"]),
        ];

        for (term, prefix) in terminals {
            if platform::which(term).is_none() {
                continue;
            }
            let mut cmd = Command::new(term);
            cmd.args(&prefix).arg("sh").arg("-lc").arg(&script);
            // Sağlayıcı değişkenleri terminaldeki Claude Code oturumuna da geçsin.
            apply_env(&mut cmd, env_extra);
            if cmd.spawn().is_ok() {
                return Ok(());
            }
        }
        Err("Uygun bir terminal bulunamadı".into())
    }
}

/// Terminal kartından gelen tek seferlik komutu çalıştırır.
/// Gerçek bir PTY değildir; çıktıyı yakalar ve kartta gösterir.
pub fn run_terminal(
    terminals: &TerminalRuns,
    session_id: &str,
    cwd: &str,
    command: &str,
    env_extra: &BTreeMap<String, String>,
) -> TerminalResult {
    let dir = if store::is_dir(cwd) {
        cwd.to_string()
    } else {
        store::home().to_string_lossy().to_string()
    };
    if command.trim().is_empty() {
        return TerminalResult {
            output: String::new(),
            code: 0,
        };
    }

    #[cfg(windows)]
    {
        // cmd.exe'nin çıktısı varsayılan olarak sistem kod sayfasındadır;
        // Türkçe karakterler bozulmasın diye UTF-8'e geçilir.
        let mut cmd = Command::new("cmd");
        cmd.arg("/C")
            .arg(format!("chcp 65001>nul & {command}"))
            .current_dir(&dir)
            .stdin(Stdio::null())
            // Çıktı yakalanacak; aksi hâlde `wait_with_output` boş döner.
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        platform::hide_console(&mut cmd);
        apply_env(&mut cmd, env_extra);
        finish_terminal(terminals, session_id, cmd)
    }

    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("timeout");
        cmd.arg("120")
            .arg("bash")
            .arg("-lc")
            .arg(command)
            .current_dir(&dir)
            // Çıktı yakalanacak; aksi hâlde `wait_with_output` boş döner.
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        apply_env(&mut cmd, env_extra);
        // Kendi süreç grubunda çalışsın; kart silinince grubun tamamı öldürülür.
        cmd.process_group(0);

        let child = match cmd.spawn() {
            Ok(child) => child,
            Err(_) => {
                // `timeout` yoksa doğrudan bash ile dene.
                let mut fallback = Command::new("bash");
                fallback
                    .arg("-lc")
                    .arg(command)
                    .current_dir(&dir)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());
                apply_env(&mut fallback, env_extra);
                fallback.process_group(0);
                match fallback.spawn() {
                    Ok(child) => child,
                    Err(err) => {
                        return TerminalResult {
                            output: format!("Komut çalıştırılamadı: {err}"),
                            code: -1,
                        }
                    }
                }
            }
        };

        finish_terminal_child(terminals, session_id, child)
    }
}

/// Süreci başlatır, kimliğini kaydeder ve çıktısını bekler.
///
/// Yalnızca Windows dalında kullanılır; Linux'ta `run_terminal` süreç grubu
/// kurulumu için çocuk süreci kendisi başlatır.
#[cfg(windows)]
fn finish_terminal(terminals: &TerminalRuns, session_id: &str, mut cmd: Command) -> TerminalResult {
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            return TerminalResult {
                output: format!("Komut çalıştırılamadı: {err}"),
                code: -1,
            }
        }
    };
    finish_terminal_child(terminals, session_id, child)
}

fn finish_terminal_child(
    terminals: &TerminalRuns,
    session_id: &str,
    child: std::process::Child,
) -> TerminalResult {
    let pid = child.id();
    if let Ok(mut map) = terminals.lock() {
        map.insert(session_id.to_string(), pid);
    }

    // Windows'ta `timeout` komutu bu biçimde kullanılamaz; süre sınırını
    // bekçi iş parçacığı uygular.
    #[cfg(windows)]
    start_timeout_watchdog(terminals, session_id, pid, 120);

    let output = match child.wait_with_output() {
        Ok(out) => out,
        Err(err) => {
            unregister_terminal(terminals, session_id, pid);
            return TerminalResult {
                output: format!("Komut tamamlanamadı: {err}"),
                code: -1,
            };
        }
    };
    unregister_terminal(terminals, session_id, pid);

    let mut text = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&stderr);
    }

    let count = text.chars().count();
    if count > 120_000 {
        let skipped: String = text.chars().skip(count - 120_000).collect();
        text = format!("… (çıktının başı kısaltıldı)\n{skipped}");
    }

    TerminalResult {
        output: text,
        code: output.status.code().unwrap_or(-1),
    }
}

#[cfg(windows)]
fn start_timeout_watchdog(terminals: &TerminalRuns, session_id: &str, pid: u32, secs: u64) {
    let terminals = terminals.clone();
    let session_id = session_id.to_string();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(secs));
        let still_running = terminals
            .lock()
            .map(|map| map.get(&session_id) == Some(&pid))
            .unwrap_or(false);
        if still_running {
            signal_process_tree(pid, true);
        }
    });
}

#[cfg(not(windows))]
fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// Terminal komutu bitince kaydı temizler (kart silinip yeniden çalıştırılmış
/// olabileceği için yalnızca aynı süreç kimliğini kaldırır).
fn unregister_terminal(terminals: &TerminalRuns, session_id: &str, pid: u32) {
    if let Ok(mut map) = terminals.lock() {
        if map.get(session_id) == Some(&pid) {
            map.remove(session_id);
        }
    }
}

/// Bir terminal kartında çalışan komutu (alt süreçleriyle birlikte) öldürür.
/// Kart panodan kaldırıldığında çağrılır. Komut çalışmıyorsa `false` döner.
pub fn kill_terminal(terminals: &TerminalRuns, session_id: &str) -> bool {
    let pid = terminals
        .lock()
        .ok()
        .and_then(|mut map| map.remove(session_id));
    let Some(pid) = pid else {
        return false;
    };
    #[cfg(windows)]
    {
        signal_process_tree(pid, true);
    }
    #[cfg(not(windows))]
    {
        // Süreç grubuna önce nazikçe, kısa bir beklemeden sonra zorla sinyal ver.
        signal_group(pid, "-TERM");
        thread::sleep(Duration::from_millis(150));
        signal_group(pid, "-KILL");
    }
    true
}

#[cfg(windows)]
fn signal_process_tree(pid: u32, force: bool) {
    let mut cmd = Command::new("taskkill");
    cmd.arg("/PID").arg(pid.to_string()).arg("/T");
    if force {
        cmd.arg("/F");
    }
    platform::hide_console(&mut cmd);
    let _ = cmd.status();
}

#[cfg(not(windows))]
fn signal_group(pid: u32, signal: &str) {
    // Negatif pid, `process_group(0)` ile oluşturulan grubun tamamını hedefler.
    let _ = Command::new("kill")
        .arg(signal)
        .arg("--")
        .arg(format!("-{pid}"))
        .status();
}

/// Oturumun transkript dosyasını (geçmişini) diskten siler.
/// Dosya yoksa `false` döner.
pub fn delete_transcript(session_id: &str, cwd: &str, settings: &Settings) -> Result<bool, String> {
    let Some(path) = transcript_for(session_id, cwd, settings) else {
        return Ok(false);
    };
    match fs::remove_file(&path) {
        Ok(()) => {
            // Klasör tamamen boş kaldıysa temizle (yalnızca boşsa).
            if let Some(parent) = path.parent() {
                let _ = fs::remove_dir(parent);
            }
            Ok(true)
        }
        Err(err) => Err(format!("{} silinemedi: {err}", path.display())),
    }
}

/// Sağlayıcı/ek ortam değişkenlerini alt sürece aktarır.
fn apply_env(cmd: &mut Command, env_extra: &BTreeMap<String, String>) {
    for (key, value) in env_extra {
        cmd.env(key, value);
    }
}

pub fn running_ids(runners: &Runners) -> Vec<String> {
    runners
        .lock()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default()
}

/// Süreç tur sonucu üretmeden kapandı mı? Kullanıcı durdurduysa veya hata
/// zaten bildirildiyse hayır.
fn exited_without_reply(got_result: bool, got_local: bool, stopped: bool, handled: bool) -> bool {
    !got_result && !got_local && !stopped && !handled
}

/// Sonuçsuz kapanışta gösterilecek mesaj; varsa stderr'in son satırları eklenir.
fn silent_exit_message(code: i32, stderr_tail: &[String]) -> String {
    let lines: Vec<&str> = stderr_tail
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(2);
    let detail = lines[start..].join(" · ");
    let base = format!("Claude yanıt vermeden kapandı (kod {code})");
    if detail.is_empty() {
        base
    } else {
        let short: String = detail.chars().take(300).collect();
        format!("{base}: {short}")
    }
}

#[cfg(test)]
mod sessiz_kapanis_testleri {
    use super::*;

    #[test]
    fn sonucsuz_kapanis_hata_sayilir() {
        assert!(exited_without_reply(false, false, false, false));
    }

    #[test]
    fn sonuc_durdurma_yerel_komut_veya_bildirilmis_hata_sayilmaz() {
        assert!(!exited_without_reply(true, false, false, false));
        assert!(!exited_without_reply(false, true, false, false));
        assert!(!exited_without_reply(false, false, true, false));
        assert!(!exited_without_reply(false, false, false, true));
    }

    #[test]
    fn mesaj_stderr_ozetini_ekler() {
        assert_eq!(
            silent_exit_message(1, &[]),
            "Claude yanıt vermeden kapandı (kod 1)"
        );
        let tail = vec![
            "a".to_string(),
            "  ".to_string(),
            "b".to_string(),
            "c".to_string(),
        ];
        assert_eq!(
            silent_exit_message(0, &tail),
            "Claude yanıt vermeden kapandı (kod 0): b · c"
        );
    }
}

pub fn stop(runners: &Runners, session_id: &str) -> bool {
    let handle = {
        let mut map = match runners.lock() {
            Ok(map) => map,
            Err(_) => return false,
        };
        map.remove(session_id)
    };
    if let Some(runner) = handle {
        if let Ok(mut guard) = runner.lock() {
            guard.stdin.take();
            let _ = guard.child.kill();
        }
        true
    } else {
        false
    }
}

pub fn cleanup_stale(runners: &Runners) {
    if let Ok(mut map) = runners.lock() {
        map.retain(|_, runner| match runner.lock() {
            Ok(mut guard) => matches!(guard.child.try_wait(), Ok(None)),
            Err(_) => false,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| arg.to_string()).collect()
    }

    #[test]
    fn classify_process_detects_headless_and_interactive() {
        let ids: HashSet<String> = ["oturum-a", "oturum-b"]
            .iter()
            .map(|id| id.to_string())
            .collect();
        let mut found = HashMap::new();

        classify_process(
            &mut found,
            &ids,
            &args(&["claude", "-p", "--resume", "oturum-a"]),
        );
        classify_process(&mut found, &ids, &args(&["claude", "--resume", "oturum-b"]));
        classify_process(
            &mut found,
            &ids,
            &args(&["claude", "--resume", "baska-oturum"]),
        );

        assert!(found["oturum-a"].headless && !found["oturum-a"].interactive);
        assert!(found["oturum-b"].interactive && !found["oturum-b"].headless);
        assert_eq!(found.len(), 2, "izlenmeyen oturum eklenmemeli");
    }

    /// Gerçek süreç taraması; süreyi ve bulunan `claude` süreçlerini yazar.
    /// `cargo test -- --ignored external_process_scan --nocapture`
    #[test]
    #[ignore]
    fn external_process_scan_timing() {
        let ids: HashSet<String> = ["olmayan-oturum".to_string()].into_iter().collect();
        let start = std::time::Instant::now();
        for _ in 0..10 {
            external_processes(&ids);
        }
        println!("ortalama tarama: {:?}", start.elapsed() / 10);
    }

    #[test]
    fn assistant_tool_calls_extract_name_and_detail() {
        let value = serde_json::json!({
            "type": "assistant",
            "message": { "content": [
                { "type": "text", "text": "Testleri çalıştırıyorum" },
                { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "npm test" } }
            ]}
        });
        let calls = assistant_tool_calls(&value);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "t1");
        assert_eq!(calls[0].1, "Bash");
        assert_eq!(calls[0].2, "npm test");
    }

    #[test]
    fn tool_results_read_block_and_plain_content() {
        let blocks = serde_json::json!({
            "type": "user",
            "message": { "content": [
                { "type": "tool_result", "tool_use_id": "t1", "content": [
                    { "type": "text", "text": "9 passed" }
                ]},
                { "type": "tool_result", "tool_use_id": "t2", "content": "0 failed" }
            ]}
        });
        let results = tool_results(&blocks);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].0, "t1");
        assert_eq!(results[0].1, "9 passed");
        assert_eq!(results[1].0, "t2");
        assert_eq!(results[1].1, "0 failed");
    }

    #[test]
    fn cap_chars_truncates_long_text() {
        assert_eq!(cap_chars("abc", 5), "abc");
        assert_eq!(cap_chars("abcdef", 5), "abcde…");
    }

    #[test]
    fn onboarding_writes_completion_and_trust() {
        let mut root = serde_json::json!({ "numStartups": 1 });
        let cwd = if cfg!(windows) {
            r"C:\Users\ada\proje"
        } else {
            "/home/ada/proje"
        };
        assert!(apply_onboarding(&mut root, cwd));
        assert_eq!(root["hasCompletedOnboarding"], serde_json::json!(true));

        let expected_key = if cfg!(windows) {
            "C:/Users/ada/proje"
        } else {
            "/home/ada/proje"
        };
        assert_eq!(
            root["projects"][expected_key]["hasTrustDialogAccepted"],
            serde_json::json!(true)
        );

        // İkinci çağrı değişiklik yapmamalı (idempotent).
        assert!(!apply_onboarding(&mut root, cwd));
    }

    #[test]
    fn onboarding_keeps_existing_projects() {
        let mut root = serde_json::json!({
            "hasCompletedOnboarding": true,
            "projects": { "C:/baska": { "allowedTools": ["Bash"] } }
        });
        let before = root["projects"]["C:/baska"].clone();
        apply_onboarding(&mut root, if cfg!(windows) { r"C:\yeni" } else { "/yeni" });
        assert_eq!(root["projects"]["C:/baska"], before);
    }

    #[test]
    fn onboarding_rejects_non_object_root() {
        let mut root = serde_json::json!([1, 2, 3]);
        assert!(!apply_onboarding(&mut root, "/tmp/x"));
    }

    #[test]
    fn trust_roundtrip_is_idempotent() {
        let mut root = serde_json::json!({});
        let cwd = if cfg!(windows) {
            r"C:\Users\ada\proje"
        } else {
            "/home/ada/proje"
        };
        assert!(!is_trusted_value(&root, cwd));
        assert!(apply_trust(&mut root, cwd));
        assert!(is_trusted_value(&root, cwd));
        // İkinci çağrı değişiklik yapmamalı (idempotent).
        assert!(!apply_trust(&mut root, cwd));
    }

    #[test]
    fn trust_matches_normalized_key() {
        if !cfg!(windows) {
            return;
        }
        // Arayüz ileri eğik çizgiyle sorduğunda da ham biçimle yazıldığında da
        // güvenilir görünmeli.
        let mut root = serde_json::json!({});
        assert!(apply_trust(&mut root, r"C:\Users\ada\proje"));
        assert!(is_trusted_value(&root, "C:/Users/ada/proje"));
    }

    #[test]
    fn trust_keeps_existing_projects() {
        let mut root = serde_json::json!({
            "projects": { "C:/baska": { "allowedTools": ["Bash"] } }
        });
        let before = root["projects"]["C:/baska"].clone();
        let yeni = if cfg!(windows) { r"C:\yeni" } else { "/yeni" };
        assert!(apply_trust(&mut root, yeni));
        assert_eq!(root["projects"]["C:/baska"], before);
        assert!(is_trusted_value(&root, yeni));
    }

    #[test]
    fn trust_rejects_empty_and_non_object_root() {
        let mut root = serde_json::json!([1]);
        assert!(!apply_trust(&mut root, "/tmp/x"));
        assert!(!is_trusted_value(&root, "/tmp/x"));
        assert!(!apply_trust(&mut root, "   "));
    }

    #[test]
    fn trust_false_without_projects_map() {
        let root = serde_json::json!({ "hasCompletedOnboarding": true });
        assert!(!is_trusted_value(&root, "/home/ada/proje"));
    }

    #[test]
    fn transient_model_errors_are_retryable() {
        assert!(retryable_model_error(
            "API Error: 529 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\"}}"
        ));
        assert!(retryable_model_error("429 Too Many Requests"));
        assert!(retryable_model_error(
            "Model dolu, lütfen sonra tekrar deneyin"
        ));
        assert!(retryable_model_error("The model is currently at capacity"));

        // Kalıcı hatalar yeniden denenmemeli.
        assert!(!retryable_model_error("Prompt is too long"));
        assert!(!retryable_model_error("context_length_exceeded"));
        assert!(!retryable_model_error("insufficient_quota"));
        assert!(!retryable_model_error("Invalid API key"));
        assert!(!retryable_model_error("normal bir yanıt"));
    }

    #[test]
    #[cfg(unix)]
    fn terminal_run_captures_output_and_code() {
        let env = BTreeMap::new();
        let terminals = empty_terminals();
        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let ok = run_terminal(&terminals, "kart", &dir, "printf 'merhaba'", &env);
        assert_eq!(ok.output, "merhaba");
        assert_eq!(ok.code, 0);

        let fail = run_terminal(&terminals, "kart", &dir, "exit 7", &env);
        assert_eq!(fail.code, 7);

        let empty = run_terminal(&terminals, "kart", &dir, "   ", &env);
        assert!(empty.output.is_empty());
        assert_eq!(empty.code, 0);
        assert!(terminals.lock().unwrap().is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn kill_terminal_stops_running_command() {
        let env = BTreeMap::new();
        let terminals = empty_terminals();
        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let runs = terminals.clone();
        let started = Instant::now();
        let handle = thread::spawn(move || run_terminal(&runs, "kart", &dir, "sleep 30", &env));

        // Süreç kaydolana kadar kısa bir süre bekle.
        while terminals.lock().unwrap().is_empty() && started.elapsed() < Duration::from_secs(5) {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(kill_terminal(&terminals, "kart"));
        let result = handle.join().unwrap();
        assert_ne!(result.code, 0);
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(terminals.lock().unwrap().is_empty());
    }

    #[test]
    fn slash_command_text_is_unwrapped() {
        let raw = "<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>";
        assert_eq!(command_text(raw).as_deref(), Some("/model"));

        let with_args = "<command-name>/model</command-name><command-args>glm-5.3</command-args>";
        assert_eq!(command_text(with_args).as_deref(), Some("/model glm-5.3"));

        assert_eq!(command_text("normal mesaj"), None);
    }

    #[test]
    fn local_command_output_is_unwrapped() {
        let raw = "<local-command-stdout>Current model: `glm-5.3`\nUsage: /model <name>.</local-command-stdout>";
        assert_eq!(
            command_output(raw),
            "Current model: `glm-5.3`\nUsage: /model <name>."
        );
        assert_eq!(command_output("  düz metin  "), "düz metin");
    }

    #[test]
    fn assistant_text_reads_local_command_output() {
        // Gerçek `/model` çıktısından alınmış örnek.
        let value: Value = serde_json::from_str(
            r#"{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":""}]},"local_command_source":"<local-command-stdout>Current model: `glm-5.3`\nUsage: /model <name>.</local-command-stdout>"}"#,
        )
        .unwrap();
        assert_eq!(
            assistant_text(&value),
            "Current model: `glm-5.3`\nUsage: /model <name>."
        );

        let normal: Value = serde_json::from_str(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Merhaba dünya"}]}}"#,
        )
        .unwrap();
        assert_eq!(assistant_text(&normal), "Merhaba dünya");

        let empty: Value =
            serde_json::from_str(r#"{"type":"assistant","message":{"content":[]}}"#).unwrap();
        assert_eq!(assistant_text(&empty), "");
    }

    #[test]
    fn history_parses_slash_commands() {
        let dir = std::env::temp_dir().join(format!("dor-cmd-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        let lines = [
            r#"{"type":"user","timestamp":"2026-10-31T10:32:02.269Z","message":{"role":"user","content":"<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>"}}"#,
            r#"{"type":"system","subtype":"local_command","timestamp":"2026-10-31T10:32:02.270Z","content":"<local-command-stdout>Current model: `glm-5.3`</local-command-stdout>"}"#,
        ];
        fs::write(&path, lines.join("\n")).unwrap();

        let messages = parse_transcript(&path, None);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "/model");
        assert_eq!(messages[1].role, "assistant");
        assert_eq!(messages[1].text, "Current model: `glm-5.3`");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transcript_last_kind_ignores_metadata_lines() {
        let dir = std::env::temp_dir().join(format!("dor-kind-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        let base = [
            r#"{"type":"user","message":{"role":"user","content":"merhaba"}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[]}}"#,
            r#"{"type":"api-request","timestamp":"2026-11-14T16:00:00.000Z"}"#,
            r#"{"type":"api-request-blob"}"#,
        ];
        fs::write(&path, base.join("\n")).unwrap();
        assert_eq!(last_transcript_kind(&path), "assistant");

        let with_user = format!(
            "{}\n{}",
            base.join("\n"),
            r#"{"type":"user","message":{"role":"user","content":"devam"}}"#
        );
        fs::write(&path, with_user).unwrap();
        assert_eq!(last_transcript_kind(&path), "user");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn history_ignores_task_notifications() {
        let dir = std::env::temp_dir().join(format!("dor-note-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        let lines = [
            // Ayrı yazılmış görev bildirimi: kullanıcı mesajı sayılmamalı.
            r#"{"type":"user","promptSource":"system","origin":{"kind":"task-notification"},"timestamp":"2026-11-08T22:48:47.408Z","message":{"role":"user","content":"<task-notification>görev bitti</task-notification>"}}"#,
            // Kullanıcının promptuna gömülmüş bildirim: metinden temizlenmeli.
            r#"{"type":"user","promptSource":"sdk","timestamp":"2026-11-08T22:55:25.124Z","message":{"role":"user","content":[{"type":"text","text":"bir sorun var\n\n<task-notification>\n<task-id>abc</task-id>\n</task-notification>"}]}}"#,
            r#"{"type":"user","promptSource":"sdk","timestamp":"2026-11-08T22:56:00.000Z","message":{"role":"user","content":"normal mesaj"}}"#,
        ];
        fs::write(&path, lines.join("\n")).unwrap();

        let messages = parse_transcript(&path, None);
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].role, "user");
        assert_eq!(messages[0].text, "bir sorun var");
        assert_eq!(messages[1].text, "normal mesaj");

        let _ = fs::remove_dir_all(&dir);
    }

    /// Gerçek bir transkript dosyasını çözümler (elle doğrulama için):
    /// `DOT_DOR_TRANSCRIPT=/yol/dosya.jsonl cargo test -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn parse_real_transcript_when_asked() {
        let Ok(path) = std::env::var("DOT_DOR_TRANSCRIPT") else {
            return;
        };
        let messages = parse_transcript(Path::new(&path), None);
        for message in &messages {
            println!("[{}] {}", message.role, message.text.replace('\n', " ⏎ "));
        }
        assert!(!messages.is_empty());
    }

    #[test]
    fn delete_transcript_removes_file_and_keeps_others() {
        let root = std::env::temp_dir().join(format!("dor-del-{}", std::process::id()));
        let folder = root.join("-tmp-demo");
        fs::create_dir_all(&folder).unwrap();
        let target = folder.join("abc-123.jsonl");
        let keep = folder.join("other-456.jsonl");
        fs::write(&target, "{}").unwrap();
        fs::write(&keep, "{}").unwrap();

        let settings = Settings {
            projects_dir: root.to_string_lossy().to_string(),
            ..Settings::default()
        };

        let removed = delete_transcript("abc-123", "/tmp/demo", &settings).unwrap();
        assert!(removed, "transkript silinmeliydi");
        assert!(!target.exists(), "hedef dosya hâlâ var");
        assert!(keep.exists(), "diğer transkript silinmemeli");

        // İkinci çağrı dosya yok → false
        assert!(!delete_transcript("abc-123", "/tmp/demo", &settings).unwrap());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    #[cfg(unix)]
    fn env_extra_provider_variables_are_forwarded() {
        let mut cmd = Command::new("true");
        let mut env = BTreeMap::new();
        env.insert(
            "ANTHROPIC_BASE_URL".to_string(),
            "https://evren-llmapi.ssyz.org.tr".to_string(),
        );
        env.insert(
            "ANTHROPIC_AUTH_TOKEN".to_string(),
            "evren_llm_test".to_string(),
        );
        env.insert("ANTHROPIC_MODEL".to_string(), "glm-5.3".to_string());
        env.insert(
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".to_string(),
            "1".to_string(),
        );

        apply_env(&mut cmd, &env);

        let pairs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(key, value)| {
                (
                    key.to_string_lossy().to_string(),
                    value.map(|v| v.to_string_lossy().to_string()),
                )
            })
            .collect();

        for (key, value) in &env {
            assert!(
                pairs.contains(&(key.clone(), Some(value.clone()))),
                "{key} aktarılmadı"
            );
        }
    }
}

pub fn history(session_id: &str, cwd: &str, settings: &Settings) -> Vec<Message> {
    match transcript_for(session_id, cwd, settings) {
        Some(path) => parse_transcript(&path, Some(400)),
        None => Vec::new(),
    }
}

/// Transkriptin son anlamlı kaydını (`user` / `assistant`) döndürür.
/// Dosyanın yalnızca son parçası okunur; büyük transkriptler baştan taranmaz.
fn last_transcript_kind(path: &Path) -> String {
    const TAIL_BYTES: u64 = 256 * 1024;
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let len = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    if len == 0 {
        return String::new();
    }
    let start = len.saturating_sub(TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut bytes = Vec::new();
    if file.read_to_end(&mut bytes).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text.lines().collect();
    // Dosyanın ortasından başladıysak ilk satır yarım kalmış olabilir.
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    for line in lines.iter().rev() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match value.get("type").and_then(|v| v.as_str()) {
            Some("assistant") => return "assistant".to_string(),
            Some("user") => return "user".to_string(),
            _ => {}
        }
    }
    String::new()
}

#[derive(Default)]
struct ExternalProcess {
    headless: bool,
    interactive: bool,
}

/// `/proc` üzerinden verilen oturum kimlikleriyle ilişkili `claude`
/// süreçlerini bulur. Terminalde sürdürülen oturumlar dor'un kendi süreç
/// kaydında olmadığı için ayrıca taranır.
#[cfg(not(windows))]
fn external_processes(ids: &HashSet<String>) -> HashMap<String, ExternalProcess> {
    let mut found: HashMap<String, ExternalProcess> = HashMap::new();
    if ids.is_empty() {
        return found;
    }
    let Ok(entries) = fs::read_dir("/proc") else {
        return found;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let Ok(raw) = fs::read(entry.path().join("cmdline")) else {
            continue;
        };
        if raw.is_empty() {
            continue;
        }
        let args: Vec<String> = raw
            .split(|byte| *byte == 0)
            .filter(|arg| !arg.is_empty())
            .map(|arg| String::from_utf8_lossy(arg).to_string())
            .collect();
        classify_process(&mut found, ids, &args);
    }
    found
}

/// Windows'ta süreç komut satırları Win32 API'leriyle okunur (bkz. `winproc`).
#[cfg(windows)]
fn external_processes(ids: &HashSet<String>) -> HashMap<String, ExternalProcess> {
    let mut found: HashMap<String, ExternalProcess> = HashMap::new();
    if ids.is_empty() {
        return found;
    }
    // Dor'un kendisi ve başlattığı süreçler zaten uygulama içi kayıtta; kendi
    // komut satırımız oturum kimliği taşımadığı için ayrıca elemeye gerek yok.
    for line in crate::winproc::command_lines() {
        // Hızlı ön eleme: kimliklerden birini içermeyen satırı bölmeye gerek yok.
        if !ids.iter().any(|id| line.contains(id.as_str())) {
            continue;
        }
        classify_process(&mut found, ids, &crate::winproc::split_args(&line));
    }
    found
}

/// Bir sürecin argümanlarında izlenen oturum kimliklerinden biri varsa
/// süreci headless (`-p`) veya etkileşimli olarak kaydeder.
fn classify_process(
    found: &mut HashMap<String, ExternalProcess>,
    ids: &HashSet<String>,
    args: &[String],
) {
    let Some(id) = args.iter().find(|arg| ids.contains(arg.as_str())) else {
        return;
    };
    // Headless (`-p`) süreç tur bitince çıkar; etkileşimli oturum ise
    // kullanıcı kapatana kadar açık kalır.
    let headless = args.iter().any(|arg| arg == "-p" || arg == "--print");
    let state = found.entry(id.clone()).or_default();
    if headless {
        state.headless = true;
    } else {
        state.interactive = true;
    }
}

/// Her oturum için transkript ve dış süreç özetini toplar. Arayüz bunu
/// kullanarak bayat kalan kart durumlarını gerçek duruma getirir.
pub fn session_activity(sessions: &[Session], settings: &Settings) -> Vec<SessionActivity> {
    let ids: HashSet<String> = sessions.iter().map(|session| session.id.clone()).collect();
    let processes = external_processes(&ids);
    sessions
        .iter()
        .map(|session| {
            let path = transcript_for(&session.id, &session.cwd, settings);
            let modified_ms = path
                .as_ref()
                .and_then(|path| fs::metadata(path).ok())
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            let last_kind = path
                .as_deref()
                .map(last_transcript_kind)
                .unwrap_or_default();
            let process = processes.get(&session.id);
            SessionActivity {
                id: session.id.clone(),
                modified_ms,
                last_kind,
                external_headless: process.map(|state| state.headless).unwrap_or(false),
                external_interactive: process.map(|state| state.interactive).unwrap_or(false),
            }
        })
        .collect()
}

pub fn empty_runners() -> Runners {
    Arc::new(Mutex::new(HashMap::new()))
}

pub fn empty_terminals() -> TerminalRuns {
    Arc::new(Mutex::new(HashMap::new()))
}
