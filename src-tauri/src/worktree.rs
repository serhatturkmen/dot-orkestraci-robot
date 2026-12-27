//! Sohbetlere özel git worktree'leri.
//!
//! Aynı depoda çalışan iki oturum birbirinin dosyalarını değiştirmesin diye
//! oturum ayrı bir worktree'de açılabilir. Worktree'ler `~/DotWorktrees/`
//! altında tutulur; bir klasörün uygulamaya ait olup olmadığı kayıt dosyasına
//! değil, bu konuma ve git'in kendi bilgisine bakılarak anlaşılır. Böylece
//! kopyalanan veya yeniden içe aktarılan kartlar da doğru tanınır.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::Serialize;

use crate::company::slugify;
use crate::platform;
use crate::store;

/// Uygulamanın açtığı dalların öneki; yalnızca bu dallar silinebilir.
const BRANCH_PREFIX: &str = "dor/";
/// Arayüze gönderilecek en fazla dosya satırı.
const MAX_FILES: usize = 20;

/// Yeni oturumun açılacağı klasörün git durumu.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    /// Worktree açılabilir mi? (git deposu ve en az bir commit var)
    pub repo: bool,
    pub branch: String,
    /// Commit'lenmemiş (izlenmeyenler dâhil) dosya sayısı.
    pub changed: usize,
    /// İlk [`MAX_FILES`] dosya, `git status` biçiminde.
    pub files: Vec<String>,
    /// Git'in yok saydığı `.env` dosyaları (depo köküne göre).
    pub env_files: Vec<String>,
}

/// Uygulamanın açtığı bir worktree'nin durumu.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    pub path: String,
    pub branch: String,
    pub changed: usize,
    pub files: Vec<String>,
    /// Başka hiçbir dal, etiket veya uzak dalda bulunmayan commit sayısı.
    pub unmerged: usize,
}

/// Worktree'lerin tutulduğu kök klasör.
pub fn root() -> PathBuf {
    store::home().join("DotWorktrees")
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    // Salt okunur sorgular, aynı depoda çalışan oturumun index kilidini almasın;
    // Türkçe dosya adları da kaçışlı değil olduğu gibi gelsin.
    cmd.args(["--no-optional-locks", "-c", "core.quotePath=false"])
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE");
    platform::hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|err| format!("git çalıştırılamadı: {err}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Git'in `/` ayraçlı yolunu platformun biçimine çevirir.
fn native(path: &str) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(path.replace('/', "\\"))
    } else {
        PathBuf::from(path)
    }
}

/// Ortak `.git` klasörü. Worktree silinirken de var olduğu için komutlar
/// buradan çalıştırılır.
fn common_dir(dir: &Path) -> Result<PathBuf, String> {
    git(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .map(|path| native(&path))
}

fn changes(dir: &Path) -> Result<Vec<String>, String> {
    // Kullanıcının `status.showUntrackedFiles=no` ayarı yeni dosyaları gizlemesin.
    let text = git(
        dir,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
    )?;
    Ok(text.lines().map(str::to_string).collect())
}

fn first_files(all: &[String]) -> Vec<String> {
    all.iter().take(MAX_FILES).cloned().collect()
}

/// Detached HEAD durumunda boş döner.
fn branch_of(dir: &Path) -> String {
    git(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default()
}

pub fn git_status(cwd: &str) -> GitStatus {
    let dir = store::expand(cwd);
    // Commit'i olmayan depoda worktree açılamaz; git yoksa da soru sorulmaz.
    if !dir.is_dir() || git(&dir, &["rev-parse", "--verify", "HEAD"]).is_err() {
        return GitStatus::default();
    }
    match changes(&dir) {
        Ok(all) => GitStatus {
            repo: true,
            branch: branch_of(&dir),
            changed: all.len(),
            files: first_files(&all),
            // Okunamazsa yalnızca kopyalama seçeneği sunulmaz.
            env_files: env_files(&dir).unwrap_or_default(),
        },
        Err(_) => GitStatus::default(),
    }
}

/// Git'in yok saydığı `.env` ve `.env.*` dosyalarını bulur.
///
/// `--directory` tümüyle yok sayılan klasörleri (ör. `node_modules`) tek
/// satırda verir; içleri gezilmediği için büyük projelerde de hızlıdır.
fn env_files(dir: &Path) -> Result<Vec<String>, String> {
    let top = native(&git(dir, &["rev-parse", "--show-toplevel"])?);
    let text = git(
        &top,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ],
    )?;
    Ok(text
        .split('\0')
        .filter(|path| {
            let name = path.rsplit('/').next().unwrap_or_default();
            (name == ".env" || name.starts_with(".env."))
                // Sembolik bağlar ve klasörler kopyalanmaz.
                && fs::symlink_metadata(top.join(native(path))).is_ok_and(|meta| meta.is_file())
        })
        .map(str::to_string)
        .collect())
}

/// `.env` dosyalarını aynı göreli konuma kopyalar; var olanın üzerine yazmaz.
fn copy_env(from: &Path, to: &Path) -> Result<(), String> {
    let top = native(&git(from, &["rev-parse", "--show-toplevel"])?);
    for file in env_files(from)? {
        let target = to.join(native(&file));
        if target.exists() {
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|err| format!("{file} kopyalanamadı: {err}"))?;
        }
        fs::copy(top.join(native(&file)), &target)
            .map_err(|err| format!("{file} kopyalanamadı: {err}"))?;
    }
    Ok(())
}

