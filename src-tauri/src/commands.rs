use serde_json::Value;
use tauri::State;

use crate::claude;
use crate::company;
use crate::model::{
    DiscoveredSession, Message, Persisted, Session, SessionActivity, Settings, TerminalResult,
    UsageSnapshot,
};
use crate::provider::{self, ProviderModels, SpeechCatalog};
use crate::speech::{self, SpeechClip};
use crate::store;
use crate::update::{self, UpdateCheck};
use crate::usage;
use crate::worktree::{self, GitStatus, WorktreeStatus};
use crate::AppState;

#[tauri::command]
pub fn load_state() -> Persisted {
    store::load()
}

#[tauri::command]
pub fn save_state(state: Persisted) -> Result<(), String> {
    store::save(&state)
}

#[tauri::command]
pub fn send_message(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    session: Session,
    prompt: String,
    settings: Settings,
) -> Result<(), String> {
    claude::spawn(app, state.runners.clone(), session, prompt, settings)
}

/// Ekrandaki onay seçeneklerinden birini Claude sürecine iletir.
/// AskUserQuestion seçimleri `answers` içinde soru metni → seçim olarak gelir.
#[tauri::command]
pub fn respond_permission(
    state: State<'_, AppState>,
    session_id: String,
    request_id: String,
    decision: String,
    message: Option<String>,
    answers: Option<Value>,
) -> Result<(), String> {
    claude::respond_permission(
        &state.runners,
        &session_id,
        &request_id,
        &decision,
        message,
        answers,
    )
}

#[tauri::command]
pub fn stop_session(state: State<'_, AppState>, session_id: String) -> bool {
    claude::stop(&state.runners, &session_id)
}

#[tauri::command]
pub fn running_sessions(state: State<'_, AppState>) -> Vec<String> {
    claude::cleanup_stale(&state.runners);
    claude::running_ids(&state.runners)
}

#[tauri::command]
pub fn load_history(session_id: String, cwd: String, settings: Settings) -> Vec<Message> {
    claude::history(&session_id, &cwd, &settings)
}

/// Çalışma klasörü Claude Code'da güvenilir işaretli mi?
///
/// Arayüz, yeni oturum açmadan önce bu duruma göre güven onayı penceresi
/// gösterir.
#[tauri::command]
pub fn folder_trusted(cwd: String) -> bool {
    claude::is_trusted(&cwd)
}

/// Kullanıcının açık onayıyla klasörü güvenilir işaretler.
#[tauri::command]
pub fn trust_folder(cwd: String) -> bool {
    claude::trust_folder(&cwd)
}

/// Yeni sohbetin açılacağı klasörde commit'lenmemiş değişiklik var mı?
///
/// Büyük depolarda git yavaş olabilir; ana iş parçacığı bloklanmasın.
#[tauri::command]
pub async fn git_status(cwd: String) -> Result<GitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::git_status(&cwd))
        .await
        .map_err(|err| format!("git durumu okunamadı: {err}"))
}

/// Sohbet için ayrı bir worktree açar ve çalışma klasörünü döndürür.
#[tauri::command]
pub async fn worktree_create(cwd: String, name: String, with_env: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::create(&cwd, &name, with_env))
        .await
        .map_err(|err| format!("worktree oluşturulamadı: {err}"))?
}

/// Klasör uygulamanın açtığı bir worktree ise durumunu döndürür.
#[tauri::command]
pub async fn worktree_status(cwd: String) -> Result<Option<WorktreeStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || worktree::status(&cwd))
        .await
        .map_err(|err| format!("worktree durumu okunamadı: {err}"))?
}

/// Worktree'yi siler; `force` commit'lenmemiş değişiklikleri de siler.
#[tauri::command]
pub async fn worktree_remove(cwd: String, force: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || worktree::remove(&cwd, force))
        .await
        .map_err(|err| format!("worktree silinemedi: {err}"))?
}

