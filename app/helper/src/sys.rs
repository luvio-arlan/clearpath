//! Process, file and crypto primitives for the helper. System tools are invoked by absolute path
//! only; this is the sole place (besides `core.rs` for the kernel) that may construct a Command.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::time::Duration;

/// Build-time SHA-256 of the bundled mihomo (`build.rs`); empty means this build ships no core.
pub const CORE_SHA256: &str = env!("CLEARPATH_CORE_SHA256");
const TOOL_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_TOOL_OUTPUT: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InstallRecord {
    pub uid: u32,
    pub user_sid: String,
    pub app_exe: String,
    pub version: String,
}

pub fn load_install_record() -> Option<InstallRecord> {
    let text = std::fs::read_to_string(crate::paths::install_record()).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn tool(program: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.kill_on_drop(true).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    cmd
}

pub fn tool_blocking(program: &str) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    cmd.stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}

/// Runs a system tool with a timeout; returns (success, bounded stdout+stderr).
pub async fn run(program: &str, args: &[&str]) -> (bool, String) {
    let out = tokio::time::timeout(TOOL_TIMEOUT, tool(program).args(args).output()).await;
    match out {
        Ok(Ok(o)) => {
            let mut text = String::from_utf8_lossy(&o.stdout).into_owned();
            text.push_str(&String::from_utf8_lossy(&o.stderr));
            (o.status.success(), truncate(text, MAX_TOOL_OUTPUT))
        }
        Ok(Err(e)) => (false, e.to_string()),
        Err(_) => (false, format!("{program} timed out")),
    }
}

pub fn truncate(mut s: String, max: usize) -> String {
    if s.len() > max {
        let mut end = max;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
    s
}

/// Keeps the last `max` bytes (kernel errors are printed at the end of `-t` output).
pub fn tail(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.trim().to_string();
    }
    let mut start = s.len() - max;
    while !s.is_char_boundary(start) {
        start += 1;
    }
    s[start..].trim().to_string()
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Verifies the installed kernel against the hash baked into this helper build.
pub fn verify_core(path: &Path) -> Result<(), String> {
    if CORE_SHA256.is_empty() {
        return Err("此构建未内置内核校验值，拒绝启动".into());
    }
    let actual = sha256_file(path).map_err(|e| format!("无法读取内核：{e}"))?;
    if actual.eq_ignore_ascii_case(CORE_SHA256) {
        Ok(())
    } else {
        Err("内核文件校验失败（SHA-256 不匹配），请重新安装网络服务".into())
    }
}

pub fn random_hex(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(hex::encode(buf))
}

/// Writes `data` to `path` with owner-only permissions via a sibling temp file + rename.
pub fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let mut f = opts.open(&tmp)?;
        std::io::Write::write_all(&mut f, data)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

pub fn ensure_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Kills a leftover core from a previous helper life, but only if `pid` still runs our binary.
#[cfg(target_os = "macos")]
pub fn kill_if_core(pid: u32, core: &Path) {
    let Ok(pid) = i32::try_from(pid) else { return };
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: `buf` is a valid writable buffer of the declared size.
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    let Ok(n) = usize::try_from(n) else { return };
    if n > 0 && Path::new(&*String::from_utf8_lossy(&buf[..n])) == core {
        // SAFETY: signal delivery only; pid was just verified to be our core binary.
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
    }
}

#[cfg(windows)]
pub fn kill_if_core(pid: u32, core: &Path) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };
    // SAFETY: handle is checked for null and closed; the name buffer outlives the call.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0 {
            let name = String::from_utf16_lossy(&buf[..len as usize]);
            if name.eq_ignore_ascii_case(&core.to_string_lossy()) {
                TerminateProcess(h, 1);
            }
        }
        CloseHandle(h);
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn kill_if_core(_pid: u32, _core: &Path) {}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncation_respects_char_boundaries_and_keeps_tail() {
        assert_eq!(truncate("澄径引擎".into(), 4), "澄");
        assert_eq!(tail("line1\nfatal: 澄径", 7), "澄径");
        assert_eq!(random_hex(16).map(|s| s.len()), Ok(32));
    }

    #[test]
    fn private_write_replaces_atomically() {
        let dir = std::env::temp_dir().join(format!("cp-helper-{}", random_hex(6).unwrap()));
        ensure_private_dir(&dir).unwrap();
        let file = dir.join("c.yaml");
        write_private(&file, b"a").unwrap();
        write_private(&file, b"bb").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"bb");
        assert_eq!(sha256_file(&file).unwrap().len(), 64);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