/// `cwd` deposunun son commit'inden yeni bir worktree ve dal açar.
///
/// Dönen yol, oturumun çalışma klasörüdür: `cwd` deponun bir alt klasörüyse
/// worktree içindeki aynı alt klasör verilir. `with_env` verilirse git'in yok
/// saydığı `.env` dosyaları da kopyalanır.
pub fn create(cwd: &str, name: &str, with_env: bool) -> Result<String, String> {
    create_in(&root(), cwd, name, with_env)
}

fn create_in(root: &Path, cwd: &str, name: &str, with_env: bool) -> Result<String, String> {
    let dir = store::expand(cwd);
    let common = common_dir(&dir)?;
    let prefix = git(&dir, &["rev-parse", "--show-prefix"])?;

    // `/proje/.git` → `proje`; çıplak depoda klasörün kendi adı kullanılır.
    let named = if common.file_name().is_some_and(|part| part == ".git") {
        common.parent().unwrap_or(&common)
    } else {
        &common
    };
    let repo = slugify(&named.file_name().unwrap_or_default().to_string_lossy());

    let short: String = slugify(name).chars().take(24).collect();
    let unique: String = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let slug = format!("{}-{unique}", short.trim_matches('-'));

    let parent = root.join(repo);
    fs::create_dir_all(&parent)
        .map_err(|err| format!("{} oluşturulamadı: {err}", parent.display()))?;
    let path = parent.join(&slug);
    let branch = format!("{BRANCH_PREFIX}{slug}");
    git(
        &dir,
        &[
            "worktree",
            "add",
            "-b",
            &branch,
            "--",
            &path.to_string_lossy(),
            "HEAD",
        ],
    )?;

    if with_env {
        if let Err(err) = copy_env(&dir, &path) {
            // Yarım kalan worktree bırakma; kullanıcı yeniden deneyebilsin.
            let text = path.to_string_lossy().to_string();
            let _ = git(&dir, &["worktree", "remove", "--force", "--", &text]);
            let _ = git(&dir, &["branch", "-D", "--", &branch]);
            return Err(err);
        }
    }

    // Alt klasör henüz commit'lenmemişse worktree'de bulunmaz; köke dön.
    let sub = path.join(native(&prefix));
    let work = if !prefix.is_empty() && sub.is_dir() {
        sub
    } else {
        path
    };
    Ok(work
        .to_string_lossy()
        .trim_end_matches(['/', '\\'])
        .to_string())
}

/// `cwd` uygulamanın açtığı bir worktree içindeyse kökünü döndürür.
fn managed_top(root: &Path, cwd: &str) -> Option<PathBuf> {
    let dir = store::expand(cwd);
    if !dir.is_dir() {
        return None;
    }
    let real = fs::canonicalize(&dir).ok()?;
    if !real.starts_with(fs::canonicalize(root).ok()?) {
        return None;
    }
    let top = native(&git(&dir, &["rev-parse", "--show-toplevel"]).ok()?);
    let own = git(&dir, &["rev-parse", "--path-format=absolute", "--git-dir"]).ok()?;
    // Ana çalışma klasöründe iki yol aynıdır; o asla silinmez.
    (native(&own) != common_dir(&dir).ok()?).then_some(top)
}

