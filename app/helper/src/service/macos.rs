use super::InstallArgs;
use crate::paths::{self, LAUNCHD_LABEL, PLIST_PATH};
use crate::sys::{self, InstallRecord};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

const LAUNCHCTL: &str = "/bin/launchctl";

fn require_root() -> Result<(), String> {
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
  <key>SoftResourceLimits</key>
  <dict><key>NumberOfFiles</key><integer>65536</integer></dict>
  <key>HardResourceLimits</key>
  <dict><key>NumberOfFiles</key><integer>65536</integer></dict>
  <key>StandardErrorPath</key><string>{}</string>
</dict>
</plist>
"#,
        paths::helper_bin().display(),
        paths::state_dir().join("helper.log").display()
    )
}

/// std::fs::copy 在 macOS 走 clonefile，root 克隆会保留源文件属主（安装包归登录用户）；
/// root 运行的文件若归用户所有即可被改写提权，故落位前必须改成 root:wheel，失败则不安装。
fn install_root_owned(src: &Path, dst: &Path, mode: u32) -> Result<(), String> {
    let tmp = dst.with_extension("new");
    let _ = std::fs::remove_file(&tmp);
    std::fs::copy(src, &tmp).map_err(|e| format!("复制 {} 失败：{e}", src.display()))?;
    let owned = std::os::unix::fs::chown(&tmp, Some(0), Some(0))
        .and_then(|()| std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode)));
    if let Err(e) = owned {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("无法将 {} 设为 root 所有：{e}", dst.display()));
    }
    std::fs::rename(&tmp, dst).map_err(|e| e.to_string())
}

fn launchctl(args: &[&str]) -> bool {
    sys::tool_blocking(LAUNCHCTL).args(args).output().is_ok_and(|o| o.status.success())
}

fn stop_service() -> Result<(), String> {
    let job = format!("system/{LAUNCHD_LABEL}");
    let stopped = launchctl(&["bootout", &job]);
    if !stopped && launchctl(&["print", &job]) {
        return Err("旧网络服务仍在运行，已中止文件变更".into());
    }
    let socket = Path::new(crate::protocol::SOCKET_PATH);
    let deadline = Instant::now() + Duration::from_secs(15);
    // A live daemon removes its socket only after it has stopped the core and restored DNS.
    while stopped && socket.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    if socket.exists() {
        match std::os::unix::net::UnixStream::connect(socket) {
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                std::fs::remove_file(socket).map_err(|e| e.to_string())?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err("无法确认旧网络服务已停止，请稍后重试".into()),
        }
    }
    Ok(())
}

fn copy_bundled_geodata(src_dir: &Path) -> Result<(), String> {
    let candidates = [
        src_dir.join("geodata"),
        src_dir.join("../Resources/geodata"),
        src_dir.to_path_buf(),
    ];
    for name in paths::GEODATA_FILES {
        if let Some(src) = candidates.iter().map(|d| d.join(name)).find(|p| p.is_file()) {
            install_root_owned(&src, &paths::install_dir().join(name), 0o644)?;
            install_root_owned(&src, &paths::state_dir().join(name), 0o644)?;
        }
    }
    Ok(())
}

pub fn install(args: &InstallArgs) -> Result<(), String> {
    require_root()?;
    let uid = args.uid.filter(|&u| u != 0).ok_or("缺少安装用户 uid")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let src_dir = exe.parent().ok_or("无法定位安装包目录")?;
    let src_core = src_dir.join(paths::CORE_BIN_NAME);
    sys::verify_core(&src_core)?;

    stop_service()?;
    let dir = paths::install_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    install_root_owned(&exe, &paths::helper_bin(), 0o755)?;
    install_root_owned(&src_core, &paths::core_bin(), 0o755)?;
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
    copy_bundled_geodata(src_dir)?;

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

pub fn uninstall() -> Result<(), String> {
    require_root()?;
    stop_service()?;
    crate::kernel::stop_orphan();
    let snapshot = paths::net_snapshot();
    if snapshot.try_exists().map_err(|e| e.to_string())? {
        let mut network = crate::netrestore::Network::default();
        super::runtime()?.block_on(network.recover());
        if network.dns_pending() || snapshot.try_exists().map_err(|e| e.to_string())? {
            return Err("无法确认 DNS 已恢复，已保留原设置快照，请核对系统网络后重试卸载".into());
        }
    }
    remove_files();
    Ok(())
}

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

    #[test]
    fn refuses_to_place_files_it_cannot_make_root_owned() {
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let dir = std::env::temp_dir().join(format!("clearpath-own-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (src, dst) = (dir.join("src"), dir.join("mihomo"));
        std::fs::write(&src, b"x").unwrap();
        let err = super::install_root_owned(&src, &dst, 0o755).unwrap_err();
        assert!(err.contains("root"), "{err}");
        assert!(!dst.exists() && !dst.with_extension("new").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
