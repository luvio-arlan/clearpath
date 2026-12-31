mod output;

use crate::protocol::{CorePhase, CoreStatus};
use crate::sanitize::{sanitize, Controller, Sanitized};
use crate::{netrestore, paths, sys};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot, watch};

const MAX_RESTARTS: u32 = 5;
const STABLE_AFTER: Duration = Duration::from_secs(60);
const READY_TIMEOUT: Duration = Duration::from_secs(8);
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
const HEALTH_INTERVAL: Duration = Duration::from_secs(30);
const HEALTH_FAIL_LIMIT: u32 = 3;
const LOG_TAIL_BYTES: usize = 32 * 1024;

pub fn backoff(attempt: u32) -> Duration {
    Duration::from_secs(1u64 << attempt.saturating_sub(1).min(5))
}

const RESTORE_PENDING: &str = "部分网络服务的 DNS 尚未恢复，已保留原设置快照";

#[derive(Clone, Copy, PartialEq, Eq)]
enum StopMode {
    Disable,
    ServiceExit,
    Repair,
}

enum Msg {
    Start(String, oneshot::Sender<Result<(), String>>),
    Stop(StopMode, oneshot::Sender<Vec<String>>),
    Exited { gen: u64, code: Option<i32> },
}

struct Running {
    gen: u64,
    pid: Option<u32>,
    kill: Option<oneshot::Sender<()>>,
    done: oneshot::Receiver<()>,
    since: Instant,
    log: output::Output,
}

impl Running {
    async fn stop(mut self) {
        if let Some(kill) = self.kill.take() {
            let _ = kill.send(());
        }
        // wait_ready may already have consumed the exit signal on an early failure.
        if !self.done.is_terminated() {
            let _ = tokio::time::timeout(Duration::from_secs(6), self.done).await;
        }
    }
}

#[derive(Clone)]
pub struct CoreHandle {
    tx: mpsc::Sender<Msg>,
    status: watch::Receiver<CoreStatus>,
}

impl CoreHandle {
    pub fn status(&self) -> CoreStatus {
        self.status.borrow().clone()
    }
    pub async fn start(&self, config: String) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.tx.send(Msg::Start(config, tx)).await.map_err(|_| "supervisor gone")?;
        rx.await.map_err(|_| "supervisor gone")?
    }
    pub async fn stop(&self) -> Result<(), String> {
        self.stop_inner(StopMode::Disable).await
    }
    pub async fn exit(&self) -> Result<(), String> {
        self.stop_inner(StopMode::ServiceExit).await
    }
    pub async fn restore(&self) -> Result<(), String> {
        self.stop_inner(StopMode::Repair).await
    }
    async fn stop_inner(&self, mode: StopMode) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.tx.send(Msg::Stop(mode, tx)).await.map_err(|_| "网络服务已退出，未确认停止")?;
        rx.await.map(|_| ()).map_err(|_| "网络服务已退出，未确认网络恢复".into())
    }
}

struct Actor {
    tx: mpsc::Sender<Msg>,
    status: watch::Sender<CoreStatus>,
    controller: Controller,
    running: Option<Running>,
    gen: u64,
    applied: Option<Sanitized>,
    network: netrestore::Network,
    restarts: u32,
    restart_at: Option<tokio::time::Instant>,
    health_fails: u32,
}

fn supervisor(controller: Controller) -> (Actor, mpsc::Receiver<Msg>, CoreHandle) {
    let (tx, rx) = mpsc::channel(16);
    let (status_tx, status_rx) = watch::channel(CoreStatus {
        controller: Some(controller.addr.clone()),
        secret: Some(controller.secret.clone()),
        ..CoreStatus::default()
    });
    let actor = Actor {
        tx: tx.clone(),
        status: status_tx,
        controller,
        running: None,
        gen: 0,
        applied: None,
        network: netrestore::Network::default(),
        restarts: 0,
        restart_at: None,
        health_fails: 0,
    };
    (actor, rx, CoreHandle { tx, status: status_rx })
}

pub fn spawn(controller: Controller) -> CoreHandle {
    let (mut actor, mut rx, handle) = supervisor(controller);
    tokio::spawn(async move {
        actor.recover_from_previous_run().await;
        let mut health_tick = tokio::time::interval(HEALTH_INTERVAL);
        health_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        health_tick.tick().await;
        loop {
            let deadline = actor.restart_at;
            let timer = async move {
                match deadline {
                    Some(t) => tokio::time::sleep_until(t).await,
                    None => std::future::pending().await,
                }
            };
            let check_health = actor.running.is_some() || actor.network.retry_pending();
            tokio::select! {
                msg = rx.recv() => match msg {
                    Some(msg) => actor.handle(msg).await,
                    None => break,
                },
                () = timer => {
                    actor.restart_at = None;
                    actor.respawn().await;
                }
                _ = health_tick.tick(), if check_health => {
                    actor.check_health().await;
                }
            }
        }
        actor.stop_core().await;
    });
    handle
}