/// Worktree'nin kendi dalı dışında hiçbir yerden erişilemeyen commit'ler.
fn unmerged(top: &Path, branch: &str) -> Result<usize, String> {
    let exclude = format!("--exclude={branch}");
    let mut args = vec!["rev-list", "--count", "HEAD", "--not"];
    if !branch.is_empty() {
        args.push(&exclude);
    }
    args.extend(["--branches", "--tags", "--remotes"]);
    git(top, &args)?
        .parse()
        .map_err(|err| format!("commit sayısı okunamadı: {err}"))
}

/// Klasör uygulamanın açtığı bir worktree değilse `None` döner.
pub fn status(cwd: &str) -> Result<Option<WorktreeStatus>, String> {
    status_in(&root(), cwd)
}

fn status_in(root: &Path, cwd: &str) -> Result<Option<WorktreeStatus>, String> {
    let Some(top) = managed_top(root, cwd) else {
        return Ok(None);
    };
    let all = changes(&top)?;
    let branch = branch_of(&top);
    Ok(Some(WorktreeStatus {
        path: top.to_string_lossy().to_string(),
        unmerged: unmerged(&top, &branch)?,
        branch,
        changed: all.len(),
        files: first_files(&all),
    }))
}

/// Klasörün başka bir süreç tarafından kullanılmadığını doğrular.
///
/// Windows'ta kullanımdaki klasör silinirken işlem yarıda kalıp dosyaların bir
/// kısmını yok edebilir. Yeniden adlandırma ya tümüyle olur ya hiç olmaz; bu
/// yüzden silmeden önce onunla denenir. Yeni durdurulan sürecin kapanması
/// için kısa süre beklenir.
fn ensure_free(top: &Path) -> Result<(), String> {
    let mut probe = top.as_os_str().to_os_string();
    probe.push(".siliniyor");
    let probe = PathBuf::from(probe);
    for attempt in 0..10 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(200));
        }
        if fs::rename(top, &probe).is_ok() {
            return fs::rename(&probe, top).map_err(|err| {
                format!(
                    "{} eski adına döndürülemedi ({}): {err}",
                    top.display(),
                    probe.display()
                )
            });
        }
    }
    Err("Worktree klasörü başka bir program tarafından kullanılıyor. Klasörü kullanan programları kapatıp yeniden dene.".into())
}

/// Worktree'yi siler.
///
/// `force` yalnızca kullanıcı commit'lenmemiş değişiklikleri görüp onayladıysa
/// verilir; verilmezse değişiklik varken silme reddedilir. Commit'ler hiçbir
/// durumda kaybolmaz: başka yerde bulunmayan commit varsa dal korunur.
pub fn remove(cwd: &str, force: bool) -> Result<(), String> {
    remove_in(&root(), cwd, force)
}