/// Oturumların transkript/dış süreç etkinliğini döndürür; arayüz kart
/// durumlarını gerçek Claude oturumuyla eşitler.
///
/// Transkript kuyrukları okunabildiği için ana iş parçacığı bloklanmasın.
#[tauri::command]
pub async fn session_activity(
    settings: Settings,
    sessions: Vec<Session>,
) -> Result<Vec<SessionActivity>, String> {
    tauri::async_runtime::spawn_blocking(move || claude::session_activity(&sessions, &settings))
        .await
        .map_err(|err| format!("oturum etkinliği okunamadı: {err}"))
}

#[tauri::command]
pub fn discover_sessions(settings: Settings) -> Vec<DiscoveredSession> {
    claude::discover(&settings)
}

#[tauri::command]
pub async fn usage_snapshot(
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<UsageSnapshot, String> {
    // Evren kota isteği ağ bekleyebilir; ana iş parçacığını bloklamayalım.
    let cache = state.usage.clone();
    tauri::async_runtime::spawn_blocking(move || usage::snapshot(&cache, &settings))
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn resolve_claude(settings: Settings) -> String {
    claude::find_bin(&settings)
}

/// Claude Code kurulu mu?
#[tauri::command]
pub fn claude_installed(settings: Settings) -> bool {
    claude::is_installed(&settings)
}

/// Claude Code kurulumunun son durumu (aşama, mesaj, günlük yolu).
#[tauri::command]
pub fn claude_install_status(settings: Settings) -> claude::InstallStatus {
    claude::install_status(&settings)
}

/// Claude Code yoksa sessizce kurar; kuruluysa dokunmaz.
///
/// Kullanıcıya soru sorulmaz ve `claude login` istenmez.
#[tauri::command]
pub async fn ensure_claude(settings: Settings) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || claude::ensure_installed(&settings))
        .await
        .map_err(|err| format!("Claude Code kurulumu başarısız: {err}"))?
}

#[tauri::command]
pub fn claude_version(settings: Settings) -> String {
    let bin = claude::find_bin(&settings);
    claude::version(&bin)
}

#[tauri::command]
pub fn delete_session_transcript(
    session_id: String,
    cwd: String,
    settings: Settings,
) -> Result<bool, String> {
    claude::delete_transcript(&session_id, &cwd, &settings)
}

#[tauri::command]
pub fn open_terminal(cwd: String, session_id: String, settings: Settings) -> Result<(), String> {
    let bin = claude::find_bin(&settings);
    claude::open_terminal(&cwd, &session_id, &bin, &settings.env_extra)
}

#[tauri::command]
pub fn company_prepare(base: String, idea: String) -> Result<String, String> {
    company::prepare(&base, &idea)
}

/// Şirket portalı çalışma klasöründen bir belge okur.
#[tauri::command]
pub fn company_read_file(cwd: String, file: String) -> Result<String, String> {
    company::read_doc(&cwd, &file)
}

#[tauri::command]
pub async fn terminal_run(
    state: State<'_, AppState>,
    session_id: String,
    cwd: String,
    command: String,
    settings: Settings,
) -> Result<TerminalResult, String> {
    let terminals = state.terminals.clone();
    tauri::async_runtime::spawn_blocking(move || {
        claude::run_terminal(&terminals, &session_id, &cwd, &command, &settings.env_extra)
    })
    .await
    .map_err(|err| format!("terminal komutu başarısız: {err}"))
}

/// Terminal kartı silindiğinde çalışan komutu (alt süreçleriyle) durdurur.
#[tauri::command]
pub fn terminal_kill(state: State<'_, AppState>, session_id: String) -> bool {
    claude::kill_terminal(&state.terminals, &session_id)
}

/// Metni sağlayıcının seslendirme modeliyle (`voxcpm2`) MP3'e çevirir.
#[tauri::command]
pub async fn speak_text(settings: Settings, text: String) -> Result<SpeechClip, String> {
    // Ağ isteği uzun sürebilir; ana iş parçacığını bloklamayalım.
    tauri::async_runtime::spawn_blocking(move || speech::synthesize(&settings, &text))
        .await
        .map_err(|err| format!("seslendirme başarısız: {err}"))?
}