#[cfg(test)]
pub fn spawn_detached_for_test(controller: Controller) -> CoreHandle {
    let (tx, _rx) = mpsc::channel(1);
    let (_status, rx) = watch::channel(CoreStatus { controller: Some(controller.addr), ..CoreStatus::default() });
    CoreHandle { tx, status: rx }
}

pub fn stop_orphan() {
    if let Ok(pid) = std::fs::read_to_string(paths::core_pid_file()) {
        if let Ok(pid) = pid.trim().parse::<u32>() {
            sys::kill_if_core(pid, &paths::core_bin());
        }
        let _ = std::fs::remove_file(paths::core_pid_file());
    }
}

impl Actor {
    fn set(&self, f: impl FnOnce(&mut CoreStatus)) {
        self.status.send_modify(|s| {
            f(s);
            s.dns_pending = self.network.dns_pending();
        });
    }

    async fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Start(config, reply) => {
                let res = self.start(config).await;
                if let Err(e) = &res {
                    self.set(|s| s.last_error = Some(e.clone()));
                }
                let _ = reply.send(res);
            }
            Msg::Stop(mode, reply) => {
                let _ = reply.send(self.shutdown(mode).await);
            }
            Msg::Exited { gen, code } => self.on_exit(gen, code).await,
        }
    }

    async fn recover_from_previous_run(&mut self) {
        stop_orphan();
        self.network.recover().await;
        if self.network.retry_pending() {
            self.set(|s| s.last_error = Some(RESTORE_PENDING.into()));
        }
        if paths::autostart_flag().exists() && paths::config_file().exists() {
            if netrestore::foreign_tun_active().await {
                self.set(|s| {
                    s.phase = CorePhase::Stopped;
                    s.last_error = Some("开机自启已跳过：检测到其他客户端的 TUN 正在接管流量".into());
                });
                return;
            }
            self.set(|s| s.phase = CorePhase::Starting);
            if let Err(e) = self.restore_config().await {
                self.set(|s| {
                    s.phase = CorePhase::Failed;
                    s.last_error = Some(e);
                });
                return;
            }
            self.respawn().await;
        }
    }

    async fn restore_config(&mut self) -> Result<(), String> {
        // Each daemon launch has a new controller. Never boot the old listener and then probe the new one.
        let clean = load_autostart(&paths::config_file(), &self.controller)?;
        commit_config(&clean).await?;
        self.set(|s| s.tun = clean.tun_enabled);
        self.applied = Some(clean);
        Ok(())
    }

    async fn start(&mut self, raw: String) -> Result<(), String> {
        let clean = sanitize(&raw, &self.controller)?;
        let (phase, prev_tun_enabled) = {
            let s = self.status.borrow();
            (s.phase, s.tun)
        };
        if self.running.is_some()
            && phase == CorePhase::Running
            && self.applied.as_ref().is_some_and(|a| a.yaml == clean.yaml)
        {
            let _ = sys::write_private(&paths::autostart_flag(), b"1");
            if clean.tun_enabled {
                self.network.takeover().await;
            }
            self.set(|s| {
                s.tun = clean.tun_enabled;
                s.last_error = None;
            });
            return Ok(());
        }
        commit_config(&clean).await?;
        let _ = sys::write_private(&paths::autostart_flag(), b"1");
        self.set(|s| s.tun = clean.tun_enabled);
        let same_tun = self.applied.as_ref().is_some_and(|a| a.tun == clean.tun);
        let mode_changed = self.applied.as_ref().is_none_or(|a| a.mode != clean.mode);
        let fake_ip_changed = self.applied.as_ref().is_none_or(|a| a.fake_ip != clean.fake_ip);
        if self.running.is_some()
            && phase == CorePhase::Running
            && same_tun
            && reload(&self.controller, mode_changed || fake_ip_changed, fake_ip_changed).await.is_ok()
        {
            let tun_enabled = clean.tun_enabled;
            self.applied = Some(clean);
            if tun_enabled {
                self.network.takeover().await;
                if mode_changed || fake_ip_changed {
                    netrestore::flush_resolver().await;
                }
            }
            self.set(|s| {
                s.fake_ip_enabled = self.applied.as_ref().map(Sanitized::fake_ip_enabled);
                s.last_error = None;
            });
            return Ok(());
        }
        let tun_enabled = clean.tun_enabled;
        self.stop_core().await;
        self.applied = Some(clean);
        self.restarts = 0;
        self.health_fails = 0;
        self.restart_at = None;
        let res = self.respawn_now().await;
        if res.is_ok() && !tun_enabled && prev_tun_enabled {
            self.network.restore(false).await;
            self.set(|s| s.last_error = self.network.retry_pending().then(|| RESTORE_PENDING.into()));
        }
        if res.is_ok() && (tun_enabled || prev_tun_enabled) {
            netrestore::flush_resolver().await;
        }
        if res.is_err() {
            self.shutdown(StopMode::Disable).await;
            self.set(|s| s.phase = CorePhase::Failed);
        }
        res
    }

    async fn respawn_now(&mut self) -> Result<(), String> {
        if self.status.borrow().tun {
            self.network.begin().await;
        }
        self.set(|s| {
            s.phase = CorePhase::Starting;
            s.pid = None;
            s.started_at_ms = None;
            s.fake_ip_enabled = None;
        });
        self.gen += 1;
        let mut running = spawn_core(self.gen, self.tx.clone())?;
        let pid = running.pid;
        let ready = wait_ready(&self.controller, &mut running.done).await;
        self.running = Some(running);
        match ready {
            Ok(()) => {
                flush_stale_fake_ip_on_upgrade(&self.controller).await;
                if self.status.borrow().tun {
                    self.network.takeover().await;
                }
                self.health_fails = 0;
                self.set(|s| {
                    s.phase = CorePhase::Running;
                    s.fake_ip_enabled = self.applied.as_ref().map(Sanitized::fake_ip_enabled);
                    s.pid = pid;
                    s.started_at_ms = Some(sys::now_ms());
                    s.restarts = self.restarts;
                    s.last_error = None;
                });
                Ok(())
            }
            Err(e) => Err(e),
        }
    }

    async fn respawn(&mut self) {
        if let Err(e) = self.respawn_now().await {
            // Spawning can fail before there is a child to deliver an Exited message.
            self.recover(e).await;
        }
    }

    async fn check_health(&mut self) {
        if let Some(child) = &mut self.running {
            // A diagnostic log failure must never take down a working network.
            let _ = child.log.maintain();
        }
        if self.network.retry_pending() && self.network.retry().await {
            self.set(|s| {
                if s.last_error.as_deref() == Some(RESTORE_PENDING) {
                    s.last_error = None;
                }
            });
        }
        if self.running.is_none() || self.status.borrow().phase != CorePhase::Running {
            self.health_fails = 0;
            return;
        }
        if matches!(http(&self.controller, "GET", "/version", None).await, Ok((200, _))) {
            self.health_fails = 0;
            if self.restarts > 0 && self.running.as_ref().is_some_and(|r| r.since.elapsed() >= STABLE_AFTER) {
                self.restarts = 0;
                self.set(|s| s.restarts = 0);
            }
            if self.status.borrow().tun {
                self.network.takeover().await;
                self.status.send_if_modified(|s| {
                    let pending = self.network.dns_pending();
                    let changed = s.dns_pending != pending;
                    s.dns_pending = pending;
                    changed
                });
            }
            return;
        }
        self.health_fails = self.health_fails.saturating_add(1);
        if self.health_fails >= HEALTH_FAIL_LIMIT {
            self.recover("内核控制端口连续无响应".into()).await;
        }
    }

    async fn on_exit(&mut self, gen: u64, code: Option<i32>) {
        let Some(child) = &self.running else { return };
        if child.gen != gen {
            return;
        }
        if child.since.elapsed() >= STABLE_AFTER {
            self.restarts = 0;
        }
        let tail = clean_core_error(&read_file_tail(&paths::core_log(), LOG_TAIL_BYTES), 300);
        let reason = format!(
            "内核异常退出（{}）{}",
            code.map_or("信号终止".into(), |c| format!("退出码 {c}")),
            if tail.is_empty() { String::new() } else { format!("：{tail}") }
        );
        self.recover(reason).await;
    }

    async fn recover(&mut self, reason: String) {
        self.health_fails = 0;
        if self.running.is_some() {
            self.stop_core().await;
        }
        self.network.restore(false).await;
        let exhausted = self.restarts >= MAX_RESTARTS;
        self.restart_at = if exhausted {
            None
        } else {
            self.restarts += 1;
            Some(tokio::time::Instant::now() + backoff(self.restarts))
        };
        self.set(|s| {
            s.phase = if exhausted { CorePhase::Failed } else { CorePhase::Recovering };
            s.pid = None;
            s.started_at_ms = None;
            s.fake_ip_enabled = None;
            s.restarts = self.restarts;
            s.last_error = Some(if exhausted {
                format!("连续 {MAX_RESTARTS} 次自动恢复失败，已停止内核。{reason}")
            } else {
                reason
            });
        });
    }

    async fn stop_core(&mut self) {
        self.network.stop_relay().await;
        if let Some(running) = self.running.take() {
            running.stop().await;
        }
        let _ = std::fs::remove_file(paths::core_pid_file());
    }

    async fn shutdown(&mut self, mode: StopMode) -> Vec<String> {
        self.restart_at = None;
        if mode != StopMode::ServiceExit {
            let _ = std::fs::remove_file(paths::autostart_flag());
        }
        self.stop_core().await;
        let actions = self.network.restore(mode == StopMode::Repair).await;
        self.applied = None;
        self.set(|s| {
            s.phase = CorePhase::Stopped;
            s.pid = None;
            s.started_at_ms = None;
            s.fake_ip_enabled = None;
            s.last_error = self.network.retry_pending().then(|| RESTORE_PENDING.into());
            s.tun = false;
            s.restarts = 0;
        });
        actions
    }
}