fn remove_in(root: &Path, cwd: &str, force: bool) -> Result<(), String> {
    let top = managed_top(root, cwd)
        .ok_or("Klasör, uygulamanın oluşturduğu bir worktree değil; silinmedi.")?;
    let common = common_dir(&top)?;
    let branch = branch_of(&top);
    let kept = unmerged(&top, &branch)?;
    if branch.is_empty() && kept > 0 {
        return Err("Worktree'de hiçbir dala bağlı olmayan commit var. Kaybolmaması için önce bir dal oluştur.".into());
    }
    if !force && !changes(&top)?.is_empty() {
        return Err(
            "Worktree'de yeni değişiklikler var; silinmedi. Pencereyi kapatıp yeniden dene.".into(),
        );
    }
    ensure_free(&top)?;

    let path = top.to_string_lossy().to_string();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", path.as_str()]);
    git(&common, &args)?;

    if branch.starts_with(BRANCH_PREFIX) && kept == 0 {
        // Dal silinemese de worktree gitmiştir; artakalan dal zararsızdır.
        let _ = git(&common, &["branch", "-D", "--", &branch]);
    }
    // Depoya ait son worktree ise boş kalan üst klasörü de temizle.
    if let Some(parent) = top.parent() {
        let _ = fs::remove_dir(parent);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gerçek bir git deposu ve worktree kökü; test bitince silinir.
    struct Repo {
        base: PathBuf,
        dir: PathBuf,
        root: PathBuf,
    }

    impl Repo {
        fn new() -> Self {
            let base =
                std::env::temp_dir().join(format!("dot-wt-{}", uuid::Uuid::new_v4().simple()));
            let repo = Self {
                dir: base.join("Örnek Proje"),
                root: base.join("worktrees"),
                base,
            };
            fs::create_dir_all(repo.dir.join("web")).unwrap();
            repo.git(&["init", "-q", "-b", "master"]);
            repo.git(&["config", "user.name", "Test"]);
            repo.git(&["config", "user.email", "test@localhost"]);
            repo.git(&["config", "commit.gpgsign", "false"]);
            fs::write(repo.dir.join("a.txt"), "bir").unwrap();
            fs::write(repo.dir.join("web/b.txt"), "iki").unwrap();
            repo.git(&["add", "-A"]);
            repo.git(&["commit", "-q", "-m", "ilk"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            git(&self.dir, args).unwrap()
        }

        fn cwd(&self) -> String {
            self.dir.to_string_lossy().to_string()
        }

        fn create(&self) -> String {
            create_in(&self.root, &self.cwd(), "Giriş ekranı", false).unwrap()
        }

        fn status(&self, cwd: &str) -> WorktreeStatus {
            status_in(&self.root, cwd).unwrap().expect("worktree")
        }

        fn commit_in(&self, cwd: &str) {
            let dir = Path::new(cwd);
            fs::write(dir.join("yeni.txt"), "x").unwrap();
            git(dir, &["add", "-A"]).unwrap();
            git(dir, &["commit", "-q", "-m", "is"]).unwrap();
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn git_status_counts_uncommitted_and_untracked() {
        let repo = Repo::new();
        let clean = git_status(&repo.cwd());
        assert!(clean.repo);
        assert_eq!((clean.changed, clean.branch.as_str()), (0, "master"));

        fs::write(repo.dir.join("a.txt"), "değişti").unwrap();
        fs::write(repo.dir.join("çğş.txt"), "yeni").unwrap();
        let dirty = git_status(&repo.cwd());
        assert_eq!(dirty.changed, 2);
        assert!(dirty.files.iter().any(|line| line.contains("çğş.txt")));
    }

    #[test]
    fn git_status_ignores_non_repo_and_empty_repo() {
        let repo = Repo::new();
        let plain = repo.base.join("duz");
        fs::create_dir_all(&plain).unwrap();
        assert!(!git_status(&plain.to_string_lossy()).repo);
        git(&plain, &["init", "-q"]).unwrap();
        fs::write(plain.join("x"), "x").unwrap();
        assert!(!git_status(&plain.to_string_lossy()).repo);
        assert!(!git_status("").repo);
    }

    #[test]
    fn create_isolates_changes_from_main_folder() {
        let repo = Repo::new();
        fs::write(repo.dir.join("a.txt"), "commitlenmemis").unwrap();
        let cwd = repo.create();
        // Yeni klasör son commit'ten başlar; ana klasördeki değişiklik durur.
        assert_eq!(
            fs::read_to_string(Path::new(&cwd).join("a.txt")).unwrap(),
            "bir"
        );
        fs::write(Path::new(&cwd).join("a.txt"), "worktree").unwrap();
        assert_eq!(
            fs::read_to_string(repo.dir.join("a.txt")).unwrap(),
            "commitlenmemis"
        );
        let status = repo.status(&cwd);
        assert_eq!((status.changed, status.unmerged), (1, 0));
        assert!(status.branch.starts_with("dor/giris-ekrani-"));
    }

    #[test]
    fn create_keeps_subfolder_and_same_name_does_not_collide() {
        let repo = Repo::new();
        let sub = repo.dir.join("web").to_string_lossy().to_string();
        let first = create_in(&repo.root, &sub, "aynı", false).unwrap();
        let second = create_in(&repo.root, &sub, "aynı", false).unwrap();
        assert_ne!(first, second);
        assert!(Path::new(&first).join("b.txt").is_file());
        // Alt klasörden sorulsa da worktree'nin tamamı incelenir.
        fs::write(Path::new(&first).join("../kok.txt"), "x").unwrap();
        assert_eq!(repo.status(&first).changed, 1);
        remove_in(&repo.root, &first, true).unwrap();
        assert!(status_in(&repo.root, &first).unwrap().is_none());
    }

    #[test]
    fn env_files_are_copied_only_when_requested() {
        let repo = Repo::new();
        fs::write(
            repo.dir.join(".gitignore"),
            ".env*\n!.env.example\nnode_modules/\n",
        )
        .unwrap();
        fs::write(repo.dir.join(".env.example"), "ornek").unwrap();
        repo.git(&["add", "-A"]);
        repo.git(&["commit", "-q", "-m", "ignore"]);
        fs::create_dir_all(repo.dir.join("node_modules/x")).unwrap();
        for file in [".env", "web/.env.local", "node_modules/x/.env", ".envrc"] {
            fs::write(repo.dir.join(file), file).unwrap();
        }
        // Alt klasörden sorulsa da deponun tamamına bakılır.
        let sub = repo.dir.join("web").to_string_lossy().to_string();
        let mut found = git_status(&sub).env_files;
        found.sort();
        assert_eq!(found, [".env", "web/.env.local"]);

        let without = PathBuf::from(repo.create());
        assert!(!without.join(".env").exists());

        let cwd = create_in(&repo.root, &repo.cwd(), "env", true).unwrap();
        let with = Path::new(&cwd);
        assert_eq!(fs::read_to_string(with.join(".env")).unwrap(), ".env");
        assert!(with.join("web/.env.local").is_file());
        assert!(!with.join("node_modules").exists());
        // Yok sayılan kopya, worktree'yi değişmiş göstermez.
        assert_eq!(repo.status(&cwd).changed, 0);
        remove_in(&repo.root, &cwd, false).unwrap();
        assert!(repo.dir.join(".env").is_file());
    }

    #[test]
    fn remove_refuses_dirty_without_force() {
        let repo = Repo::new();
        let cwd = repo.create();
        let file = Path::new(&cwd).join("yeni.txt");
        fs::write(&file, "kaybolmasın").unwrap();
        assert!(remove_in(&repo.root, &cwd, false).is_err());
        assert!(file.is_file());
        remove_in(&repo.root, &cwd, true).unwrap();
        assert!(!Path::new(&cwd).exists());
        assert_eq!(repo.git(&["branch", "--list", "dor/*"]), "");
    }

    #[test]
    fn remove_keeps_branch_with_unmerged_commits() {
        let repo = Repo::new();
        let cwd = repo.create();
        repo.commit_in(&cwd);
        let status = repo.status(&cwd);
        assert_eq!((status.changed, status.unmerged), (0, 1));
        remove_in(&repo.root, &cwd, false).unwrap();
        assert!(!Path::new(&cwd).exists());
        assert!(repo
            .git(&["branch", "--list", "dor/*"])
            .contains(&status.branch));
    }

    #[test]
    fn remove_deletes_branch_after_merge() {
        let repo = Repo::new();
        let cwd = repo.create();
        repo.commit_in(&cwd);
        let branch = repo.status(&cwd).branch;
        repo.git(&["merge", "-q", &branch]);
        assert_eq!(repo.status(&cwd).unmerged, 0);
        remove_in(&repo.root, &cwd, false).unwrap();
        assert_eq!(repo.git(&["branch", "--list", "dor/*"]), "");
    }

    #[test]
    fn remove_refuses_detached_commits() {
        let repo = Repo::new();
        let cwd = repo.create();
        git(Path::new(&cwd), &["checkout", "-q", "--detach"]).unwrap();
        repo.commit_in(&cwd);
        assert!(remove_in(&repo.root, &cwd, true).is_err());
        assert!(Path::new(&cwd).is_dir());
    }

    #[test]
    fn remove_never_touches_unmanaged_folders() {
        let repo = Repo::new();
        repo.create();
        // Ana klasör ve kullanıcının kendi worktree'si uygulamaya ait değildir.
        let own = repo.base.join("kendi");
        repo.git(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "kendi",
            &own.to_string_lossy(),
        ]);
        for cwd in [repo.cwd(), own.to_string_lossy().to_string()] {
            assert!(status_in(&repo.root, &cwd).unwrap().is_none());
            assert!(remove_in(&repo.root, &cwd, true).is_err());
            assert!(Path::new(&cwd).is_dir());
        }
        // Kökün altında olsa bile bağımsız bir depo silinmez.
        let inner = repo.root.join("bagimsiz");
        fs::create_dir_all(&inner).unwrap();
        git(&inner, &["init", "-q"]).unwrap();
        assert!(remove_in(&repo.root, &inner.to_string_lossy(), true).is_err());
        assert!(inner.is_dir());
    }

    #[cfg(windows)]
    #[test]
    fn remove_leaves_files_intact_while_folder_in_use() {
        let repo = Repo::new();
        let cwd = repo.create();
        let mut child = Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .current_dir(&cwd)
            .spawn()
            .unwrap();
        let result = remove_in(&repo.root, &cwd, true);
        let intact = Path::new(&cwd).join("a.txt").is_file();
        let _ = child.kill();
        let _ = child.wait();
        assert!(result.is_err() && intact);
        remove_in(&repo.root, &cwd, true).unwrap();
    }
}
