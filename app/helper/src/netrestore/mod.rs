#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default)]
pub struct Snapshot {
    pub dns: Vec<(String, Vec<String>)>,
    pub gateway: Option<String>,
    pub interface: Option<String>,
}

pub async fn capture() -> Snapshot {
    #[cfg(target_os = "macos")]
    let snap = macos::capture().await;
    #[cfg(not(target_os = "macos"))]
    let snap = Snapshot::default();
    snap
}

pub fn persist(snap: &Snapshot) {
    if let Ok(json) = serde_json::to_vec(snap) {
        let _ = crate::sys::write_private(&crate::paths::net_snapshot(), &json);
    }
}

pub fn load() -> Option<Snapshot> {
    let bytes = std::fs::read(crate::paths::net_snapshot()).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn discard() {
    let _ = std::fs::remove_file(crate::paths::net_snapshot());
}

pub async fn restore(snap: Option<&Snapshot>) -> Vec<String> {
    #[cfg(target_os = "macos")]
    let actions = macos::restore(snap).await;
    #[cfg(windows)]
    let actions = windows::restore(snap).await;
    #[cfg(not(any(target_os = "macos", windows)))]
    let actions = {
        let _ = snap;
        Vec::new()
    };
    actions
}

pub async fn takeover_dns() -> Vec<String> {
    #[cfg(target_os = "macos")]
    let actions = macos::takeover_dns().await;
    #[cfg(not(target_os = "macos"))]
    let actions = Vec::new();
    actions
}

pub async fn flush_resolver() -> bool {
    #[cfg(target_os = "macos")]
    let ok = macos::flush_resolver().await;
    #[cfg(windows)]
    let ok = windows::flush_resolver().await;
    #[cfg(not(any(target_os = "macos", windows)))]
    let ok = false;
    ok
}

pub async fn foreign_tun_active() -> bool {
    #[cfg(target_os = "macos")]
    let active = macos::foreign_tun_active().await;
    #[cfg(not(target_os = "macos"))]
    let active = false;
    active
}
