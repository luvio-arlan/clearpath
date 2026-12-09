use super::InstallArgs;
use crate::paths::{self, LAUNCHD_LABEL, PLIST_PATH};
use crate::sys::{self, InstallRecord};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

const LAUNCHCTL: &str = "/bin/launchctl";

fn require_root() -> Result<(), String> {
    // SAFETY: geteuid has no preconditions and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        Ok(())
    } else {
        Err("安装网络服务需要管理员授权".into())
    }
}

pub fn plist() -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>{}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>{}</string>
</dict>
</plist>
"#,
        paths::helper_bin().display(),
        paths::state_dir().join("helper.log").display()
    )
}

fn copy_exec(src: &Path, dst: &Path) -> Result<(), String> {
    let tmp = dst.with_extension("new");
    let _ = std::fs::remove_file(&tmp);
    std::fs::copy(src, &tmp).map_err(|e| format!("复制 {} 失败：{e}", src.display()))?;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dst).map_err(|e| e.to_string())
}

fn launchctl(args: &[&str]) -> bool {
    sys::tool_blocking(LAUNCHCTL).args(args).output().is_ok_and(|o| o.status.success())
}

fn copy_bundled_geodata(src_dir: &Path) {
    let candidates = [
        src_dir.join("geodata"),
        src_dir.join("../Resources/geodata"),
        src_dir.to_path_buf(),
    ];
    for name in paths::GEODATA_FILES {
        if let Some(src) = candidates.iter().map(|d| d.join(name)).find(|p| p.is_file()) {
            let _ = std::fs::copy(&src, paths::install_dir().join(name));
            let _ = std::fs::copy(&src, paths::state_dir().join(name));
        }
    }
}

pub fn install(args: &InstallArgs) -> Result<(), String> {
    require_root()?;
    let uid = args.uid.filter(|&u| u != 0).ok_or("缺少安装用户 uid")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let src_dir = exe.parent().ok_or("无法定位安装包目录")?;
    let src_core = src_dir.join(paths::CORE_BIN_NAME);
    sys::verify_core(&src_core)?;

    launchctl(&["bootout", &format!("system/{LAUNCHD_LABEL}")]);
    // Give the outgoing daemon time to stop mihomo and release its port/utun before bootstrapping.
    let stop_deadline = Instant::now() + Duration::from_secs(2);
    while Path::new(crate::protocol::SOCKET_PATH).exists() && Instant::now() < stop_deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    let dir = paths::install_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    copy_exec(&exe, &paths::helper_bin())?;
    copy_exec(&src_core, &paths::core_bin())?;
    sys::verify_core(&paths::core_bin())?;

    let record = InstallRecord {
        uid,
        app_exe: args.app_exe.clone().unwrap_or_default(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        ..InstallRecord::default()
    };
    let json = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    sys::write_private(&paths::install_record(), &json).map_err(|e| e.to_string())?;
    std::fs::set_permissions(paths::install_record(), std::fs::Permissions::from_mode(0o644)).map_err(|e| e.to_string())?;
    sys::ensure_private_dir(&paths::state_dir()).map_err(|e| e.to_string())?;
    copy_bundled_geodata(src_dir);

    std::fs::write(PLIST_PATH, plist()).map_err(|e| e.to_string())?;
    std::fs::set_permissions(PLIST_PATH, std::fs::Permissions::from_mode(0o644)).map_err(|e| e.to_string())?;
    if !launchctl(&["bootstrap", "system", PLIST_PATH]) {
        return Err("launchctl bootstrap 失败".into());
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if Path::new(crate::protocol::SOCKET_PATH).exists() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("网络服务已安装，但未在 5 秒内就绪".into())
}

fn remove_files() {
    let _ = std::fs::remove_file(PLIST_PATH);
    let _ = std::fs::remove_dir_all(paths::install_dir());
    let _ = std::fs::remove_dir_all(paths::state_dir());
    let _ = std::fs::remove_dir_all(paths::socket_dir());
}

/// Elevated CLI uninstall: launchd SIGTERMs the daemon, which stops the core and restores DNS.
pub fn uninstall() -> Result<(), String> {
    require_root()?;
    launchctl(&["bootout", &format!("system/{LAUNCHD_LABEL}")]);
    let stop_deadline = Instant::now() + Duration::from_secs(2);
    while Path::new(crate::protocol::SOCKET_PATH).exists() && Instant::now() < stop_deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    remove_files();
    Ok(())
}

/// Called by the running daemon after answering Uninstall: delete files, then let launchd unload us.
pub fn remove_self() {
    remove_files();
    launchctl(&["bootout", &format!("system/{LAUNCHD_LABEL}")]);
}

#[cfg(test)]
mod tests {
    #[test]
    fn plist_runs_fixed_binary_under_keepalive() {
        let p = super::plist();
        assert!(p.contains("<string>/Library/PrivilegedHelperTools/clearpath/clearpath-helper</string><string>run</string>"));
        assert!(p.contains("<key>KeepAlive</key><true/>") && p.contains("dev.clearpath.helper"));
    }
}
