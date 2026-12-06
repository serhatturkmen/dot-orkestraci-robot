//! Sağlayıcı model ve seslendirme konuşmacı kataloğu.
//!
//! Claude Code uyumlu sağlayıcılar farklı uç noktalar kullanabildiği için
//! bilinen yollar sırayla denenir. Hiçbiri konuşmacı listesi döndürmezse
//! arayüz "sağlayıcınız konuşmacı seçimini desteklemiyor" mesajını gösterir.

use std::io::Write;
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::Value;

use crate::model::Settings;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModels {
    pub models: Vec<String>,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VoiceOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SpeechCatalog {
    pub models: Vec<String>,
    pub voices: Vec<VoiceOption>,
    pub supported: bool,
    pub error: String,
}

fn escape_curl(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\n', '\r'], "")
}

fn normalize_base(base: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.starts_with("http://") || base.starts_with("https://") {
        base.to_string()
    } else {
        format!("https://{base}")
    }
}

/// `ANTHROPIC_BASE_URL` ve belirteci okur. Adres yoksa Anthropic resmî
/// uç noktasına düşer; özel sağlayıcıda adres zorunludur.
fn credentials(settings: &Settings) -> Result<(String, String), String> {
    let env = &settings.env_extra;
    let raw_base = env
        .get("ANTHROPIC_BASE_URL")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty());
    let base = match raw_base {
        Some(base) => base.to_string(),
        None if settings.provider_mode == "anthropic" => "https://api.anthropic.com".to_string(),
        None => return Err("Sağlayıcı API adresi (ANTHROPIC_BASE_URL) tanımlı değil.".to_string()),
    };
    let token = env
        .get("ANTHROPIC_AUTH_TOKEN")
        .or_else(|| env.get("ANTHROPIC_API_KEY"))
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Sağlayıcı API anahtarı tanımlı değil.".to_string())?;
    Ok((normalize_base(&base), token.to_string()))
}

/// `v1/models` gibi yolları taban adrese ekler; taban `/v1` ile bitiyorsa
/// yoldaki `v1/` öneki tekrarlanmaz.
fn endpoint(base: &str, path: &str) -> String {
    let base = normalize_base(base);
    let path = path.trim_start_matches('/');
    if base.ends_with("/v1") {
        let path = path.strip_prefix("v1/").unwrap_or(path);
        format!("{base}/{path}")
    } else {
        format!("{base}/{path}")
    }
}

fn error_detail(body: &str, stderr: &str) -> String {
    let body = body.trim();
    if !body.is_empty() {
        if let Ok(json) = serde_json::from_str::<Value>(body) {
            if let Some(message) = json
                .get("error")
                .and_then(|error| error.get("message"))
                .or_else(|| json.get("message"))
                .or_else(|| json.get("detail"))
                .and_then(|value| value.as_str())
            {
                return message.chars().take(200).collect();
            }
        }
        return body.chars().take(200).collect();
    }
    stderr.trim().chars().take(200).collect()
}

