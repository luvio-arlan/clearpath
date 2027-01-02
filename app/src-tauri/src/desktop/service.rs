use super::{router, wire, Action, ToService, ToUi};
use crate::{state::CockpitState, tray::idle::Resume};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;
use wire::Sender;

// The main window subscribes before it replays the cache. Match a pause to
// that read so a late unsubscribe cannot silence a newer page or webview.
#[derive(Default)]
struct MainTelemetry {
    reader: u64,
    paused: bool,
    proxy_only: bool,
}

impl MainTelemetry {
    fn resume(&mut self, reader: Option<u64>, proxy_only: bool) {
        self.paused = false;
        // Unknown or out-of-order reads (including clock rollback on webview
        // recreation) fall back to continuous delivery for this UI session.
        self.reader = reader.filter(|&id| id > self.reader).unwrap_or(u64::MAX);
        self.proxy_only = self.reader != u64::MAX && proxy_only;
    }

    fn pause(&mut self, reader: Option<u64>) {
        if self.reader != u64::MAX && reader == Some(self.reader) {
            self.paused = true;
        }
    }
}

#[derive(Default)]
struct Session {
    channel: Option<Sender<ToUi>>,
    generation: u64,
    ticket: u64,
    visible: u8,
    telemetry: MainTelemetry,
    resume: Option<Resume>,
}

impl Session {
    fn active(&self, generation: u64) -> bool {
        self.generation == generation && self.channel.is_some()
    }
    fn detach(&mut self) {
        self.visible = 0;
        self.telemetry = MainTelemetry::default();
        self.channel = None;
    }
    fn retire(&mut self, generation: u64, ticket: u64, resume: Option<Resume>) {
        if !self.active(generation) || self.ticket != ticket || self.visible != 0 {
            return;
        }
        if let Some(tx) = &self.channel {
            if tx.window(ToUi::Retired).is_err() {
                return;
            }
        }
        self.resume = resume;
        self.detach();
    }
}

static SESSION: LazyLock<Mutex<Session>> = LazyLock::new(Mutex::default);
static LIMIT: Semaphore = Semaphore::const_new(64);

fn session() -> MutexGuard<'static, Session> {
    SESSION.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn visible(label: &str) -> bool {
    session().visible & if label == "main" { 1 } else { 2 } != 0
}

pub fn main_snapshot_json(sample: &crate::models::TelemetrySnapshot) -> Option<String> {
    let proxy_only = {
        let s = session();
        if s.telemetry.paused {
            return None;
        }
        s.telemetry.proxy_only
    };
    if proxy_only {
        serde_json::to_string(&super::ProxySnapshot::from(sample)).ok()
    } else {
        super::snapshot_json("main", sample)
    }
}

pub fn event(target: Option<&str>, name: &str, payload: String) {
    let channel = session().channel.clone();
    if let Some(tx) = channel {
        tx.event(ToUi::Event(target.map(str::to_owned), name.to_owned(), payload));
    }
}

pub fn nodes_changed(nodes: &[crate::models::NodeConfig]) {
    if session().channel.is_none() {
        return;
    }
    if let Ok(json) = serde_json::to_string(nodes) {
        event(Some("main"), "cockpit://nodes-updated", json);
    }
    if let Ok(json) = serde_json::to_string(&router::panel_nodes(nodes)) {
        event(Some("popover"), "cockpit://nodes-updated", json);
    }
}

