//! Gizli ayarların (API belirteçleri) işletim sisteminin parola deposunda
//! saklanması.
//!
//! Windows'ta Credential Manager, macOS'ta Keychain, Linux'ta Secret Service
//! (GNOME Keyring / KWallet) kullanılır. Bellekteki `Settings` yapısı
//! belirteçleri olduğu gibi taşır; böylece süreç başlatma, kullanım ve
//! seslendirme kodu değişmeden çalışır. Yalnızca diske yazarken belirteçler
//! `state.json`'dan ayıklanıp parola deposuna yazılır, okurken geri doldurulur.
//!
//! Parola deposu kullanılamıyorsa (ör. Secret Service çalışmayan bir Linux
//! oturumu) belirteç eskisi gibi `state.json` içinde kalır; böylece hiçbir
//! kurulumda belirteç kaybolmaz.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::model::Persisted;

/// Parola deposundaki kayıtların hizmet adı.
const SERVICE: &str = "dev.dot.orkestraci";

/// `env_extra` içinde gizli kabul edilen değişkenler.
const SECRET_ENV_KEYS: &[&str] = &["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];

/// `update_git_token` alanının parola deposundaki adı.
const GIT_TOKEN_KEY: &str = "update_git_token";

/// Gizli değerlerin yazıldığı/okunduğu depo. Testlerde bellek içi bir
/// uygulamayla değiştirilir.
pub trait SecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

/// İşletim sisteminin parola deposu.
pub struct OsKeyring;

impl OsKeyring {
    fn entry(key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&service_name(), key).map_err(|e| e.to_string())
    }
}

/// `DOT_ORKESTRACI_CONFIG` ile ayrı bir ayar klasörü kullanan kurulumlar
/// (test, ikinci profil) kendi kayıtlarını kullanır; aksi hâlde belirteci
/// boş olan bir profil kaydederken diğerinin belirtecini silebilirdi.
fn service_name() -> String {
    match std::env::var("DOT_ORKESTRACI_CONFIG") {
        Ok(custom) if !custom.trim().is_empty() => format!("{SERVICE}:{}", custom.trim()),
        _ => SERVICE.to_string(),
    }
}

impl SecretStore for OsKeyring {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        match Self::entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        Self::entry(key)?
            .set_password(value)
            .map_err(|e| e.to_string())
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Son başarılı yazımda depoya giden değerler. Arayüz durumu sık kaydettiği
/// için (kart sürükleme vb.) değişmeyen belirteçler depoya tekrar yazılmaz.
static WRITTEN: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

fn secret_keys() -> impl Iterator<Item = &'static str> {
    SECRET_ENV_KEYS.iter().copied().chain([GIT_TOKEN_KEY])
}

fn read_value(state: &Persisted, key: &str) -> String {
    if key == GIT_TOKEN_KEY {
        state.settings.update_git_token.clone()
    } else {
        state
            .settings
            .env_extra
            .get(key)
            .cloned()
            .unwrap_or_default()
    }
}

fn clear_value(state: &mut Persisted, key: &str) {
    if key == GIT_TOKEN_KEY {
        state.settings.update_git_token.clear();
    } else {
        state.settings.env_extra.remove(key);
    }
}

fn write_value(state: &mut Persisted, key: &str, value: String) {
    if key == GIT_TOKEN_KEY {
        state.settings.update_git_token = value;
    } else {
        state.settings.env_extra.insert(key.to_string(), value);
    }
}

/// Diske yazılacak kopyayı hazırlar: depoya yazılabilen belirteçler
/// kopyadan çıkarılır, yazılamayanlar dosyada kalır.
pub fn strip_for_disk(state: &Persisted, store: &dyn SecretStore) -> Persisted {
    let mut out = state.clone();
    let mut written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    let cache = written.get_or_insert_with(HashMap::new);
    for key in secret_keys() {
        let value = read_value(state, key);
        let unchanged = cache.get(key).is_some_and(|prev| *prev == value);
        let stored = if unchanged {
            true
        } else if value.trim().is_empty() {
            store.delete(key).is_ok()
        } else {
            store.set(key, &value).is_ok()
        };
        if stored {
            cache.insert(key.to_string(), value);
            clear_value(&mut out, key);
        } else {
            cache.remove(key);
        }
    }
    out
}