/// Sağlayıcının model listesini (`/v1/models`) okur.
#[tauri::command]
pub async fn provider_models(settings: Settings) -> ProviderModels {
    tauri::async_runtime::spawn_blocking(move || provider::models(&settings))
        .await
        .unwrap_or_else(|err| ProviderModels {
            models: Vec::new(),
            error: format!("model listesi okunamadı: {err}"),
        })
}

/// Sağlayıcının seslendirme modeli ve konuşmacı kataloğunu okur.
#[tauri::command]
pub async fn speech_catalog(settings: Settings) -> SpeechCatalog {
    tauri::async_runtime::spawn_blocking(move || provider::speech_catalog(&settings))
        .await
        .unwrap_or_else(|err| SpeechCatalog {
            error: format!("ses kataloğu okunamadı: {err}"),
            ..Default::default()
        })
}

/// Seslendirilen sesi seçilen yola kaydeder.
#[tauri::command]
pub fn save_audio(path: String, data_base64: String) -> Result<(), String> {
    speech::save_audio(&path, &data_base64)
}

#[tauri::command]
pub fn app_version() -> String {
    update::current_version()
}

#[tauri::command]
pub async fn update_check(app: tauri::AppHandle, settings: Settings) -> UpdateCheck {
    let mode = update::normalize_mode(&settings.update_mode);
    // Git modu geliştirici içindir; son kullanıcı akışı güvenli sunucudur.
    if mode == "git" || mode == "off" {
        return tauri::async_runtime::spawn_blocking(move || update::check(&settings))
            .await
            .unwrap_or_else(|err| UpdateCheck {
                current_version: update::current_version(),
                error: format!("güncelleme kontrolü başarısız: {err}"),
                ..Default::default()
            });
    }

    let current = update::current_version();
    let checked_at = update::now_ts();
    match crate::updater::check(&app, &settings).await {
        Ok(Some(meta)) => UpdateCheck {
            mode,
            current_version: current,
            latest_version: meta.version,
            available: true,
            notes: meta.notes,
            error: String::new(),
            checked_at,
            sha256: meta.sha256,
            size: meta.size,
            target: meta.target,
            arch: meta.arch,
            date: meta.date,
            git: None,
        },
        Ok(None) => UpdateCheck {
            mode,
            current_version: current.clone(),
            latest_version: current.clone(),
            available: false,
            notes: format!("Uygulama güncel (v{current})."),
            checked_at,
            ..Default::default()
        },
        Err(error) => UpdateCheck {
            mode,
            current_version: current.clone(),
            latest_version: current,
            available: false,
            notes: error.clone(),
            error,
            checked_at,
            ..Default::default()
        },
    }
}

#[tauri::command]
pub async fn update_git_pull(settings: Settings) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || update::git_pull(&settings))
        .await
        .map_err(|err| format!("git güncellemesi başarısız: {err}"))?
}

#[tauri::command]
pub async fn update_build_install(settings: Settings) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || update::build_install(&settings))
        .await
        .map_err(|err| format!("derleme/kurulum başarısız: {err}"))?
}

/// Güncelleme kurulduktan sonra uygulamayı yeniden başlatır.
///
/// Yeni süreç, bu süreç kapanmadan açılmasın diye arka planda gecikmeli
/// olarak başlatılır; ardından mevcut uygulama kapatılır.
#[tauri::command]
pub fn app_restart(app: tauri::AppHandle) -> Result<(), String> {
    update::schedule_restart()?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn update_apply(app: tauri::AppHandle, settings: Settings) -> Result<String, String> {
    let mode = update::normalize_mode(&settings.update_mode);
    if mode == "git" || mode == "off" {
        return tauri::async_runtime::spawn_blocking(move || update::apply(&settings))
            .await
            .map_err(|err| format!("güncelleme başarısız: {err}"))?;
    }
    crate::updater::install(&app, &settings).await
}
