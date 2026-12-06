use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use chrono::Datelike;
use serde_json::Value;

use crate::claude;
use crate::model::{Settings, UsageSnapshot};

/// Evren LLM'in belgelenmiş günlük kota üst sınırı. API sınırı ayrıca
/// döndürmezse yüzde hesabında bu değer kullanılır.
const EVREN_DAILY_LIMIT: u64 = 15_000_000;

#[derive(Clone)]
struct CacheEntry {
    mtime: u64,
    size: u64,
    day: String,
    input: u64,
    output: u64,
    count: u64,
    total: u64,
}

#[derive(Debug, Clone, Default)]
struct Quota {
    remaining: Option<u64>,
    limit: Option<u64>,
    reset_at: String,
    error: String,
}

#[derive(Default)]
pub struct UsageState {
    files: HashMap<String, CacheEntry>,
    last_cmd: f64,
    cmd_text: String,
    quota: Option<Quota>,
    quota_at: f64,
    /// Önbelleğin hangi sağlayıcı/belirteç için olduğu.
    quota_key: String,
}

pub type UsageCache = Arc<Mutex<UsageState>>;

pub fn new_cache() -> UsageCache {
    Arc::new(Mutex::new(UsageState::default()))
}

fn mtime_secs(path: &std::path::Path) -> (u64, u64) {
    match fs::metadata(path) {
        Ok(meta) => {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (mtime, meta.len())
        }
        Err(_) => (0, 0),
    }
}

fn scan_file(path: &std::path::Path, today: &str) -> (u64, u64, u64, u64) {
    let mut input = 0u64;
    let mut output = 0u64;
    let mut count = 0u64;
    let mut total = 0u64;

    let Ok(file) = fs::File::open(path) else {
        return (0, 0, 0, 0);
    };

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("assistant") {
            continue;
        }
        total += 1;

        let is_today = value
            .get("timestamp")
            .and_then(|v| v.as_str())
            .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
            .map(|dt| {
                let local = dt.with_timezone(&chrono::Local);
                format!(
                    "{:04}-{:02}-{:02}",
                    local.year(),
                    local.month(),
                    local.day()
                ) == today
            })
            .unwrap_or(false);
        if !is_today {
            continue;
        }
        count += 1;

        if let Some(usage) = value.get("message").and_then(|m| m.get("usage")) {
            let get = |key: &str| usage.get(key).and_then(|v| v.as_u64()).unwrap_or(0);
            input += get("input_tokens")
                + get("cache_creation_input_tokens")
                + get("cache_read_input_tokens");
            output += get("output_tokens");
        }
    }

    (input, output, count, total)
}

pub fn snapshot(cache: &UsageCache, settings: &Settings) -> UsageSnapshot {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut snap = UsageSnapshot {
        budget: settings.daily_budget_tokens,
        updated_at: chrono::Utc::now().timestamp_millis() as f64 / 1000.0,
        is_evren: is_evren_provider(settings),
        ..Default::default()
    };

    let root = claude::projects_dir(settings);
    let mut seen: Vec<String> = Vec::new();

    if let Ok(projects) = fs::read_dir(&root) {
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
                let key = path.to_string_lossy().to_string();
                seen.push(key.clone());
                let (mtime, size) = mtime_secs(&path);

                let cached = cache.lock().ok().and_then(|guard| {
                    guard
                        .files
                        .get(&key)
                        .filter(|entry| {
                            entry.mtime == mtime && entry.size == size && entry.day == today
                        })
                        .cloned()
                });

                let entry = if let Some(entry) = cached {
                    entry
                } else {
                    let (input, output, count, total) = scan_file(&path, &today);
                    let entry = CacheEntry {
                        mtime,
                        size,
                        day: today.clone(),
                        input,
                        output,
                        count,
                        total,
                    };
                    if let Ok(mut guard) = cache.lock() {
                        guard.files.insert(key.clone(), entry.clone());
                    }
                    entry
                };

                snap.today_input += entry.input;
                snap.today_output += entry.output;
                snap.today_outputs += entry.count;
                snap.total_outputs += entry.total;
            }
        }
    }

    if let Ok(mut guard) = cache.lock() {
        guard.files.retain(|key, _| seen.contains(key));
        if settings.usage_mode == "command" && !settings.usage_command.trim().is_empty() {
            let refresh = settings.usage_refresh_s.max(5) as f64;
            let now = snap.updated_at;
            if now - guard.last_cmd > refresh {
                guard.cmd_text = run_usage_command(&settings.usage_command);
                guard.last_cmd = now;
            }
            snap.command_text = guard.cmd_text.clone();
        }
    }

    if let Some(quota) = quota_snapshot(cache, settings, snap.updated_at) {
        snap.quota_remaining = quota.remaining;
        snap.quota_limit = quota
            .limit
            .or_else(|| quota.remaining.map(|_| EVREN_DAILY_LIMIT));
        snap.quota_reset_at = quota.reset_at;
        snap.quota_error = quota.error;
    }

    snap.today_tokens = snap.today_input + snap.today_output;
    snap
}

