use crate::models::NodeConfig;
use crate::ssh::{self, SshMode};
use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;

const READY_TIMEOUT: Duration = Duration::from_secs(15);
const FIRST_FAILURE_BACKOFF: Duration = Duration::from_secs(15);
const RECONNECT_BACKOFF: Duration = Duration::from_secs(4);
const MAX_PROBE_ATTEMPTS: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PanelTransport {
    SshTunnel,
    Tls,
    Plaintext,
    Paused,
}

impl PanelTransport {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SshTunnel => "ssh-tunnel",
            Self::Tls => "tls",
            Self::Plaintext => "plaintext",
            Self::Paused => "paused",
        }
    }
}

pub struct PanelRoute {
    pub base: String,
    pub transport: PanelTransport,
    pub error: Option<String>,
    pub cached_backoff: bool,
    pub reused: bool,
}

struct Tunnel {
    child: Child,
    _stdin: Option<ChildStdin>,
    local_port: u16,
    fingerprint: String,
}

#[derive(Default)]
enum ActiveScope {
    #[default]
    Any,
    Only(Option<String>),
}

#[derive(Default)]
struct Registry {
    tunnels: HashMap<String, Tunnel>,
    retry_after: HashMap<String, (Instant, Option<String>)>,
    proven: HashSet<String>,
    spawn_locks: HashMap<String, Arc<Mutex<()>>>,
    active: ActiveScope,
    epoch: u64,
}

impl Registry {
    fn is_active(&self, node_id: &str) -> bool {
        match &self.active {
            ActiveScope::Any => true,
            ActiveScope::Only(active) => active.as_deref() == Some(node_id),
        }
    }

    fn should_discard_spawn(&self, node_id: &str, lock: &Arc<Mutex<()>>) -> bool {
        !self
            .spawn_locks
            .get(node_id)
            .is_some_and(|current| Arc::ptr_eq(current, lock))
            || !self.is_active(node_id)
    }

    fn set_active(&mut self, node_id: Option<&str>) {
        self.epoch = self.epoch.wrapping_add(1);
        self.active = ActiveScope::Only(node_id.map(str::to_string));
        self.tunnels.retain(|id, _| Some(id.as_str()) == node_id);
        if let Some(id) = node_id {
            self.retry_after.remove(id);
        }
    }

    fn clear_backoff(&mut self, node_id: &str) {
        self.epoch = self.epoch.wrapping_add(1);
        self.retry_after.remove(node_id);
    }

    fn reset(&mut self, node_id: &str) {
        self.epoch = self.epoch.wrapping_add(1);
        self.tunnels.remove(node_id);
        self.retry_after.remove(node_id);
    }

    fn reset_all(&mut self) {
        self.epoch = self.epoch.wrapping_add(1);
        self.tunnels.clear();
        self.retry_after.clear();
    }

    fn forget(&mut self, node_id: &str) {
        self.epoch = self.epoch.wrapping_add(1);
        self.spawn_locks.remove(node_id);
        self.tunnels.remove(node_id);
        self.retry_after.remove(node_id);
        self.proven.remove(node_id);
    }

    fn record_failure_if_current(&mut self, node_id: &str, spawn_epoch: u64, proven: bool, reason: Option<String>) {
        if self.epoch != spawn_epoch {
            return;
        }
        let backoff = if proven {
            RECONNECT_BACKOFF
        } else {
            FIRST_FAILURE_BACKOFF
        };
        self.retry_after
            .insert(node_id.to_string(), (Instant::now() + backoff, reason));
    }
}

static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

fn registry() -> &'static Mutex<Registry> {
    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn split_http_panel(panel_url: &str) -> Option<(u16, String)> {
    let url = reqwest::Url::parse(panel_url).ok()?;
    if url.scheme() != "http" {
        return None;
    }
    let port = url.port_or_known_default()?;
    Some((port, url.path().trim_end_matches('/').to_string()))
}

fn tunneled(local_port: u16, path: &str, reused: bool) -> PanelRoute {
    PanelRoute {
        base: format!("http://127.0.0.1:{local_port}{path}"),
        error: None,
        transport: PanelTransport::SshTunnel,
        cached_backoff: false,
        reused,
    }
}