pub trait ServiceEmitter {
    fn broadcast(&self, name: &'static str, payload: impl serde::Serialize) -> serde_json::Result<()>;
}

impl ServiceEmitter for AppHandle {
    fn broadcast(&self, name: &'static str, payload: impl serde::Serialize) -> serde_json::Result<()> {
        if session().channel.is_some() {
            let target = match name {
                "cockpit://active-node-updated"
                | "cockpit://settings-updated"
                | "cockpit://update-available"
                | "engine://network-changed"
                | "engine://selection" => None,
                _ => Some("main"),
            };
            event(target, name, serde_json::to_string(&payload)?);
        }
        Ok(())
    }
}

pub fn action(app: &AppHandle, action: Action) {
    let mut s = session();
    if s.channel.as_ref().is_none_or(Sender::is_closed) {
        if matches!(action, Action::Leave) {
            return;
        }
        if let Err(e) = start(app, &mut s) {
            crate::storage::log::record("error", &format!("UI launch failed: {e}"));
            return;
        }
    }
    if let Some(tx) = &s.channel {
        let next = s.ticket.wrapping_add(1);
        if tx.window(ToUi::Show(next, action)).is_ok() {
            s.ticket = next;
        }
    }
}

fn start(app: &AppHandle, s: &mut Session) -> std::io::Result<()> {
    let Some(state) = app.try_state::<Arc<CockpitState>>() else {
        // An early second launch can race setup. Setup itself always opens the UI.
        return Ok(());
    };
    let (parent, child) = UnixStream::pair()?;
    let generation = s.generation.wrapping_add(1);
    let reader = app.clone();
    let tx = wire::connect(parent, move |msg| receive(&reader, generation, msg), || {})?;
    let mut child = crate::platform::process::launch_ui(child)?;
    let handle = app.clone();
    std::thread::spawn(move || {
        let status = child.wait();
        let mut s = session();
        if !s.active(generation) {
            if s.generation == generation && generation == 1 && crate::smoke::split() {
                drop(s);
                if !status.is_ok_and(|s| s.success()) {
                    handle.exit(1);
                    return;
                }
                // Spawn only after the OS has reaped the first UI. Exercise a cold panel-only start.
                action(&handle, Action::Panel(360., 0., 32., 22., crate::tray::PopoverMode::Hover));
                std::thread::sleep(std::time::Duration::from_secs(3));
                super::show_main(&handle);
            }
            return;
        }
        let was_open = s.visible & 1 != 0;
        s.detach();
        drop(s);
        if crate::smoke::active() {
            handle.exit(status.ok().and_then(|s| s.code()).unwrap_or(1));
        } else if was_open && !status.is_ok_and(|s| s.success()) {
            crate::storage::log::record("warn", "UI stopped unexpectedly; network service remains active");
        }
    });
    let theme = state.settings.try_read().map(|v| v.theme.clone()).unwrap_or_default();
    let _ = tx.window(ToUi::Start(s.resume.clone(), theme, generation));
    s.generation = generation;
    s.telemetry = MainTelemetry::default();
    s.channel = Some(tx);
    Ok(())
}

fn receive(app: &AppHandle, generation: u64, msg: ToService) -> bool {
    let mut s = session();
    if !s.active(generation) {
        return false;
    }
    match msg {
        ToService::Visible(mask) => s.visible = mask & 3,
        ToService::Retire(ticket, resume) => s.retire(generation, ticket, resume),
        ToService::ResumeTelemetry => {
            // The host rejected the ordinary request. Resume even under load
            // and queue at most one cached replay for this fallback.
            let replay = s.telemetry.paused;
            s.telemetry.resume(None, false);
            drop(s);
            if replay {
                refresh(app, true, false);
            }
        }
        ToService::Refresh { main, wake } => {
            if main {
                s.telemetry.paused = false;
            }
            drop(s);
            refresh(app, main, wake);
        }
        ToService::Invoke { id, main, name, args } => {
            let Some(tx) = s.channel.clone() else { return false };
            let permit = LIMIT.try_acquire();
            // Apply in socket order before asynchronous dispatch. Even a rejected
            // cache read restores delivery. A rejected pause changes nothing.
            if main {
                match name.as_str() {
                    "get_latest_telemetry" => s.telemetry.resume(args["reader"].as_u64(), args["proxyOnly"] == true),
                    "pause_telemetry" if permit.is_ok() => s.telemetry.pause(args["reader"].as_u64()),
                    _ => {}
                }
            }
            drop(s);
            let Ok(permit) = permit else {
                // This reader is a dedicated OS thread, outside the async runtime.
                tauri::async_runtime::block_on(tx.reply(id, Err("服务繁忙，请稍后重试".into())));
                return true;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                let result = Box::pin(router::dispatch(&app, main, &name, args)).await;
                tx.reply(id, result).await;
            });
        }
        ToService::Open(url) => {
            drop(s);
            crate::deep_link::handle(app, &url);
        }
        ToService::Quit => {
            drop(s);
            app.exit(0);
        }
    }
    true
}

fn refresh(app: &AppHandle, main: bool, wake: bool) {
    let state = app.state::<Arc<CockpitState>>().inner().clone();
    if wake {
        state.wake_on_window_shown();
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        state
            .push_snapshot_to_window(&app, if main { "main" } else { "popover" })
            .await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_telemetry_reader_can_pause_delivery() {
        let mut stream = MainTelemetry::default();
        assert!(!stream.paused);
        stream.pause(Some(0)); // initial view without a subscriber
        assert!(stream.paused);
        stream.resume(Some(7), true);
        assert!(stream.proxy_only);
        stream.pause(Some(0));
        assert!(!stream.paused);
        stream.pause(Some(7));
        assert!(stream.paused);
        stream.resume(Some(8), false);
        assert!(!stream.proxy_only);
        stream.pause(Some(7)); // old view cleaning up after a remount
        assert!(!stream.paused);
        stream.pause(Some(8));
        assert!(stream.paused);
    }

    #[test]
    fn ambiguous_telemetry_order_keeps_streaming_until_session_reset() {
        for late in [None, Some(3), Some(4)] {
            let mut s = Session::default();
            s.telemetry.resume(Some(4), true);
            s.telemetry.pause(Some(4));
            s.telemetry.resume(late, true);
            assert!(!s.telemetry.proxy_only);
            s.telemetry.pause(late);
            s.telemetry.pause(Some(4));
            assert!(!s.telemetry.paused);
            s.detach();
            s.telemetry.pause(Some(0));
            assert!(s.telemetry.paused);
        }
    }

    #[test]
    fn old_child_or_reopen_cannot_retire_the_current_ui() {
        let (a, b) = UnixStream::pair().unwrap();
        let (report, seen) = std::sync::mpsc::sync_channel(1);
        let tx = wire::connect(a, |_: ToService| true, || {}).unwrap();
        let _client = wire::connect::<ToService, ToUi>(
            b,
            move |msg| {
                let _ = report.try_send(matches!(msg, ToUi::Retired));
                true
            },
            || {},
        )
        .unwrap();
        let mut s = Session {
            channel: Some(tx),
            generation: 9,
            ticket: 4,
            visible: 0,
            ..Default::default()
        };
        s.retire(8, 4, None);
        s.retire(9, 3, None);
        s.visible = 2;
        s.retire(9, 4, None);
        assert!(s.active(9));
        assert!(seen.try_recv().is_err());
        s.visible = 0;
        s.retire(9, 4, None);
        assert_eq!(seen.recv_timeout(std::time::Duration::from_secs(2)), Ok(true));
        assert!(!s.active(9));
    }
}
