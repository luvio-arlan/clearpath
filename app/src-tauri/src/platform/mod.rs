pub mod elevate;
pub mod fs_sec;
pub mod http;
#[cfg(target_os = "macos")]
pub(crate) mod inbox_events;
#[cfg(not(target_os = "macos"))]
pub(crate) mod inbox_events {
    use std::{io, path::Path};
    pub(crate) struct InboxEvents;
    impl InboxEvents {
        pub(crate) fn arm(_: &Path, _: &Path) -> io::Result<Self> {
            Err(io::ErrorKind::Unsupported.into())
        }
        pub(crate) async fn wait(self) {}
    }
}
pub mod local_ipc;
#[cfg(any(target_os = "macos", test))]
mod popover_dismiss;
pub mod power;
pub mod process;
pub mod process_stats;
pub mod sound;
pub mod sys_proxy;
pub(crate) mod traffic;
pub mod tun_guard;
#[cfg(any(target_os = "macos", windows, test))]
pub mod uplink;
pub mod window;

pub fn current_os() -> &'static str {
    std::env::consts::OS
}

pub fn platform_info() -> crate::models::PlatformInfo {
    crate::models::PlatformInfo {
        os: current_os().into(),
        arch: std::env::consts::ARCH.into(),
        frameless_window: cfg!(windows),
        supports_tray_title: cfg!(target_os = "macos"),
    }
}

pub async fn clash_verge_config_dir() -> Option<std::path::PathBuf> {
    const DIR: &str = "io.github.clash-verge-rev.clash-verge-rev";
    #[cfg(target_os = "macos")]
    let base = dirs::home_dir()?.join("Library/Application Support");
    #[cfg(windows)]
    let base = {
        if let Some(dir) = dirs::data_dir().map(|base| base.join(DIR)) {
            if tokio::fs::metadata(&dir).await.is_ok_and(|m| m.is_dir()) {
                return Some(dir);
            }
        }
        dirs::data_local_dir()?
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let base = dirs::config_dir()?;
    Some(base.join(DIR))
}
