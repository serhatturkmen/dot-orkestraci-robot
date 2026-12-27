mod claude;
mod commands;
mod company;
mod model;
mod platform;
mod provider;
mod secrets;
mod speech;
mod store;
mod update;
mod updater;
mod usage;
#[cfg(windows)]
mod winproc;
mod worktree;

use std::collections::HashMap;
use std::process::{Child, ChildStdin};
use std::sync::{Arc, Mutex};

use serde_json::Value;

/// Ekranda onay bekleyen bir araç izni.
pub struct PendingPermission {
    /// Aracın önerdiği girdi; onaylanırsa olduğu gibi geri gönderilir.
    pub input: Value,
    /// "Her zaman izin ver" seçeneği için CLI'nin önerdiği kalıcı izinler.
    pub suggestions: Vec<Value>,
}

/// Çalışan bir `claude` süreci; onay yanıtları için açık stdin tutar.
pub struct Runner {
    pub child: Child,
    pub stdin: Option<ChildStdin>,
    pub pending: HashMap<String, PendingPermission>,
}

pub type Runners = Arc<Mutex<HashMap<String, Arc<Mutex<Runner>>>>>;

/// Çalışan terminal komutları: kart kimliği → süreç grubu kimliği.
pub type TerminalRuns = Arc<Mutex<HashMap<String, u32>>>;

pub struct AppState {
    pub runners: Runners,
    pub usage: usage::UsageCache,
    pub terminals: TerminalRuns,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            runners: claude::empty_runners(),
            usage: usage::new_cache(),
            terminals: claude::empty_terminals(),
        })
        .setup(|_app| {
            let _ = std::fs::create_dir_all(store::config_dir());
            // Yarıda kalan bir güncelleme/kurulum durum dosyasını silmişse
            // ayarları ve kartları son yedekten geri getir.
            store::restore_backup_if_missing();
            // Claude Code yoksa ilk açılışta sessizce kur. Bu iş arka planda
            // yürür; kullanıcıya soru sorulmaz ve arayüz beklemez.
            std::thread::spawn(|| {
                let settings = store::load().settings;
                let _ = claude::ensure_installed(&settings);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_state,
            commands::save_state,
            commands::send_message,
            commands::respond_permission,
            commands::stop_session,
            commands::running_sessions,
            commands::session_activity,
            commands::load_history,
            commands::folder_trusted,
            commands::trust_folder,
            commands::git_status,
            commands::worktree_create,
            commands::worktree_status,
            commands::worktree_remove,
            commands::discover_sessions,
            commands::usage_snapshot,
            commands::resolve_claude,
            commands::claude_installed,
            commands::claude_install_status,
            commands::ensure_claude,
            commands::claude_version,
            commands::open_terminal,
            commands::delete_session_transcript,
            commands::company_prepare,
            commands::company_read_file,
            commands::terminal_run,
            commands::terminal_kill,
            commands::speak_text,
            commands::speech_catalog,
            commands::provider_models,
            commands::save_audio,
            commands::app_version,
            commands::update_check,
            commands::update_git_pull,
            commands::update_build_install,
            commands::update_apply,
            commands::app_restart,
        ])
        .run(tauri::generate_context!())
        .expect("Dot Orkestraci başlatılamadı");
}