/// Sağlayıcı Evren LLM ise gerçek kalan kotayı `/v1/quota` ucundan okur.
/// Sonuç, gereksiz istek atmamak için kısa süre önbellekte tutulur.
fn quota_snapshot(cache: &UsageCache, settings: &Settings, now: f64) -> Option<Quota> {
    if !is_evren_provider(settings) {
        return None;
    }
    let Some((base, token)) = evren_credentials(settings) else {
        return Some(Quota {
            error: "ANTHROPIC_AUTH_TOKEN girilmemiş".into(),
            ..Default::default()
        });
    };

    // Sağlayıcı adresi ya da belirteç değişince eski kota gösterilmesin.
    let key = format!("{base}\u{0}{token}");

    if let Ok(guard) = cache.lock() {
        if guard.quota_key == key {
            if let Some(quota) = &guard.quota {
                let ttl = if quota.error.is_empty() { 15.0 } else { 60.0 };
                if now - guard.quota_at < ttl {
                    return Some(quota.clone());
                }
            }
        }
    }

    let quota = fetch_evren_quota(&base, &token);
    if let Ok(mut guard) = cache.lock() {
        guard.quota = Some(quota.clone());
        guard.quota_at = now;
        guard.quota_key = key;
    }
    Some(quota)
}

/// `ANTHROPIC_BASE_URL` Evren sunucusunu gösteriyor mu?
fn is_evren_provider(settings: &Settings) -> bool {
    settings
        .env_extra
        .get("ANTHROPIC_BASE_URL")
        .map(|base| base.trim().to_lowercase().contains("evren"))
        .unwrap_or(false)
}

fn evren_credentials(settings: &Settings) -> Option<(String, String)> {
    let base = settings
        .env_extra
        .get("ANTHROPIC_BASE_URL")?
        .trim()
        .to_string();
    if !is_evren_provider(settings) {
        return None;
    }
    let token = settings
        .env_extra
        .get("ANTHROPIC_AUTH_TOKEN")
        .or_else(|| settings.env_extra.get("ANTHROPIC_API_KEY"))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())?;
    Some((base, token))
}

fn quota_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    let base = if base.starts_with("http://") || base.starts_with("https://") {
        base.to_string()
    } else {
        format!("https://{base}")
    };
    if base.ends_with("/v1") {
        format!("{base}/quota")
    } else {
        format!("{base}/v1/quota")
    }
}

fn escape_curl(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\n', '\r'], "")
}

fn fetch_evren_quota(base: &str, token: &str) -> Quota {
    let url = quota_url(base);
    // Belirteci süreç argümanlarında göstermemek için curl yapılandırması
    // stdin üzerinden verilir.
    let config = format!(
        "url = \"{}\"\nheader = \"Authorization: Bearer {}\"\nheader = \"x-api-key: {}\"\nheader = \"anthropic-version: 2023-06-01\"\n",
        escape_curl(&url),
        escape_curl(token),
        escape_curl(token)
    );

    let mut curl = Command::new("curl");
    curl.args([
        "--silent",
        "--show-error",
        "--fail-with-body",
        "--max-time",
        "8",
        "--include",
        "--config",
        "-",
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    crate::platform::hide_console(&mut curl);

    let mut child = match curl.spawn() {
        Ok(child) => child,
        Err(err) => {
            return Quota {
                error: format!("curl çalıştırılamadı: {err}"),
                ..Default::default()
            }
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes());
    }

    let output = match child.wait_with_output() {
        Ok(output) => output,
        Err(err) => {
            return Quota {
                error: format!("kota isteği okunamadı: {err}"),
                ..Default::default()
            }
        }
    };

    let text = String::from_utf8_lossy(&output.stdout);
    let (headers, body) = split_http_response(&text);
    let mut quota = Quota::default();

    // Kalan değer her yanıtta başlıkta da gelir.
    if let Some(value) = header_value(headers, "x-evren-daily-remaining-tokens") {
        quota.remaining = value.trim().parse().ok();
    }

    if let Ok(json) = serde_json::from_str::<Value>(body.trim()) {
        quota.remaining = quota_remaining_number(&json).or(quota.remaining);
        quota.limit = quota_limit_number(&json);
        quota.reset_at = quota_reset_string(&json);
    }

    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        quota.error = if message.is_empty() {
            format!("kota isteği başarısız (kod {:?})", output.status.code())
        } else {
            message.chars().take(160).collect()
        };
    }

    quota
}

/// Başlık bloğunu gövdeden ayırır; yönlendirme/100-continue bloklarını atlar.
fn split_http_response(text: &str) -> (&str, &str) {
    let mut cursor = 0usize;
    loop {
        let rest = &text[cursor..];
        let (pos, sep) = match (rest.find("\r\n\r\n"), rest.find("\n\n")) {
            (Some(a), Some(b)) if a <= b => (a, 4),
            (Some(_), Some(b)) => (b, 2),
            (Some(a), None) => (a, 4),
            (None, Some(b)) => (b, 2),
            (None, None) => return (text, ""),
        };
        let block_start = rest[..pos].trim_start();
        if !block_start.starts_with("HTTP/") {
            return (&text[..cursor + pos], &text[cursor + pos + sep..]);
        }
        cursor += pos + sep;
        if !text[cursor..].trim_start().starts_with("HTTP/") {
            return (&text[..cursor], &text[cursor..]);
        }
    }
}

fn header_value<'a>(headers: &'a str, name: &str) -> Option<&'a str> {
    headers.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

