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

#[cfg(not(target_os = "macos"))]
pub async fn capture() -> Snapshot {
    Snapshot::default()
}

pub fn persist(snap: &Snapshot) -> bool {
    serde_json::to_vec(snap)
        .is_ok_and(|json| crate::sys::write_private(&crate::paths::net_snapshot(), &json).is_ok())
}

pub fn load() -> Option<Snapshot> {
    let bytes = std::fs::read(crate::paths::net_snapshot()).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn discard() {
    let _ = std::fs::remove_file(crate::paths::net_snapshot());
}

// Only an active TUN session owns DNS. Keep just the unresolved services after a
// failed restore so a later retry cannot overwrite already restored settings.
#[derive(Default)]
pub struct Network {
    snapshot: Option<Snapshot>,
    dns: DnsGuard,
    retries: u8,
    dns_pending: bool,
}

impl Network {
    pub async fn recover(&mut self) {
        self.snapshot = load();
        self.restore(false).await;
    }

    pub async fn begin(&mut self) {
        if self.snapshot.as_ref().is_some_and(|snap| snap.interface.is_some()) {
            return;
        }
        let mut snap = capture().await;
        if let Some(prev) = self.snapshot.take() {
            snap.dns = prev.dns;
        }
        let _ = persist(&snap);
        self.snapshot = Some(snap);
        self.retries = 0;
    }

    pub async fn takeover(&mut self) {
        self.retries = 0;
        self.dns_pending = !self.dns.takeover(&mut self.snapshot).await;
    }

    pub fn dns_pending(&self) -> bool {
        self.dns_pending
    }

    pub async fn stop_relay(&mut self) {
        self.dns.stop().await;
    }

    pub fn retry_pending(&self) -> bool {
        self.retries > 0
    }

    pub async fn retry(&mut self) -> bool {
        if self.retry_pending() {
            self.retries -= 1;
            self.finish(false).await;
        }
        self.snapshot.is_none()
    }

    pub async fn restore(&mut self, manual: bool) -> Vec<String> {
        if self.snapshot.is_none() && !manual {
            return Vec::new();
        }
        self.retries = 3;
        self.finish(true).await
    }

    async fn finish(&mut self, routes: bool) -> Vec<String> {
        let snap = self.snapshot.take();
        #[cfg(target_os = "macos")]
        let (actions, pending) = macos::restore(snap.as_ref(), routes).await;
        #[cfg(windows)]
        let (actions, pending) = (windows::restore(snap.as_ref()).await, Snapshot::default());
        #[cfg(not(any(target_os = "macos", windows)))]
        let (actions, pending) = (Vec::new(), Snapshot::default());
        self.dns_pending = !pending.dns.is_empty();
        if !self.dns_pending {
            self.retries = 0;
            discard();
        } else {
            // The original full snapshot remains a valid fallback if this write fails.
            if snap.as_ref() != Some(&pending) {
                let _ = persist(&pending);
            }
            self.snapshot = Some(pending);
        }
        actions
    }
}

#[cfg(target_os = "macos")]
pub use macos::{capture, foreign_tun_active, DnsGuard};

#[cfg(not(target_os = "macos"))]
#[derive(Default)]
pub struct DnsGuard {}

#[cfg(not(target_os = "macos"))]
impl DnsGuard {
    pub async fn stop(&mut self) {}
    pub async fn takeover(&mut self, _snapshot: &mut Option<Snapshot>) -> bool { true }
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

#[cfg(not(target_os = "macos"))]
pub async fn foreign_tun_active() -> bool {
    false
}
