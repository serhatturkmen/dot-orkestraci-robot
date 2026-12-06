use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn now_secs() -> f64 {
    chrono::Utc::now().timestamp_millis() as f64 / 1000.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Session {
    pub id: String,
    pub name: String,
    pub cwd: String,
    pub model: String,
    pub permission_mode: String,
    pub accent: String,
    pub page: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub created_at: f64,
    pub last_activity: f64,
    pub status: String,
    pub started: bool,
    pub unread: u32,
    pub last_preview: String,
    pub last_role: String,
    pub outputs: u32,
    pub pinned: bool,
    /// Şirket portalı ekibindeki rol (`ceo`, `po`, `dev`, `reviewer`, `tester`).
    pub agent_role: String,
    /// Şirket portalı kartları sabittir: taşınamaz, boyutlandırılamaz, silinemez.
    pub locked: bool,
    /// Kart bir terminal oturumu mu?
    pub terminal: bool,
    /// Terminal kartının kalıcı çıktı geçmişi.
    pub terminal_log: Vec<String>,
}

impl Default for Session {
    fn default() -> Self {
        let ts = now_secs();
        Self {
            id: Uuid::new_v4().to_string(),
            name: "Yeni oturum".into(),
            cwd: String::new(),
            model: String::new(),
            permission_mode: "acceptEdits".into(),
            accent: "violet".into(),
            page: String::new(),
            x: 48.0,
            y: 48.0,
            w: 430.0,
            h: 250.0,
            created_at: ts,
            last_activity: ts,
            status: "idle".into(),
            started: false,
            unread: 0,
            last_preview: String::new(),
            last_role: String::new(),
            outputs: 0,
            pinned: false,
            agent_role: String::new(),
            locked: false,
            terminal: false,
            terminal_log: Vec::new(),
        }
    }
}

/// Bir oturumun dor dışındaki gerçek Claude etkinliği. Kart durumu bu bilgiyle
/// eşitlenir; böylece terminalde sürdürülen oturumlar da doğru görünür.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionActivity {
    pub id: String,
    /// Transkript dosyasının son yazılma zamanı (ms, epoch). Dosya yoksa 0.
    pub modified_ms: u64,
    /// Son anlamlı transkript kaydı: `user`, `assistant` veya boş.
    pub last_kind: String,
    /// Terminalde `claude -p …` olarak çalışan bir süreç var mı?
    pub external_headless: bool,
    /// Terminalde etkileşimli `claude --resume …` oturumu açık mı?
    pub external_interactive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub claude_bin: String,
    pub projects_dir: String,
    pub default_model: String,
    pub default_permission_mode: String,
    pub default_cwd: String,
    pub env_extra: BTreeMap<String, String>,
    pub ignore_session_model: bool,
    pub snap: u32,
    pub show_grid: bool,
    pub animate: bool,
    pub auto_import: bool,
    pub usage_mode: String,
    pub usage_command: String,
    pub daily_budget_tokens: u64,
    pub usage_refresh_s: u64,
    pub theme: String,
    pub update_mode: String,
    /// Güvenli güncelleme sunucusunun HTTPS adresi (Tauri updater uç noktası).
    pub update_server_url: String,
    /// Release modunda kullanılan `owner/repo` (yerel klon gerekmez).
    pub update_release_repo: String,
    pub update_git_dir: String,
    pub update_git_branch: String,
    /// Gizli GitHub depoları için kişisel erişim belirteci (PAT).
    pub update_git_token: String,
    pub update_auto_check: bool,
    /// Kullanıcının gördüğü son sürüm; güncelleme sonrası yenilikler penceresi
    /// yalnızca sürüm değiştiğinde bir kez gösterilir.
    pub update_last_seen_version: String,
    /// Şirket ajanları her görev sınırında yeni bağlamla devam etsin mi?
    pub company_context_reset: bool,
    /// Sağlayıcı seçimi: `login`, `anthropic` veya `custom`.
    pub provider_mode: String,
    /// Seslendirmede kullanılan konuşmacı sesi (`voxcpm2`).
    pub speech_voice: String,
    /// Seslendirmede kullanılan model (varsayılan `voxcpm2`).
    pub speech_model: String,
    /// Arayüz dili (`tr`, `en`, `de`, `es`, `fr`, `ru`). Boşsa ilk açılışta sorulur.
    pub language: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            claude_bin: String::new(),
            projects_dir: String::new(),
            default_model: String::new(),
            default_permission_mode: "acceptEdits".into(),
            default_cwd: String::new(),
            env_extra: BTreeMap::new(),
            ignore_session_model: false,
            snap: 32,
            show_grid: true,
            animate: true,
            auto_import: true,
            usage_mode: "local".into(),
            usage_command: String::new(),
            daily_budget_tokens: 2_000_000,
            usage_refresh_s: 20,
            theme: "dark".into(),
            update_mode: "release".into(),
            update_server_url: String::new(),
            update_release_repo: "serhatturkmen/dot-orkestraci-robot".into(),
            update_git_dir: String::new(),
            update_git_branch: "master".into(),
            update_git_token: String::new(),
            update_auto_check: true,
            update_last_seen_version: String::new(),
            company_context_reset: true,
            provider_mode: String::new(),
            speech_voice: "deniz".into(),
            speech_model: "voxcpm2".into(),
            language: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowGeom {
    pub width: f64,
    pub height: f64,
}

impl Default for WindowGeom {
    fn default() -> Self {
        Self {
            width: 1480.0,
            height: 940.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BoardPage {
    pub id: String,
    pub name: String,
    pub theme: String,
    /// `board` (normal pano) veya `company` (şirket portalı).
    pub kind: String,
    pub created_at: f64,
}

impl Default for BoardPage {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            theme: "violet".into(),
            kind: "board".into(),
            created_at: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Persisted {
    pub settings: Settings,
    pub sessions: Vec<Session>,
    pub pages: Vec<BoardPage>,
    pub active_page: String,
    pub window: WindowGeom,
    pub counters: serde_json::Value,
    /// Sayfa kimliğine bağlı şirket portalı çalışmaları (frontend yönetir).
    pub companies: serde_json::Value,
    /// Eski tek portal kaydı (göç için; frontend yönetir).
    pub company: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRef {
    pub name: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub role: String,
    pub text: String,
    pub ts: f64,
    pub tools: Vec<ToolRef>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSession {
    pub id: String,
    pub cwd: String,
    pub title: String,
    pub model: String,
    pub last_activity: f64,
    pub outputs: u32,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalResult {
    pub output: String,
    pub code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub today_tokens: u64,
    pub today_input: u64,
    pub today_output: u64,
    pub today_outputs: u64,
    pub total_outputs: u64,
    pub budget: u64,
    pub command_text: String,
    pub updated_at: f64,
    /// Sağlayıcı Evren LLM mi? Kalan göstergesi buna göre düzenlenir.
    pub is_evren: bool,
    /// Evren LLM'in `/v1/quota` ucundan okunan kalan günlük token.
    pub quota_remaining: Option<u64>,
    /// Evren'in günlük kota üst sınırı (bilinmiyorsa 15M varsayılanı).
    pub quota_limit: Option<u64>,
    /// Kotanın sıfırlanma zamanı (API'nin döndürdüğü biçimde).
    pub quota_reset_at: String,
    /// Kota okunamadıysa kısa hata metni.
    pub quota_error: String,
}