fn json_entries(
    value: &Value,
    numbers: &mut Vec<(String, u64)>,
    strings: &mut Vec<(String, String)>,
) {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                let key = key.to_lowercase();
                if let Some(number) = item.as_u64() {
                    numbers.push((key.clone(), number));
                } else if let Some(float) = item.as_f64() {
                    if float >= 0.0 {
                        numbers.push((key.clone(), float.round() as u64));
                    }
                }
                if let Some(text) = item.as_str() {
                    strings.push((key, text.to_string()));
                }
                json_entries(item, numbers, strings);
            }
        }
        Value::Array(items) => {
            for item in items {
                json_entries(item, numbers, strings);
            }
        }
        _ => {}
    }
}

fn quota_remaining_number(value: &Value) -> Option<u64> {
    let (mut numbers, mut strings) = (Vec::new(), Vec::new());
    json_entries(value, &mut numbers, &mut strings);
    for wanted in [
        "remaining_tokens",
        "daily_remaining_tokens",
        "remaining_token",
        "remaining_quota",
        "remaining",
        "kalan_token",
    ] {
        if let Some((_, number)) = numbers.iter().find(|(key, _)| key == wanted) {
            return Some(*number);
        }
    }
    numbers
        .iter()
        .find(|(key, _)| {
            (key.contains("token") || key.contains("quota") || key.contains("kota"))
                && (key.contains("remaining") || key.contains("kalan"))
                && !key.contains("reset")
        })
        .map(|(_, number)| *number)
}

fn quota_limit_number(value: &Value) -> Option<u64> {
    let (mut numbers, mut strings) = (Vec::new(), Vec::new());
    json_entries(value, &mut numbers, &mut strings);
    for wanted in [
        "daily_limit_tokens",
        "daily_token_limit",
        "limit_tokens",
        "daily_limit",
        "daily_quota",
        "quota_limit",
        "quota_tokens",
        "total_tokens",
        "limit",
    ] {
        if let Some((_, number)) = numbers.iter().find(|(key, _)| key == wanted) {
            return Some(*number);
        }
    }
    numbers
        .iter()
        .find(|(key, _)| {
            let quotaish = key.contains("token") || key.contains("quota") || key.contains("kota");
            let looks_limit = key.contains("limit")
                || key.contains("total")
                || key.contains("max")
                || key.contains("daily");
            let excluded = key.contains("remaining")
                || key.contains("kalan")
                || key.contains("reset")
                || key.contains("used")
                || key.contains("spent")
                || key.contains("consumed")
                || key.contains("tpm")
                || key.contains("rpm")
                || key.contains("minute")
                || key.contains("request");
            quotaish && looks_limit && !excluded
        })
        .map(|(_, number)| *number)
}

fn quota_reset_string(value: &Value) -> String {
    let (mut numbers, mut strings) = (Vec::new(), Vec::new());
    json_entries(value, &mut numbers, &mut strings);
    for wanted in [
        "reset_at",
        "resets_at",
        "reset_time",
        "renew_at",
        "expires_at",
        "expiry",
        "reset",
    ] {
        if let Some((_, text)) = strings.iter().find(|(key, _)| key == wanted) {
            return text.clone();
        }
    }
    if let Some((_, text)) = strings
        .iter()
        .find(|(key, _)| key.contains("reset") || key.contains("renew") || key.contains("expire"))
    {
        return text.clone();
    }
    if let Some((_, stamp)) = numbers
        .iter()
        .find(|(key, _)| key.contains("reset") || key.contains("renew") || key.contains("expire"))
    {
        return format_epoch(*stamp);
    }
    String::new()
}

fn format_epoch(stamp: u64) -> String {
    // Küçük değerler süre (saniye) olabilir; tarih sanıp göstermeyelim.
    if stamp < 1_000_000_000 {
        return String::new();
    }
    let secs = if stamp > 10_000_000_000 {
        stamp / 1000
    } else {
        stamp
    };
    if let Some(dt) = chrono::DateTime::from_timestamp(secs as i64, 0) {
        dt.with_timezone(&chrono::Local)
            .format("%Y-%m-%d %H:%M")
            .to_string()
    } else {
        String::new()
    }
}

fn run_usage_command(command: &str) -> String {
    #[cfg(windows)]
    let output = crate::platform::shell_command(command).output();
    #[cfg(not(windows))]
    let output = Command::new("timeout")
        .arg("12")
        .arg("sh")
        .arg("-lc")
        .arg(command)
        .output();

    match output {
        Ok(out) => {
            let mut text = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if text.is_empty() {
                text = String::from_utf8_lossy(&out.stderr).trim().to_string();
            }
            text.chars().take(400).collect()
        }
        Err(err) => format!("komut hatası: {err}"),
    }
}