fn load_autostart(path: &std::path::Path, controller: &Controller) -> Result<Sanitized, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取自启配置失败：{e}"))?;
    sanitize(&raw, controller)
}

async fn commit_config(clean: &Sanitized) -> Result<(), String> {
    sys::ensure_private_dir(&paths::state_dir()).map_err(|e| e.to_string())?;
    stage_geodata(&paths::state_dir(), false);
    sys::write_private(&paths::staged_config_file(), clean.yaml.as_bytes()).map_err(|e| e.to_string())?;
    sys::verify_core(&paths::core_bin())?;
    check_config(&paths::staged_config_file(), clean.has_providers).await?;
    std::fs::rename(paths::staged_config_file(), paths::config_file()).map_err(|e| e.to_string())?;
    Ok(())
}

fn core_command() -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(paths::core_bin());
    cmd.env_clear().stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    {
        for k in ["SystemRoot", "windir"] {
            if let Ok(v) = std::env::var(k) {
                cmd.env(k, v);
            }
        }
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}

async fn check_config(path: &std::path::Path, has_providers: bool) -> Result<(), String> {
    let dir = if !has_providers && sys::ensure_private_dir(&paths::check_dir()).is_ok() {
        stage_geodata(&paths::check_dir(), true);
        paths::check_dir()
    } else {
        paths::state_dir()
    };
    let out = tokio::time::timeout(
        CHECK_TIMEOUT,
        core_command().arg("-t").arg("-d").arg(&dir).arg("-f").arg(path).output(),
    )
    .await
    .map_err(|_| "内核校验配置超时".to_string())?
    .map_err(|e| format!("无法运行内核：{e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Err(format!("内核拒绝了该配置：{}", clean_core_error(&text, 300)))
}

fn clean_core_error(raw: &str, max_chars: usize) -> String {
    let picked = raw
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty() && (l.contains("level=fatal") || l.contains("level=error")))
        .or_else(|| raw.lines().rev().map(str::trim).find(|l| !l.is_empty()))
        .unwrap_or("");
    let body = picked
        .split_once("msg=\"")
        .map(|(_, rest)| rest.trim_end_matches('"'))
        .or_else(|| picked.split_once("msg=").map(|(_, rest)| rest))
        .unwrap_or(picked);
    sys::tail(body, max_chars)
}

fn spawn_core(gen: u64, tx: mpsc::Sender<Msg>) -> Result<Running, String> {
    sys::verify_core(&paths::core_bin())?;
    let log = output::Output::open(&paths::core_log()).map_err(|e| e.to_string())?;
    let mut child = core_command()
        .arg("-d")
        .arg(paths::state_dir())
        .arg("-f")
        .arg(paths::config_file())
        .stdout(log.stream().map_err(|e| e.to_string())?)
        .stderr(log.stream().map_err(|e| e.to_string())?)
        .spawn()
        .map_err(|e| format!("无法启动内核：{e}"))?;
    let pid = child.id();
    if let Some(pid) = pid {
        let _ = sys::write_private(&paths::core_pid_file(), pid.to_string().as_bytes());
    }
    let (kill_tx, kill_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel();
    tokio::spawn(async move {
        tokio::select! {
            status = child.wait() => {
                let code = status.ok().and_then(|s| s.code());
                let _ = tx.send(Msg::Exited { gen, code }).await;
            }
            _ = kill_rx => terminate(&mut child).await,
        }
        let _ = done_tx.send(());
    });
    Ok(Running { gen, pid, kill: Some(kill_tx), done: done_rx, since: Instant::now(), log })
}

async fn terminate(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id().and_then(|p| i32::try_from(p).ok()) {
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
        if tokio::time::timeout(Duration::from_secs(3), child.wait()).await.is_ok() {
            return;
        }
    }
    let _ = child.kill().await;
}

async fn wait_ready(ctl: &Controller, done: &mut oneshot::Receiver<()>) -> Result<(), String> {
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if !matches!(done.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
            let tail = clean_core_error(&read_file_tail(&paths::core_log(), LOG_TAIL_BYTES), 300);
            return Err(format!("内核启动后立即退出：{tail}"));
        }
        if matches!(http(ctl, "GET", "/version", None).await, Ok((200, _))) {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    Err("内核在 8 秒内未就绪".into())
}

fn stage_geodata(dst_dir: &std::path::Path, prefer_link: bool) {
    let src_dir = paths::install_dir();
    for name in paths::GEODATA_FILES {
        let dst = dst_dir.join(name);
        if dst.metadata().is_ok_and(|m| m.len() > 1024) {
            continue;
        }
        let src = src_dir.join(name);
        if src.is_file() && (!prefer_link || std::fs::hard_link(&src, &dst).is_err()) {
            let _ = std::fs::copy(&src, &dst);
        }
    }
}

/// 内核二进制变更后首启（含跨版本升级）自动清一次 Fake-IP 缓存并保留 store-selected，防止历史 cache.db 残留越界假地址。
async fn flush_stale_fake_ip_on_upgrade(ctl: &Controller) {
    if sys::CORE_SHA256.is_empty() {
        return;
    }
    let marker = paths::core_digest_file();
    if std::fs::read_to_string(&marker).is_ok_and(|s| s.trim().eq_ignore_ascii_case(sys::CORE_SHA256)) {
        return;
    }
    let _ = http(ctl, "POST", "/cache/fakeip/flush", None).await;
    let _ = http(ctl, "POST", "/cache/dns/flush", None).await;
    let _ = sys::write_private(&marker, sys::CORE_SHA256.as_bytes());
}

fn read_file_tail(path: &std::path::Path, max_bytes: usize) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(max_bytes as u64);
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        return String::new();
    }
    let mut buf = Vec::with_capacity((len - start).min(max_bytes as u64) as usize);
    let _ = file.take(max_bytes as u64).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

async fn reload(ctl: &Controller, drop_conns: bool, flush_fake_ip: bool) -> Result<(), String> {
    let body = serde_json::json!({ "path": paths::config_file() }).to_string();
    match http(ctl, "PUT", "/configs?force=true", Some(&body)).await? {
        (204 | 200, _) => {
            if drop_conns {
                let _ = http(ctl, "DELETE", "/connections", None).await;
            }
            if flush_fake_ip {
                let _ = http(ctl, "POST", "/cache/fakeip/flush", None).await;
            }
            let _ = http(ctl, "POST", "/cache/dns/flush", None).await;
            Ok(())
        }
        (code, text) => Err(format!("热加载失败 HTTP {code}: {}", sys::tail(&text, 200))),
    }
}

async fn http(ctl: &Controller, method: &str, path: &str, body: Option<&str>) -> Result<(u16, String), String> {
    let io = async {
        let stream = tokio::net::TcpStream::connect(&ctl.addr).await.map_err(|e| e.to_string())?;
        http_over(stream, &ctl.secret, method, path, body.unwrap_or_default()).await
    };
    tokio::time::timeout(Duration::from_secs(5), io).await.map_err(|_| "controller timeout".to_string())?
}

async fn http_over<S>(mut s: S, secret: &str, method: &str, path: &str, body: &str) -> Result<(u16, String), String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(1024);
    (&mut s).take(64 * 1024).read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&buf).into_owned();
    let code = text.split_whitespace().nth(1).and_then(|c| c.parse().ok()).ok_or("bad controller response")?;
    let body = text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
    Ok((code, body))
}

#[cfg(test)]
mod tests;
