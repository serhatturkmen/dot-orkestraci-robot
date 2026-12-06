use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::platform;
use crate::store;

/// Fikir metninden dosya sistemi için güvenli bir kısa ad üretir.
pub fn slugify(text: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in text.chars() {
        let mapped = if ch.is_ascii_alphanumeric() {
            ch.to_ascii_lowercase()
        } else if ch.is_alphabetic() {
            // Türkçe karakterleri ASCII karşılığına indir.
            match ch {
                'ç' | 'Ç' => 'c',
                'ğ' | 'Ğ' => 'g',
                'ı' | 'İ' => 'i',
                'ö' | 'Ö' => 'o',
                'ş' | 'Ş' => 's',
                'ü' | 'Ü' => 'u',
                _ => '-',
            }
        } else {
            '-'
        };
        if mapped == '-' {
            if !out.is_empty() && !last_dash {
                out.push('-');
                last_dash = true;
            }
        } else {
            out.push(mapped);
            last_dash = false;
        }
        if out.chars().count() >= 42 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "yeni-proje".to_string()
    } else {
        trimmed
    }
}

fn unique_dir(root: &Path, slug: &str) -> PathBuf {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let mut candidate = root.join(format!("{slug}-{stamp}"));
    let mut index = 2;
    while candidate.exists() {
        candidate = root.join(format!("{slug}-{stamp}-{index}"));
        index += 1;
    }
    candidate
}

/// Şirket portalı için çalışma klasörünü hazırlar.
///
/// * `base` boşsa `~/DotCompany/` altında `<fikir>-<zaman>` adlı yeni bir
///   proje klasörü açılır.
/// * `base` verilmişse (kullanıcı proje klasörünü seçtiyse) o klasör doğrudan
///   kullanılır; içine ayrıca alt klasör açılmaz.
///
/// Seçilen klasörde `docs/` oluşturulur ve fikir `IDEA.md` dosyasına yazılır.
pub fn prepare(base: &str, idea: &str) -> Result<String, String> {
    let trimmed = base.trim();
    let dir = if trimmed.is_empty() {
        let root = store::home().join("DotCompany");
        fs::create_dir_all(&root)
            .map_err(|err| format!("{} oluşturulamadı: {err}", root.display()))?;
        unique_dir(&root, &slugify(idea))
    } else {
        // Kullanıcının seçtiği klasör projenin kendisidir; slug/zaman ekiyle
        // yeni bir alt klasör üretilmez.
        store::expand(trimmed)
    };

    fs::create_dir_all(dir.join("docs/agents"))
        .map_err(|err| format!("{} oluşturulamadı: {err}", dir.display()))?;

    // Aynı proje klasörü farklı yazımlarla (sondaki `/`, sembolik bağ) iki ayrı
    // portal açmasın diye yolu tek biçime getir.
    let canonical = fs::canonicalize(&dir);
    let dir = canonical.unwrap_or(dir);

    let idea_path = dir.join("IDEA.md");
    let body = format!(
        "# Uygulama Fikri\n\n{}\n\n> Dot Orkestraci şirket portalı tarafından oluşturuldu.\n",
        idea.trim()
    );
    fs::write(&idea_path, body)
        .map_err(|err| format!("{} yazılamadı: {err}", idea_path.display()))?;

    // Her görev sonunda commit atılabilmesi için çalışma klasörünü hazırla.
    init_git(&dir);

    Ok(path_text(&dir))
}

/// Windows'ta `canonicalize` yolun başına `\\?\` ekler. Claude Code ve diğer
/// araçlar bu öneki beklemediği için gösterirken kaldırılır.
fn path_text(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return rest.to_string();
        }
    }
    text
}

/// Klasör bir git deposu değilse başlatır ve ilk commit'i atar.
/// Git yoksa/başarısız olursa sessizce devam eder; şirket akışı bundan etkilenmez.
pub fn init_git(dir: &Path) {
    if dir.join(".git").exists() {
        return;
    }
    let run = |args: &[&str]| {
        let mut cmd = Command::new("git");
        cmd.args(args).current_dir(dir);
        platform::hide_console(&mut cmd);
        cmd.output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    };
    if !run(&["init", "-q"]) {
        return;
    }
    run(&["config", "user.name", "Dot Orkestraci"]);
    run(&["config", "user.email", "dot-orkestraci@localhost"]);
    run(&["add", "-A"]);
    run(&[
        "commit",
        "-q",
        "-m",
        "chore: proje iskeleti ve fikir belgesi",
    ]);
}

/// Çalışma klasöründeki bir belgeyi okur.
///
/// `file` göreli bir yol olmalıdır; klasör dışına çıkan yollar reddedilir.
pub fn read_doc(cwd: &str, file: &str) -> Result<String, String> {
    let root = store::expand(cwd.trim());
    let relative = Path::new(file.trim());
    // Mutlak yol ve `..` bileşenleri klasör dışına çıkabilir; reddet.
    if relative.is_absolute()
        || relative
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err("Belge yolu çalışma klasörünün dışında".into());
    }
    let target = root.join(relative);
    if !target.starts_with(&root) {
        return Err("Belge yolu çalışma klasörünün dışında".into());
    }
    match fs::read_to_string(&target) {
        Ok(text) => Ok(text),
        Err(err) => Err(format!("{} okunamadı: {err}", target.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_turkish_text() {
        assert_eq!(
            slugify("Kafe Sipariş Uygulaması"),
            "kafe-siparis-uygulamasi"
        );
        assert_eq!(slugify("  "), "yeni-proje");
        assert_eq!(slugify("AI/ML paneli!"), "ai-ml-paneli");
    }

    #[test]
    fn read_doc_rejects_escape_and_reads_inside() {
        let root = std::env::temp_dir().join(format!(
            "dot-company-read-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::write(root.join("docs/02-tasks.md"), "### T1 — Deneme").unwrap();
        let cwd = root.to_string_lossy().to_string();
        assert!(read_doc(&cwd, "docs/02-tasks.md").unwrap().contains("T1"));
        assert!(read_doc(&cwd, "../../etc/passwd").is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prepare_creates_workspace_and_idea() {
        let root = std::env::temp_dir().join(format!(
            "dot-company-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let dir = prepare(&root.to_string_lossy(), "Test fikri").expect("workspace");
        let path = PathBuf::from(&dir);
        // Seçilen klasör doğrudan kullanılır; içine alt klasör açılmaz.
        assert_eq!(
            fs::canonicalize(&path).unwrap(),
            fs::canonicalize(&root).unwrap()
        );
        assert!(path.join("docs").is_dir());
        assert!(path.join("docs/agents").is_dir());
        let idea = fs::read_to_string(path.join("IDEA.md")).expect("idea");
        assert!(idea.contains("Test fikri"));
        let _ = fs::remove_dir_all(root);
    }
}
