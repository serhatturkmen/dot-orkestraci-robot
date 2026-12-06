use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::json;

use crate::model::Settings;

/// Sağlayıcı için varsayılan metin seslendirme modeli.
const DEFAULT_TTS_MODEL: &str = "voxcpm2";
/// Seçim boşsa kullanılan varsayılan konuşmacı sesi.
const DEFAULT_VOICE: &str = "deniz";
const TTS_TIMEOUT_SECS: &str = "120";

#[derive(Debug, Clone, Serialize)]
pub struct SpeechClip {
    /// Base64 kodlanmış ses verisi.
    pub audio: String,
    /// Sesin MIME türü (arayüzde `Blob` oluştururken kullanılır).
    pub mime: String,
}

/// `ANTHROPIC_BASE_URL` ve belirteci ayarlardan okur.
fn credentials(settings: &Settings) -> Result<(String, String), String> {
    let env = &settings.env_extra;
    let base = env
        .get("ANTHROPIC_BASE_URL")
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            "Seslendirme için sağlayıcı adresi (ANTHROPIC_BASE_URL) tanımlı değil.".to_string()
        })?;
    let token = env
        .get("ANTHROPIC_AUTH_TOKEN")
        .or_else(|| env.get("ANTHROPIC_API_KEY"))
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            "Seslendirme için sağlayıcı belirteci (ANTHROPIC_AUTH_TOKEN) tanımlı değil.".to_string()
        })?;
    Ok((base.to_string(), token.to_string()))
}

/// `/v1/audio/speech` adresini kurar.
fn speech_url(base: &str) -> String {
    let base = base.trim_end_matches('/');
    let base = if base.starts_with("http://") || base.starts_with("https://") {
        base.to_string()
    } else {
        format!("https://{base}")
    };
    if base.ends_with("/v1") {
        format!("{base}/audio/speech")
    } else {
        format!("{base}/v1/audio/speech")
    }
}

/// Ses isteğinin JSON gövdesini kurar; seçili model/ses boşsa varsayılana düşer.
fn speech_body(settings: &Settings, input: &str) -> String {
    let model = settings.speech_model.trim();
    let model = if model.is_empty() {
        DEFAULT_TTS_MODEL
    } else {
        model
    };
    let voice = settings.speech_voice.trim();
    let voice = if voice.is_empty() {
        DEFAULT_VOICE
    } else {
        voice
    };
    json!({
        "model": model,
        "input": input,
        "voice": voice,
        "response_format": "mp3",
        "speed": 1.0,
    })
    .to_string()
}

fn escape_curl(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\n', '\r'], "")
}

