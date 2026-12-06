use std::fs;
use std::path::{Path, PathBuf};

use crate::model::Persisted;
use crate::secrets;

/// Kullanıcının ana klasörünü döndürür.
///
/// Windows'ta `HOME` (Git Bash gibi araçlardan) Unix biçiminde olabilir; bu
/// yüzden önce `USERPROFILE`, sonra `HOMEDRIVE`+`HOMEPATH` denenir.
pub fn home() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            if !profile.trim().is_empty() {
                return PathBuf::from(profile);
            }
        }
        if let (Ok(drive), Ok(path)) = (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
            if !drive.trim().is_empty() || !path.trim().is_empty() {
                return PathBuf::from(format!("{drive}{path}"));
            }
        }
    }
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("/"))
}

/// `~`, `$VAR` ve (Windows'ta) `%VAR%` içeren yolları genişletir.
pub fn expand(path: &str) -> PathBuf {
    let p = path.trim();
    if p.is_empty() {
        return PathBuf::new();
    }
    if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        return home().join(rest);
    }
    if p == "~" {
        return home();
    }
    let has_vars = p.contains('$') || (cfg!(windows) && p.contains('%'));
    if !has_vars {
        return PathBuf::from(p);
    }

    let mut out = p.to_string();
    // Uzun adlar önce değiştirilsin: `$HOME` yerine `$HOMEDRIVE` gibi bir
    // değişkenin erken eşleşmesi yolu bozabilir.
    let mut vars: Vec<(String, String)> = std::env::vars().collect();
    vars.sort_by_key(|(key, _)| std::cmp::Reverse(key.len()));
    for (key, value) in vars {
        out = out.replace(&format!("${{{}}}", key), &value);
        out = out.replace(&format!("${}", key), &value);
        if cfg!(windows) {
            out = out.replace(&format!("%{}%", key), &value);
        }
    }
    PathBuf::from(out)
}

/// Uygulama durumunun tutulduğu klasör.
///
/// Linux'ta `$XDG_CONFIG_HOME/dot-orkestraci` (varsayılan `~/.config/…`),
/// Windows'ta `%APPDATA%\dot-orkestraci` kullanılır.
pub fn config_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("DOT_ORKESTRACI_CONFIG") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            if !appdata.trim().is_empty() {
                return PathBuf::from(appdata).join("dot-orkestraci");
            }
        }
    }
    let base = std::env::var("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home().join(".config"));
    base.join("dot-orkestraci")
}

pub fn state_path() -> PathBuf {
    config_dir().join("state.json")
}

/// Durum dosyasının son yedeği.
///
/// Güncelleme/kurulum sırasında `state.json` herhangi bir nedenle kaybolursa
/// (yarıda kalan kurulum, beklenmeyen sonlandırma) ayarlar ve kartlar bu
/// dosyadan geri getirilir.
pub fn backup_path() -> PathBuf {
    config_dir().join("state.json.bak")
}

/// Mevcut durumu yedekler; durum dosyası yoksa hiçbir şey yapmaz.
pub fn backup_state() -> Option<PathBuf> {
    let path = state_path();
    if !path.is_file() {
        return None;
    }
    let backup = backup_path();
    if let Some(parent) = backup.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::copy(&path, &backup).ok().map(|_| backup)
}

/// Durum dosyası yoksa son yedekten geri yükler.
///
/// Dönüş değeri geri yükleme yapıldıysa `true` olur.
pub fn restore_backup_if_missing() -> bool {
    let path = state_path();
    if path.is_file() {
        return false;
    }
    let backup = backup_path();
    if !backup.is_file() {
        return false;
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::copy(&backup, &path).is_ok()
}

pub fn load() -> Persisted {
    let mut state = match fs::read_to_string(state_path()) {
        Ok(text) => serde_json::from_str::<Persisted>(&text).unwrap_or_default(),
        Err(_) => Persisted::default(),
    };
    secrets::fill_from_store(&mut state, &secrets::OsKeyring);
    state
}

pub fn save(state: &Persisted) -> Result<(), String> {
    let path = state_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Belirteçler parola deposuna yazılır; depo yoksa dosyada kalır.
    let disk = secrets::strip_for_disk(state, &secrets::OsKeyring);
    let text = serde_json::to_string_pretty(&disk).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    // Parola deposu yoksa belirteçler dosyada kalabilir; dosyayı yalnızca sahibine aç.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    // Her başarılı kayıtta güncel bir yedek tut; güncelleme sonrası
    // veri kaybı riskini sıfıra indirir.
    let _ = backup_state();
    Ok(())
}

pub fn is_dir(path: &str) -> bool {
    !path.is_empty() && Path::new(path).is_dir()
}
