//! Windows'ta çalışan süreçlerin komut satırlarını okur.
//!
//! Linux'taki `/proc/<pid>/cmdline` taramasının karşılığıdır: terminalde
//! sürdürülen `claude --resume <oturum>` süreçlerini bulmak için kullanılır.
//! Arayüz bunu birkaç saniyede bir yokladığı için PowerShell/WMI başlatmak
//! yerine doğrudan Win32 API'leri kullanılır; pencere açılmaz ve tarama
//! birkaç milisaniye sürer.
//!
//! Yalnızca aynı kullanıcıya ait süreçlerin komut satırı okunabilir
//! (`PROCESS_QUERY_LIMITED_INFORMATION`); erişilemeyen süreçler atlanır.

use std::ffi::c_void;

use windows_sys::Wdk::System::Threading::{
    NtQueryInformationProcess, ProcessCommandLineInformation,
};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, UNICODE_STRING};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

/// Kapsam dışına çıkınca tutamacı kapatır.
struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: tutamaç geçerli bir Win32 tutamacıdır ve yalnızca bir kez kapatılır.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// Sistemdeki süreç kimliklerini listeler.
fn process_ids() -> Vec<u32> {
    let mut ids = Vec::new();
    // SAFETY: bayraklar geçerli; dönen tutamaç `Handle` ile kapatılır.
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
        return ids;
    }
    let snapshot = Handle(snapshot);
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: `entry.dwSize` doğru ayarlandı; tutamaç açık bir anlık görüntüdür.
    let mut ok = unsafe { Process32FirstW(snapshot.0, &mut entry) } != 0;
    while ok {
        ids.push(entry.th32ProcessID);
        // SAFETY: yukarıdakiyle aynı.
        ok = unsafe { Process32NextW(snapshot.0, &mut entry) } != 0;
    }
    ids
}

/// Bir sürecin komut satırını okur; erişim yoksa `None` döner.
fn command_line(pid: u32) -> Option<String> {
    if pid == 0 || pid == 4 {
        return None; // Boşta ve System süreçleri
    }
    // SAFETY: yalnızca sorgu izniyle açılır; tutamaç `Handle` ile kapatılır.
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if raw.is_null() {
        return None;
    }
    let process = Handle(raw);

    // İlk çağrı gereken arabellek boyutunu döndürür.
    let mut needed: u32 = 0;
    // SAFETY: boş arabellekle yalnızca boyut sorgulanır.
    unsafe {
        NtQueryInformationProcess(
            process.0,
            ProcessCommandLineInformation,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
    }
    if (needed as usize) < std::mem::size_of::<UNICODE_STRING>() {
        return None;
    }
    // `UNICODE_STRING` hizalaması için `u64` dizisi kullanılır.
    let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
    // SAFETY: arabellek en az `needed` bayt uzunluğunda ve 8 bayt hizalı.
    let status = unsafe {
        NtQueryInformationProcess(
            process.0,
            ProcessCommandLineInformation,
            buffer.as_mut_ptr() as *mut c_void,
            (buffer.len() * 8) as u32,
            &mut needed,
        )
    };
    if status < 0 {
        return None;
    }
    // SAFETY: başarılı çağrıda arabelleğin başında bir `UNICODE_STRING`
    // bulunur; `Buffer` aynı arabelleğin içini gösterir ve `Length` bayt uzunluğundadır.
    unsafe {
        let text = &*(buffer.as_ptr() as *const UNICODE_STRING);
        if text.Buffer.is_null() || text.Length == 0 {
            return None;
        }
        let chars = std::slice::from_raw_parts(text.Buffer, (text.Length / 2) as usize);
        Some(String::from_utf16_lossy(chars))
    }
}

/// Erişilebilen tüm süreçlerin komut satırlarını döndürür.
pub fn command_lines() -> Vec<String> {
    process_ids().into_iter().filter_map(command_line).collect()
}

/// Windows komut satırını kaba biçimde argümanlara böler. Yalnızca oturum
/// kimliği (UUID) ve `-p`/`--print` bayrağı arandığı için boşlukla bölmek
/// ve tırnakları atmak yeterlidir.
pub fn split_args(command_line: &str) -> Vec<String> {
    command_line
        .split_whitespace()
        .map(|arg| arg.trim_matches('"').to_string())
        .filter(|arg| !arg.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_args_handles_quotes() {
        let args =
            split_args(r#""C:\Program Files\nodejs\node.exe" "C:\npm\cli.js" -p --resume 1a2b-3c"#);
        assert!(args.contains(&"-p".to_string()));
        assert!(args.contains(&"1a2b-3c".to_string()));
    }

    #[test]
    fn own_command_line_is_readable() {
        let pid = std::process::id();
        let line = command_line(pid).expect("kendi komut satırımız okunabilmeli");
        let exe = std::env::current_exe().unwrap();
        let stem = exe.file_stem().unwrap().to_string_lossy().to_string();
        assert!(line.contains(&stem), "{line} içinde {stem} yok");
    }

    #[test]
    fn finds_child_process_by_argument() {
        let marker = format!("dor-test-{}", std::process::id());
        let mut child = std::process::Command::new("cmd")
            .args([
                "/C",
                "ping",
                "-n",
                "30",
                "127.0.0.1",
                ">",
                "NUL",
                "&",
                "rem",
                &marker,
            ])
            .spawn()
            .expect("cmd başlatılamadı");
        let found = command_lines().iter().any(|line| line.contains(&marker));
        let _ = child.kill();
        let _ = child.wait();
        assert!(found, "alt süreç komut satırında işaret bulunamadı");
    }
}