pub async fn resolve(node: &NodeConfig) -> PanelRoute {
    let direct = node.panel_url.trim().trim_end_matches('/').to_string();
    if direct.starts_with("https://") {
        return PanelRoute {
            base: direct,
            error: None,
            transport: PanelTransport::Tls,
            cached_backoff: false,
            reused: false,
        };
    }
    let has_key = node
        .ssh_key_path
        .as_deref()
        .is_some_and(|k| !k.trim().is_empty());
    let Some((panel_port, path)) = split_http_panel(&direct).filter(|_| has_key) else {
        return PanelRoute {
            base: direct,
            error: None,
            transport: PanelTransport::Plaintext,
            cached_backoff: false,
            reused: false,
        };
    };
    let fingerprint = format!(
        "{}@{}:{}->{}|{:?}",
        node.ssh_user, node.host, node.ssh_port, panel_port, node.ssh_key_path
    );

    let loopback = reqwest::Url::parse(&direct).ok().is_some_and(|url| {
        url.host_str().is_some_and(|s| {
            s == "localhost"
                || s.trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        })
    });
    let failed = |proven: bool, error, cached_backoff: bool| {
        if loopback && !proven {
            PanelRoute {
                base: direct.to_owned(),
                error: None,
                transport: PanelTransport::Plaintext,
                cached_backoff: false,
                reused: false,
            }
        } else {
            PanelRoute { error, cached_backoff, ..paused() }
        }
    };

    let spawn_lock = {
        let mut reg = registry().lock().await;
        Arc::clone(reg.spawn_locks.entry(node.id.clone()).or_default())
    };
    let _spawn_guard = spawn_lock.lock().await;

    let (proven, spawn_epoch) = {
        let mut reg = registry().lock().await;
        if reg.should_discard_spawn(&node.id, &spawn_lock) {
            return paused();
        }
        let reusable = reg.tunnels.get_mut(&node.id).and_then(|t| {
            let alive = t.fingerprint == fingerprint && matches!(t.child.try_wait(), Ok(None));
            alive.then_some(t.local_port)
        });
        if let Some(port) = reusable {
            return tunneled(port, &path, true);
        }
        reg.tunnels.remove(&node.id);
        let proven = reg.proven.contains(&node.id);
        if let Some((_, reason)) = reg
            .retry_after
            .get(&node.id)
            .filter(|(until, _)| Instant::now() < *until)
        {
            return failed(proven, reason.clone(), true);
        }
        (proven, reg.epoch)
    };

    let spawned = spawn_tunnel(node, panel_port, &path).await;

    let mut reg = registry().lock().await;
    if reg.should_discard_spawn(&node.id, &spawn_lock) {
        return paused();
    }
    match spawned {
        Ok(mut tunnel) => {
            let port = tunnel.local_port;
            tunnel.fingerprint = fingerprint;
            reg.retry_after.remove(&node.id);
            reg.proven.insert(node.id.clone());
            reg.tunnels.insert(node.id.clone(), tunnel);
            tunneled(port, &path, false)
        }
        Err(reason) => {
            let reason = Some(reason);
            reg.record_failure_if_current(&node.id, spawn_epoch, proven, reason.clone());
            failed(proven, reason, false)
        }
    }
}

fn paused() -> PanelRoute {
    PanelRoute {
        base: String::new(),
        error: None,
        transport: PanelTransport::Paused,
        cached_backoff: false,
        reused: false,
    }
}

fn pick_free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|_| "无法分配本地隧道端口".to_string())?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|_| "无法分配本地隧道端口".to_string())
}

async fn panel_answers(mut stream: tokio::net::TcpStream, path: &str) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let request = format!("HEAD {path}/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).await.is_err() {
        return false;
    }
    let mut head = [0u8; 5];
    let read = tokio::time::timeout(Duration::from_secs(4), stream.read_exact(&mut head)).await;
    matches!(read, Ok(Ok(_))) && &head == b"HTTP/"
}

