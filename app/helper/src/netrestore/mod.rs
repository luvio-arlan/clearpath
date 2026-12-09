//! Network snapshot before the core takes over, and restoration after it exits abnormally.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default)]
pub struct Snapshot {
    /// Per network service DNS servers; empty = DHCP-provided ("Empty" in networksetup).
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

/// Puts DNS / default route back to the pre-TUN snapshot and flushes resolver caches.
/// Returns human-readable actions for the helper log.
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
