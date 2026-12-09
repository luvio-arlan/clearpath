//! Fixed, root/SYSTEM-owned locations. Nothing here is derived from caller input.
use std::path::PathBuf;

pub const CORE_BIN_NAME: &str = if cfg!(windows) { "mihomo.exe" } else { "mihomo" };
pub const HELPER_BIN_NAME: &str = if cfg!(windows) { "clearpath-helper.exe" } else { "clearpath-helper" };
pub const GEODATA_FILES: [&str; 5] = ["geoip.metadb", "geosite.dat", "country.mmdb", "GeoIP.dat", "GeoSite.dat"];

#[cfg(target_os = "macos")]
pub const LAUNCHD_LABEL: &str = "dev.clearpath.helper";
#[cfg(target_os = "macos")]
pub const PLIST_PATH: &str = "/Library/LaunchDaemons/dev.clearpath.helper.plist";
#[cfg(windows)]
pub const SERVICE_NAME: &str = "ClearpathHelper";

#[cfg(not(windows))]
pub fn install_dir() -> PathBuf {
    PathBuf::from("/Library/PrivilegedHelperTools/clearpath")
}

/// `%ProgramFiles%` is admin-only writable, unlike `%ProgramData%` whose default ACL lets users
/// create files in SYSTEM-made folders.
#[cfg(windows)]
pub fn install_dir() -> PathBuf {
    let base = std::env::var_os("ProgramFiles").map_or_else(|| PathBuf::from(r"C:\Program Files"), PathBuf::from);
    base.join("Clearpath Helper")
}

#[cfg(not(windows))]
pub fn state_dir() -> PathBuf {
    PathBuf::from("/var/db/clearpath")
}

#[cfg(windows)]
pub fn state_dir() -> PathBuf {
    install_dir().join("data")
}

#[cfg(unix)]
pub fn socket_dir() -> PathBuf {
    PathBuf::from("/var/run/clearpath")
}

pub fn core_bin() -> PathBuf {
    install_dir().join(CORE_BIN_NAME)
}

pub fn helper_bin() -> PathBuf {
    install_dir().join(HELPER_BIN_NAME)
}

pub fn install_record() -> PathBuf {
    install_dir().join("install.json")
}

pub fn config_file() -> PathBuf {
    state_dir().join("config.yaml")
}

pub fn staged_config_file() -> PathBuf {
    state_dir().join("config.next.yaml")
}

pub fn core_log() -> PathBuf {
    state_dir().join("core.log")
}

pub fn core_pid_file() -> PathBuf {
    state_dir().join("core.pid")
}

pub fn net_snapshot() -> PathBuf {
    state_dir().join("netsnap.json")
}

/// Present while the user wants the core running; lets the helper resume TUN after a reboot.
pub fn autostart_flag() -> PathBuf {
    state_dir().join("autostart")
}