fn get_json(base: &str, path: &str, token: &str) -> Result<Value, String> {
    let url = endpoint(base, path);
    let config = format!(
        "url = \"{}\"\nheader = \"Authorization: Bearer {}\"\nheader = \"x-api-key: {}\"\nheader = \"anthropic-version: 2023-06-01\"\nheader = \"Accept: application/json\"\n",
        escape_curl(&url),
        escape_curl(token),
        escape_curl(token),
    );

    let mut curl = Command::new("curl");
    curl.args([
        "--silent",
        "--show-error",
        "--max-time",
        "12",
        "--write-out",
        "\n%{http_code}",
        "--config",
        "-",
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    crate::platform::hide_console(&mut curl);

    let mut child = curl
        .spawn()
        .map_err(|err| format!("curl çalıştırılamadı: {err}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes());
    }
    let output = child
        .wait_with_output()
        .map_err(|err| format!("sağlayıcı yanıtı okunamadı: {err}"))?;

    let text = String::from_utf8_lossy(&output.stdout);
    let (body, code) = match text.rsplit_once('\n') {
        Some((body, code)) => (body, code.trim().parse::<u16>().unwrap_or(0)),
        None => (text.as_ref(), 0),
    };
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() || !(200..300).contains(&code) {
        let detail = error_detail(body, &stderr);
        return Err(if detail.is_empty() {
            format!("HTTP {code}")
        } else {
            format!("HTTP {code}: {detail}")
        });
    }

    serde_json::from_str(body.trim()).map_err(|err| format!("geçersiz JSON yanıtı: {err}"))
}

fn push_models(out: &mut Vec<String>, value: &Value) {
    match value {
        Value::String(text) => out.push(text.clone()),
        Value::Array(items) => {
            for item in items {
                push_models(out, item);
            }
        }
        Value::Object(map) => {
            for key in ["data", "models", "items", "result", "results"] {
                if let Some(inner) = map.get(key) {
                    push_models(out, inner);
                }
            }
            if let Some(id) = map
                .get("id")
                .or_else(|| map.get("name"))
                .or_else(|| map.get("model"))
                .and_then(|value| value.as_str())
            {
                out.push(id.to_string());
            }
        }
        _ => {}
    }
}

fn model_ids(value: &Value) -> Vec<String> {
    let mut out = Vec::new();
    push_models(&mut out, value);
    out.retain(|id| !id.trim().is_empty());
    out.sort();
    out.dedup();
    out
}

fn push_voices(out: &mut Vec<VoiceOption>, value: &Value) {
    match value {
        Value::String(text) => out.push(VoiceOption {
            id: text.clone(),
            label: text.clone(),
        }),
        Value::Array(items) => {
            for item in items {
                push_voices(out, item);
            }
        }
        Value::Object(map) => {
            for key in ["data", "voices", "speakers", "items", "result", "results"] {
                if let Some(inner) = map.get(key) {
                    push_voices(out, inner);
                }
            }
            if let Some(id) = map
                .get("id")
                .or_else(|| map.get("voice_id"))
                .or_else(|| map.get("voice"))
                .or_else(|| map.get("name"))
                .or_else(|| map.get("label"))
                .and_then(|value| value.as_str())
            {
                let label = map
                    .get("label")
                    .or_else(|| map.get("display_name"))
                    .or_else(|| map.get("name"))
                    .and_then(|value| value.as_str())
                    .unwrap_or(id);
                out.push(VoiceOption {
                    id: id.to_string(),
                    label: label.to_string(),
                });
            }
        }
        _ => {}
    }
}

fn voice_options(value: &Value) -> Vec<VoiceOption> {
    let mut out = Vec::new();
    push_voices(&mut out, value);
    let mut seen = std::collections::HashSet::new();
    out.retain(|voice| !voice.id.trim().is_empty() && seen.insert(voice.id.clone()));
    out
}

fn is_speech_model(id: &str) -> bool {
    let id = id.to_lowercase();
    [
        "tts", "speech", "audio", "voice", "vox", "cosy", "parler", "bark", "tortoise",
    ]
    .iter()
    .any(|needle| id.contains(needle))
}

/// Sağlayıcının `/v1/models` ucundan model kimliklerini okur.
pub fn models(settings: &Settings) -> ProviderModels {
    let (base, token) = match credentials(settings) {
        Ok(value) => value,
        Err(error) => {
            return ProviderModels {
                models: Vec::new(),
                error,
            }
        }
    };

    let mut errors = Vec::new();
    for path in ["v1/models", "models", "v1/audio/models"] {
        match get_json(&base, path, &token) {
            Ok(value) => {
                let ids = model_ids(&value);
                if !ids.is_empty() {
                    return ProviderModels {
                        models: ids,
                        error: String::new(),
                    };
                }
                errors.push(format!("{path}: model listesi boş"));
            }
            Err(error) => errors.push(format!("{path}: {error}")),
        }
    }

    ProviderModels {
        models: Vec::new(),
        error: errors
            .into_iter()
            .next()
            .unwrap_or_else(|| "Sağlayıcı model listesi sunmuyor.".to_string()),
    }
}

/// Seslendirme modeli ve konuşmacı listesini sağlayıcıdan okur.
pub fn speech_catalog(settings: &Settings) -> SpeechCatalog {
    let (base, token) = match credentials(settings) {
        Ok(value) => value,
        Err(error) => {
            return SpeechCatalog {
                error,
                ..Default::default()
            }
        }
    };

    let mut voices = Vec::new();
    for path in [
        "v1/audio/voices",
        "v1/voices",
        "v1/audio/speech/voices",
        "v1/tts/voices",
        "voices",
        "v1/speakers",
        "speakers",
    ] {
        if let Ok(value) = get_json(&base, path, &token) {
            let found = voice_options(&value);
            if !found.is_empty() {
                voices = found;
                break;
            }
        }
    }

    let all_models = models(settings);
    let mut speech_models: Vec<String> = all_models
        .models
        .iter()
        .filter(|id| is_speech_model(id))
        .cloned()
        .collect();
    if speech_models.is_empty() {
        speech_models = all_models.models.clone();
    }

    let supported = !voices.is_empty();
    SpeechCatalog {
        models: speech_models,
        voices,
        supported,
        error: if supported {
            String::new()
        } else {
            "Sağlayıcınız konuşmacı seçimini desteklememektedir.".to_string()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_handles_v1_base() {
        assert_eq!(
            endpoint("https://example.com", "v1/models"),
            "https://example.com/v1/models"
        );
        assert_eq!(
            endpoint("https://example.com/v1", "v1/models"),
            "https://example.com/v1/models"
        );
        assert_eq!(
            endpoint("https://example.com/v1/", "voices"),
            "https://example.com/v1/voices"
        );
    }

    #[test]
    fn model_ids_read_openai_and_anthropic_shapes() {
        let openai: Value =
            serde_json::from_str(r#"{"data":[{"id":"glm-5.3"},{"id":"voxcpm2"}],"object":"list"}"#)
                .unwrap();
        assert_eq!(model_ids(&openai), vec!["glm-5.3", "voxcpm2"]);

        let anthropic: Value = serde_json::from_str(
            r#"{"data":[{"id":"claude-sonnet-4-5","type":"model"}],"has_more":false}"#,
        )
        .unwrap();
        assert_eq!(model_ids(&anthropic), vec!["claude-sonnet-4-5"]);
    }

    #[test]
    fn voice_options_read_strings_and_objects() {
        let value: Value =
            serde_json::from_str(r#"{"voices":["deniz",{"id":"ece","name":"Ece"}]}"#).unwrap();
        let voices = voice_options(&value);
        assert_eq!(voices.len(), 2);
        assert_eq!(voices[0].id, "deniz");
        assert_eq!(voices[1].id, "ece");
        assert_eq!(voices[1].label, "Ece");
    }

    #[test]
    fn speech_model_detection() {
        assert!(is_speech_model("voxcpm2"));
        assert!(is_speech_model("tts-1"));
        assert!(!is_speech_model("glm-5.3"));
    }
}