async fn spawn_tunnel(node: &NodeConfig, panel_port: u16, path: &str) -> Result<Tunnel, String> {
    let local_port = pick_free_port()?;
    let forward = format!("127.0.0.1:{local_port}:127.0.0.1:{panel_port}");
    let mut cmd = ssh::command(
        node,
        SshMode::Dedicated,
        &["-L".to_string(), forward],
        "cat >/dev/null",
    )?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(crate::ssh::spawn_error)?;
    let stdin = child.stdin.take();

    let deadline = Instant::now() + READY_TIMEOUT;
    let mut probe_failures: u8 = 0;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(match status.code() {
                Some(code) => format!("SSH 隧道连接断开（退出码 {code}），等待自动重连"),
                None => "SSH 隧道异常中止，等待自动重连".to_string(),
            });
        }
        let probe = tokio::time::timeout(
            Duration::from_millis(300),
            tokio::net::TcpStream::connect(("127.0.0.1", local_port)),
        )
        .await;
        if let Ok(Ok(stream)) = probe {
            if panel_answers(stream, path).await {
                return Ok(Tunnel {
                    child,
                    _stdin: stdin,
                    local_port,
                    fingerprint: String::new(),
                });
            }
            probe_failures = probe_failures.saturating_add(1);
            if probe_failures >= MAX_PROBE_ATTEMPTS || Instant::now() >= deadline {
                return Err("面板经 SSH 隧道无响应（sshd 可能禁用了 TCP 转发）".to_string());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
            continue;
        }
        if Instant::now() >= deadline {
            return Err("SSH 隧道握手超时，等待自动重连".to_string());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

pub async fn forget(node_id: &str) {
    registry().lock().await.forget(node_id);
}

pub async fn set_active(node_id: Option<&str>) {
    registry().lock().await.set_active(node_id);
}

pub async fn clear_backoff(node_id: &str) {
    registry().lock().await.clear_backoff(node_id);
}

pub async fn reset(node_id: &str) {
    registry().lock().await.reset(node_id);
}

pub async fn reset_all() {
    registry().lock().await.reset_all();
}

pub fn shutdown_all() {
    let Some(lock) = REGISTRY.get() else {
        return;
    };
    for _ in 0..40 {
        if let Ok(mut reg) = lock.try_lock() {
            for (_, mut tunnel) in reg.tunnels.drain() {
                let _ = tunnel.child.start_kill();
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn keyed_remote_panel_pauses_on_first_failure_and_backoff() {
        let node: NodeConfig = serde_json::from_value(serde_json::json!({"id":"fail-closed-test","host":"-invalid","panelUrl":"http://panel.example.test/","sshKeyPath":"test"})).unwrap();
        let first = resolve(&node).await;
        assert_eq!(first.transport, PanelTransport::Paused);
        assert!(!first.cached_backoff);
        assert!(!first.reused);
        assert!(first.base.is_empty());
        assert!(tunneled(12345, "/p", true).reused);
        assert!(!tunneled(12345, "/p", false).reused);
        let second = resolve(&node).await;
        assert_eq!(second.transport, PanelTransport::Paused);
        assert!(second.cached_backoff);
        assert!(second.base.is_empty());
        forget(&node.id).await;
    }

    #[test]
    fn splits_http_panel_url_into_port_and_base_path() {
        assert_eq!(
            split_http_panel("http://1.2.3.4:2053/AbCd"),
            Some((2053, "/AbCd".to_string()))
        );
        assert_eq!(
            split_http_panel("http://1.2.3.4/"),
            Some((80, String::new()))
        );
        assert_eq!(split_http_panel("https://panel.example.com:8443/x"), None);
        assert_eq!(split_http_panel(""), None);
    }

    #[test]
    fn fast_switch_back_keeps_healthy_spawn_while_switch_away_and_forget_discard() {
        let mut reg = Registry::default();
        reg.proven.insert("a".into());
        reg.retry_after.insert(
            "b".into(),
            (
                Instant::now() + Duration::from_secs(10),
                Some("timeout".into()),
            ),
        );

        let lock = Arc::clone(reg.spawn_locks.entry("a".into()).or_default());
        reg.set_active(Some("b"));
        assert!(reg.should_discard_spawn("a", &lock));
        assert!(reg.is_active("b"));
        assert!(!reg.retry_after.contains_key("b"));
        assert!(reg.proven.contains("a"));

        reg.set_active(Some("a"));
        assert!(!reg.should_discard_spawn("a", &lock));

        reg.forget("a");
        assert!(reg.should_discard_spawn("a", &lock));
        assert!(reg.spawn_locks.is_empty());
        assert!(!reg.proven.contains("a"));

        reg.proven.insert("a".into());
        reg.retry_after.insert(
            "a".into(),
            (Instant::now() + Duration::from_secs(10), Some("err".into())),
        );
        reg.reset("a");
        assert!(reg.proven.contains("a"));
        assert!(!reg.retry_after.contains_key("a"));

        reg.retry_after.insert(
            "a".into(),
            (Instant::now() + Duration::from_secs(10), Some("err".into())),
        );
        reg.reset_all();
        assert!(reg.proven.contains("a"));
        assert!(reg.retry_after.is_empty());

        let stale_epoch = reg.epoch;
        reg.reset_all();
        reg.record_failure_if_current("a", stale_epoch, false, Some("mid-reload".into()));
        assert!(!reg.retry_after.contains_key("a"), "mid-flight failure after reset_all must not poison backoff");

        let cur_epoch = reg.epoch;
        reg.record_failure_if_current("a", cur_epoch, false, Some("err".into()));
        assert!(reg.retry_after.contains_key("a"));
        reg.clear_backoff("a");
        assert!(!reg.retry_after.contains_key("a"));
    }
}