/// Diskten okunan duruma depodaki belirteçleri doldurur. Dosyada zaten
/// bir değer varsa (eski kurulum veya depo kullanılamadığında) o kullanılır;
/// bir sonraki kayıtta depoya taşınır.
pub fn fill_from_store(state: &mut Persisted, store: &dyn SecretStore) {
    for key in secret_keys() {
        if !read_value(state, key).is_empty() {
            continue;
        }
        if let Ok(Some(value)) = store.get(key) {
            if !value.is_empty() {
                write_value(state, key, value);
            }
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::cell::RefCell;

    /// Bellek içi depo; `fail` açıksa her işlem hata döndürür.
    #[derive(Default)]
    pub struct MemoryStore {
        pub items: RefCell<HashMap<String, String>>,
        pub fail: bool,
        pub writes: RefCell<u32>,
    }

    impl SecretStore for MemoryStore {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            if self.fail {
                return Err("depo yok".into());
            }
            Ok(self.items.borrow().get(key).cloned())
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            if self.fail {
                return Err("depo yok".into());
            }
            *self.writes.borrow_mut() += 1;
            self.items
                .borrow_mut()
                .insert(key.to_string(), value.to_string());
            Ok(())
        }
        fn delete(&self, key: &str) -> Result<(), String> {
            if self.fail {
                return Err("depo yok".into());
            }
            self.items.borrow_mut().remove(key);
            Ok(())
        }
    }

    /// `WRITTEN` önbelleği süreç geneli olduğundan testler sırayla çalışmalı.
    static LOCK: Mutex<()> = Mutex::new(());

    fn reset() -> std::sync::MutexGuard<'static, ()> {
        let guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        *WRITTEN.lock().unwrap() = None;
        guard
    }

    fn state_with_tokens() -> Persisted {
        let mut state = Persisted::default();
        let env = &mut state.settings.env_extra;
        env.insert("ANTHROPIC_AUTH_TOKEN".into(), "sk-gizli".into());
        env.insert("ANTHROPIC_BASE_URL".into(), "https://ornek".into());
        state.settings.update_git_token = "ghp_gizli".into();
        state
    }

    #[test]
    fn secrets_move_to_store_and_leave_disk_copy() {
        let _guard = reset();
        let store = MemoryStore::default();
        let state = state_with_tokens();

        let disk = strip_for_disk(&state, &store);

        assert!(!disk.settings.env_extra.contains_key("ANTHROPIC_AUTH_TOKEN"));
        assert!(disk.settings.update_git_token.is_empty());
        assert_eq!(
            disk.settings.env_extra.get("ANTHROPIC_BASE_URL").unwrap(),
            "https://ornek",
            "gizli olmayan değişkenler dosyada kalmalı"
        );
        let json = serde_json::to_string(&disk).unwrap();
        assert!(!json.contains("sk-gizli") && !json.contains("ghp_gizli"));
        assert_eq!(store.items.borrow()["ANTHROPIC_AUTH_TOKEN"], "sk-gizli");
        assert_eq!(store.items.borrow()[GIT_TOKEN_KEY], "ghp_gizli");
    }

    #[test]
    fn round_trip_restores_tokens() {
        let _guard = reset();
        let store = MemoryStore::default();
        let state = state_with_tokens();

        let mut loaded = strip_for_disk(&state, &store);
        fill_from_store(&mut loaded, &store);

        assert_eq!(
            loaded
                .settings
                .env_extra
                .get("ANTHROPIC_AUTH_TOKEN")
                .unwrap(),
            "sk-gizli"
        );
        assert_eq!(loaded.settings.update_git_token, "ghp_gizli");
    }

    #[test]
    fn unavailable_store_keeps_tokens_on_disk() {
        let _guard = reset();
        let store = MemoryStore {
            fail: true,
            ..Default::default()
        };
        let state = state_with_tokens();

        let disk = strip_for_disk(&state, &store);

        assert_eq!(
            disk.settings.env_extra.get("ANTHROPIC_AUTH_TOKEN").unwrap(),
            "sk-gizli"
        );
        assert_eq!(disk.settings.update_git_token, "ghp_gizli");
    }

    #[test]
    fn unchanged_tokens_are_not_rewritten() {
        let _guard = reset();
        let store = MemoryStore::default();
        let state = state_with_tokens();

        strip_for_disk(&state, &store);
        let first = *store.writes.borrow();
        strip_for_disk(&state, &store);

        assert_eq!(*store.writes.borrow(), first);
    }

    #[test]
    fn cleared_token_is_deleted_from_store() {
        let _guard = reset();
        let store = MemoryStore::default();
        let mut state = state_with_tokens();
        strip_for_disk(&state, &store);

        state.settings.env_extra.remove("ANTHROPIC_AUTH_TOKEN");
        strip_for_disk(&state, &store);

        assert!(!store.items.borrow().contains_key("ANTHROPIC_AUTH_TOKEN"));
        let mut loaded = strip_for_disk(&state, &store);
        fill_from_store(&mut loaded, &store);
        assert!(!loaded
            .settings
            .env_extra
            .contains_key("ANTHROPIC_AUTH_TOKEN"));
    }

    #[test]
    fn legacy_plaintext_token_wins_over_store() {
        let _guard = reset();
        let store = MemoryStore::default();
        store
            .items
            .borrow_mut()
            .insert("ANTHROPIC_AUTH_TOKEN".into(), "eski".into());
        let mut state = state_with_tokens();

        fill_from_store(&mut state, &store);

        assert_eq!(
            state
                .settings
                .env_extra
                .get("ANTHROPIC_AUTH_TOKEN")
                .unwrap(),
            "sk-gizli"
        );
    }

    /// Gerçek işletim sistemi deposuyla yazma/okuma/silme. Masaüstü oturumu
    /// gerektirdiği için CI'da atlanır: `cargo test -- --ignored os_keyring`.
    #[test]
    #[ignore]
    fn os_keyring_round_trip() {
        let key = "test_os_keyring_round_trip";
        let store = OsKeyring;
        store.set(key, "deger-123").expect("yazma");
        assert_eq!(store.get(key).expect("okuma").as_deref(), Some("deger-123"));
        store.delete(key).expect("silme");
        assert_eq!(store.get(key).expect("okuma"), None);
        store
            .delete(key)
            .expect("olmayan kaydı silmek hata vermemeli");
    }
}
