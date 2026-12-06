//! Platforma özgü küçük yardımcılar.
//!
//! Linux ve Windows'ta süreç başlatma, PATH arama ve kabuk farkları burada
//! toplanır; uygulamanın geri kalanı mümkün olduğunca platformdan bağımsızdır.

use std::process::Command;

/// Windows'ta GUI sürecinden başlatılan konsol uygulamaları için siyah
/// pencerenin açılmasını engeller. Diğer platformlarda hiçbir şey yapmaz.
pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// PATH üzerinde bir çalıştırılabilir dosya arar.
///
/// Windows'ta `PATHEXT` (.CMD, .EXE, …) uzantıları da denenir; npm ile kurulan
/// `claude` aslında `claude.cmd` dosyasıdır.
pub fn which(name: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    let exts = executable_extensions();
    for dir in std::env::split_paths(&path) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in &exts {
            let candidate = if ext.is_empty() {
                dir.join(name)
            } else {
                dir.join(format!("{name}{ext}"))
            };
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().to_string());
            }
        }
    }
    None
}

fn executable_extensions() -> Vec<String> {
    #[cfg(windows)]
    {
        let raw = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        let mut out: Vec<String> = Vec::new();
        // Uzantılı dosyalar önce denenir: npm, `claude` adında bir kabuk
        // betiği de oluşturur; onu doğrudan çalıştırmak Windows'ta mümkün
        // değildir.
        for ext in raw.split(';') {
            let ext = ext.trim();
            if ext.is_empty() {
                continue;
            }
            let lower = ext.to_ascii_lowercase();
            if !out.contains(&lower) {
                out.push(lower);
            }
        }
        out.push(String::new());
        out
    }
    #[cfg(not(windows))]
    {
        vec![String::new()]
    }
}

/// Claude Code'un kurulduğu bilinen klasörleri çocuk süreçlerin `PATH`'ine ekler.
///
/// Resmî kurulum `~/.local/bin`'e yazar; Windows'ta bu klasör genellikle
/// kullanıcı PATH'inde olmaz. Uygulama `claude`'u mutlak yolla çalıştırsa da
/// terminal kartlarında yazılan `claude` komutu da bulunabilsin diye eklenir.
fn with_local_bin(cmd: &mut Command) {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from);
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(home) = home {
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".claude/local"));
    }
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(std::path::PathBuf::from(appdata).join("npm"));
        }
    }
    let current = std::env::var_os("PATH").unwrap_or_default();
    dirs.extend(std::env::split_paths(&current));
    if let Ok(joined) = std::env::join_paths(dirs) {
        cmd.env("PATH", joined);
    }
}

/// Verilen ikiliyi ve argümanları platforma uygun bir `Command`'a çevirir.
///
/// Windows'ta `.cmd`/`.bat` dosyaları `CreateProcess` ile doğrudan
/// çalıştırılamaz; bu yüzden `cmd /C` üzerinden başlatılır.
pub fn command_for(bin: &str, args: &[String]) -> Command {
    #[cfg(windows)]
    {
        if needs_shell(bin) {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("cmd");
            cmd.arg("/C");
            let mut line = String::from("\"");
            line.push_str(&quote_win(bin));
            for arg in args {
                line.push(' ');
                line.push_str(&quote_win(arg));
            }
            line.push('"');
            cmd.raw_arg(line);
            hide_console(&mut cmd);
            with_local_bin(&mut cmd);
            return cmd;
        }
    }

    let mut cmd = Command::new(bin);
    cmd.args(args);
    with_local_bin(&mut cmd);
    cmd
}

#[cfg(windows)]
fn needs_shell(bin: &str) -> bool {
    use std::path::Path;
    match Path::new(bin).extension().and_then(|ext| ext.to_str()) {
        Some(ext) => {
            let ext = ext.to_ascii_lowercase();
            ext == "cmd" || ext == "bat"
        }
        None => true,
    }
}

#[cfg(windows)]
fn quote_win(token: &str) -> String {
    format!("\"{}\"", token.replace('"', "\\\""))
}

/// Bir kabuk komutunu platformun kendi kabuğunda çalıştırır.
///
/// Unix'te `bash -lc`, Windows'ta `cmd /C` kullanılır.
pub fn shell_command(command: &str) -> Command {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.arg("/C").arg(command);
        hide_console(&mut cmd);
        with_local_bin(&mut cmd);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("bash");
        cmd.arg("-lc").arg(command);
        with_local_bin(&mut cmd);
        cmd
    }
}