/// Tek seferlik çalışma klasörü (0600 dosyalarla).
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn create() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("dor-tts-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).map_err(|err| format!("geçici klasör oluşturulamadı: {err}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o700));
        }
        Ok(Self { path })
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::write(path, bytes).map_err(|err| format!("geçici dosya yazılamadı: {err}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Metni `voxcpm2` ile seslendirir ve MP3 verisini base64 olarak döndürür.
///
/// Belirteç süreç argümanlarında görünmesin diye curl yapılandırması stdin
/// üzerinden, istek gövdesi ise geçici bir dosya üzerinden verilir.
pub fn synthesize(settings: &Settings, text: &str) -> Result<SpeechClip, String> {
    let input = text.trim();
    if input.is_empty() {
        return Err("Seslendirilecek metin boş.".to_string());
    }

    let (base, token) = credentials(settings)?;
    let url = speech_url(&base);
    let body = speech_body(settings, input);

    let temp = TempDir::create()?;
    let body_path = temp.join("body.json");
    let audio_path = temp.join("speech.mp3");
    write_private(&body_path, body.as_bytes())?;

    let config = format!(
        "url = \"{}\"\nrequest = \"POST\"\nheader = \"Authorization: Bearer {}\"\nheader = \"x-api-key: {}\"\nheader = \"Content-Type: application/json\"\ndata-binary = \"@{}\"\noutput = \"{}\"\nsilent\nshow-error\nfail-with-body\nmax-time = {}\nwrite-out = \"%{{http_code}}\"\n",
        escape_curl(&url),
        escape_curl(&token),
        escape_curl(&token),
        escape_curl(&body_path.to_string_lossy()),
        escape_curl(&audio_path.to_string_lossy()),
        TTS_TIMEOUT_SECS,
    );

    let mut curl = Command::new("curl");
    curl.args(["--config", "-"])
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
        .map_err(|err| format!("ses isteği okunamadı: {err}"))?;

    let status = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let ok = output.status.success() && status.starts_with('2');

    if !ok {
        let body = fs::read_to_string(&audio_path).unwrap_or_default();
        let detail = error_detail(&body);
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let message = if !detail.is_empty() {
            detail
        } else if !stderr.is_empty() {
            stderr
        } else if !status.is_empty() {
            format!("ses isteği başarısız (HTTP {status})")
        } else {
            format!("ses isteği başarısız (kod {:?})", output.status.code())
        };
        return Err(message.chars().take(240).collect());
    }

    let bytes = fs::read(&audio_path).map_err(|err| format!("ses verisi okunamadı: {err}"))?;
    if bytes.is_empty() {
        return Err("Sağlayıcı boş ses yanıtı döndürdü.".to_string());
    }

    Ok(SpeechClip {
        audio: base64_encode(&bytes),
        mime: "audio/mpeg".to_string(),
    })
}

/// Sağlayıcının JSON hata yanıtından okunabilir bir mesaj çıkarır.
fn error_detail(body: &str) -> String {
    let text = body.trim();
    if text.is_empty() {
        return String::new();
    }
    if let Ok(json) = serde_json::from_str::<serde_json::Value>(text) {
        let message = json
            .get("error")
            .and_then(|error| error.get("message"))
            .or_else(|| json.get("message"))
            .or_else(|| json.get("detail"))
            .and_then(|value| value.as_str());
        if let Some(message) = message {
            return message.to_string();
        }
    }
    text.to_string()
}

/// Ses dosyasını base64 veriden çözüp verilen yola yazar.
pub fn save_audio(path: &str, data_base64: &str) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Kayıt yolu boş.".to_string());
    }
    let bytes = base64_decode(data_base64)?;
    fs::write(path, bytes).map_err(|err| format!("ses dosyası yazılamadı: {err}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
//  Base64 (harici bağımlılık yok)
// ---------------------------------------------------------------------------
const B64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let value = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[(value >> 18) as usize & 63] as char);
        out.push(B64_ALPHABET[(value >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(B64_ALPHABET[(value >> 6) as usize & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_ALPHABET[value as usize & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn base64_value(byte: u8) -> Option<u32> {
    match byte {
        b'A'..=b'Z' => Some((byte - b'A') as u32),
        b'a'..=b'z' => Some((byte - b'a') as u32 + 26),
        b'0'..=b'9' => Some((byte - b'0') as u32 + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let mut values = Vec::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            other => match base64_value(other) {
                Some(value) => values.push(value),
                None => return Err("geçersiz base64 verisi.".to_string()),
            },
        }
    }

    let mut out = Vec::with_capacity(values.len() * 3 / 4);
    for chunk in values.chunks(4) {
        if chunk.len() < 2 {
            return Err("eksik base64 verisi.".to_string());
        }
        let b0 = (chunk[0] << 2) | (chunk[1] >> 4);
        out.push(b0 as u8);
        if chunk.len() > 2 {
            out.push((((chunk[1] & 0x0f) << 4) | (chunk[2] >> 2)) as u8);
        }
        if chunk.len() > 3 {
            out.push((((chunk[2] & 0x03) << 6) | chunk[3]) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn settings_with(env: &[(&str, &str)]) -> Settings {
        let mut settings = Settings::default();
        let mut map = BTreeMap::new();
        for (key, value) in env {
            map.insert((*key).to_string(), (*value).to_string());
        }
        settings.env_extra = map;
        settings
    }

    #[test]
    fn speech_body_includes_selected_voice() {
        let settings = settings_with(&[
            ("ANTHROPIC_BASE_URL", "https://evren.example"),
            ("ANTHROPIC_AUTH_TOKEN", "token"),
        ]);
        let mut settings = settings;
        settings.speech_voice = "ece".to_string();
        let body: serde_json::Value =
            serde_json::from_str(&speech_body(&settings, "Merhaba")).unwrap();
        assert_eq!(body["voice"], "ece");
        assert_eq!(body["model"], DEFAULT_TTS_MODEL);
        assert_eq!(body["input"], "Merhaba");
    }

    #[test]
    fn speech_body_uses_selected_model() {
        let settings = Settings {
            speech_model: "tts-1".to_string(),
            ..Settings::default()
        };
        let body: serde_json::Value =
            serde_json::from_str(&speech_body(&settings, "Merhaba")).unwrap();
        assert_eq!(body["model"], "tts-1");
    }

    #[test]
    fn speech_body_falls_back_to_default_voice() {
        let settings = Settings {
            speech_voice: "  ".to_string(),
            ..Settings::default()
        };
        let body: serde_json::Value =
            serde_json::from_str(&speech_body(&settings, "Merhaba")).unwrap();
        assert_eq!(body["voice"], DEFAULT_VOICE);
    }

    #[test]
    fn speech_url_appends_expected_path() {
        assert_eq!(
            speech_url("https://evren-llmapi.ssyz.org.tr"),
            "https://evren-llmapi.ssyz.org.tr/v1/audio/speech"
        );
        assert_eq!(
            speech_url("https://evren-llmapi.ssyz.org.tr/"),
            "https://evren-llmapi.ssyz.org.tr/v1/audio/speech"
        );
        assert_eq!(
            speech_url("https://evren-llmapi.ssyz.org.tr/v1"),
            "https://evren-llmapi.ssyz.org.tr/v1/audio/speech"
        );
    }

    #[test]
    fn credentials_read_from_provider_settings() {
        let settings = settings_with(&[
            ("ANTHROPIC_BASE_URL", "https://evren.example"),
            ("ANTHROPIC_AUTH_TOKEN", "token"),
        ]);
        assert_eq!(
            credentials(&settings).unwrap(),
            ("https://evren.example".to_string(), "token".to_string())
        );
    }

    #[test]
    fn credentials_require_base_and_token() {
        let settings = settings_with(&[]);
        assert!(credentials(&settings).is_err());
    }

    #[test]
    fn empty_text_is_rejected() {
        let settings = settings_with(&[
            ("ANTHROPIC_BASE_URL", "https://evren.example"),
            ("ANTHROPIC_AUTH_TOKEN", "token"),
        ]);
        assert!(synthesize(&settings, "   ").is_err());
    }

    #[test]
    fn base64_roundtrip() {
        let samples: Vec<Vec<u8>> = vec![
            b"".to_vec(),
            b"a".to_vec(),
            b"ab".to_vec(),
            b"abc".to_vec(),
            "Merhaba, dünya!".as_bytes().to_vec(),
            vec![0u8, 255, 128, 7, 9],
        ];
        for sample in &samples {
            let encoded = base64_encode(sample);
            assert_eq!(base64_decode(&encoded).unwrap(), *sample);
        }
        assert_eq!(base64_encode(b"abc"), "YWJj");
    }

    #[test]
    fn error_detail_extracts_provider_message() {
        let body = r#"{"error":{"message":"model bulunamadı","type":"invalid_request_error"}}"#;
        assert_eq!(error_detail(body), "model bulunamadı");
        assert_eq!(error_detail("düz metin"), "düz metin");
        assert_eq!(error_detail(""), "");
    }
}
