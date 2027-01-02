use super::{router::Reply, wire, Action, ToService, ToUi};
use crate::tray::{self, PopoverMode};
use std::{
    collections::HashMap,
    os::unix::net::UnixStream,
    sync::{
        atomic::{AtomicU64, AtomicU8, Ordering::SeqCst},
        LazyLock, Mutex, OnceLock,
    },
};
use tauri::{
    ipc::{Invoke, InvokeBody, InvokeError, InvokeResponseBody},
    AppHandle, Emitter, EventTarget, Manager,
};
use tokio::sync::oneshot;
use wire::Sender;

static TX: OnceLock<Sender<ToService>> = OnceLock::new();
static PENDING: LazyLock<Mutex<HashMap<u64, oneshot::Sender<Reply>>>> = LazyLock::new(Mutex::default);
static REQUEST: AtomicU64 = AtomicU64::new(0);
static TICKET: AtomicU64 = AtomicU64::new(0);
static VISIBLE: AtomicU8 = AtomicU8::new(0);

pub fn attach(app: &AppHandle, socket: UnixStream) -> std::io::Result<()> {
    let handle = app.clone();
    let quit = app.clone();
    let tx = wire::connect(
        socket,
        move |msg| {
            match msg {
                ToUi::Reply(id, reply) => {
                    if let Some(p) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
                        let _ = p.send(reply);
                    }
                }
                ToUi::Start(resume, theme, generation) => {
                    crate::smoke::set_generation(generation);
                    tray::idle::restore(resume);
                    crate::platform::window::sync_window_appearance(&handle, &theme);
                }
                ToUi::Show(ticket, action) => {
                    let app = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        TICKET.store(ticket, SeqCst);
                        match action {
                            Action::Main => tray::idle::show(&app, None),
                            Action::Panel(x, y, w, h, PopoverMode::Hover) => tray::show_hover_preview_at(&app, x, y, w, h),
                            Action::Panel(x, y, w, h, mode) => tray::toggle_popover_at(&app, x, y, w, h, mode),
                            Action::Leave => tray::leave(&app),
                        }
                        if app.webviews().is_empty() {
                            retire_if_empty(&app);
                        }
                    });
                }
                ToUi::Event(label, event, payload) => {
                    if event == "cockpit://settings-updated" {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&payload) {
                            if let Some(theme) = value["theme"].as_str() {
                                crate::platform::window::sync_window_appearance(&handle, theme);
                            }
                        }
                    }
                    if let Some(label) = label {
                        let _ = handle.emit_str_to(EventTarget::webview_window(label), &event, payload);
                    } else {
                        let _ = handle.emit_str(&event, payload);
                    }
                }
                ToUi::Retired => return false,
            }
            true
        },
        move || {
            PENDING.lock().unwrap_or_else(|e| e.into_inner()).clear();
            quit.exit(0);
        },
    )?;
    TX.set(tx).map_err(|_| std::io::Error::other("duplicate UI session"))
}

fn send(message: ToService) -> bool {
    TX.get().is_some_and(|tx| tx.try_send(message).is_ok())
}

pub fn opened(url: String) {
    send(ToService::Open(url));
}
pub fn quit() {
    send(ToService::Quit);
}

pub fn visibility(app: &AppHandle) {
    let main = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
    let panel = app
        .get_webview_window("popover")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let mask = u8::from(main) | (u8::from(panel) << 1);
    if VISIBLE.load(SeqCst) != mask && send(ToService::Visible(mask)) {
        VISIBLE.store(mask, SeqCst);
    }
}

pub fn refresh(app: &AppHandle, main: bool, wake: bool) {
    visibility(app);
    send(ToService::Refresh { main, wake });
}

pub fn retire_if_empty(app: &AppHandle) {
    if crate::smoke::active() && std::env::args().any(|v| v == "--smoke-cycle") {
        return;
    }
    let handle = app.clone();
    let ticket = TICKET.load(SeqCst);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if ticket == TICKET.load(SeqCst) && app.webviews().is_empty() {
                visibility(&app);
                send(ToService::Retire(ticket, tray::idle::saved()));
            }
        });
    });
}

pub fn forward(invoke: Invoke<tauri::Wry>) -> bool {
    let main = match invoke.message.webview_ref().label() {
        "main" => true,
        "popover" => false,
        _ => return false,
    };
    let InvokeBody::Json(args) = invoke.message.payload() else {
        return false;
    };
    let name = invoke.message.command().to_owned();
    let replay = main && name == "get_latest_telemetry";
    let recover_replay = || {
        // A rejected read must not leave a newly subscribed main window muted.
        if let Some(tx) = TX.get().filter(|_| replay) {
            let _ = tx.window(ToService::ResumeTelemetry);
        }
    };
    let id = REQUEST.fetch_add(1, SeqCst);
    let (tx, rx) = oneshot::channel();
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    if pending.len() >= 64 {
        recover_replay();
        drop(pending);
        invoke.resolver.reject("请求过多，请稍后重试");
        return true;
    }
    pending.insert(id, tx);
    if !send(ToService::Invoke {
        id,
        main,
        name,
        args: args.clone(),
    }) {
        pending.remove(&id);
        recover_replay();
        drop(pending);
        invoke.resolver.reject("请求未送达，服务繁忙或已断开");
        return true;
    }
    drop(pending);
    invoke.resolver.respond_async_serialized(async move {
        match tokio::time::timeout(std::time::Duration::from_secs(600), rx).await {
            Err(_) => {
                PENDING.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                Err(InvokeError("服务请求超时，请确认操作结果".into()))
            }
            Ok(result) => match result {
                Ok(Ok(json)) => Ok(InvokeResponseBody::Json(Box::<str>::from(json).into_string())),
                Ok(Err(err)) => Err(InvokeError(err.into())),
                Err(_) => Err(InvokeError("后台服务已断开".into())),
            },
        }
    });
    true
}
