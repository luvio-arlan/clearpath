#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod ai_bridge;
mod carrier_probe;
mod clock;
mod commands;
mod deep_link;
mod demo;
mod desktop;
pub mod dns_leak;
mod engine;
mod exit_detect;
mod exit_profile;
mod inbox;
mod inspect;
pub mod ip_care;
mod jobs;
mod local_probe;
pub mod metrics;
mod mihomo;
pub mod models;
mod panel_tunnel;
mod platform;
mod poller;
mod probe_burst;
mod shortcuts;
mod smoke;
pub mod ssh;
mod ssh_audit;
pub mod stability;
mod state;
pub mod storage;
pub mod subscription;
mod tray;
mod updater;
pub mod validate;
mod webdav;
mod wifi;
mod window_commands;
use tauri::Manager;
mod vnstat;
mod xui;

use state::CockpitState;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{RwLock, RwLockWriteGuard};

fn write_on_exit<T>(lock: &RwLock<T>) -> Option<RwLockWriteGuard<'_, T>> {
    for _ in 0..40 {
        if let Ok(guard) = lock.try_write() {
            return Some(guard);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    None
}

pub(crate) fn persist_on_exit(state: &CockpitState) {
    if let Some(mut hist) = write_on_exit(&state.history) {
        hist.flush_partial_minutes();
        if let Some(buckets) = hist.take_persist_snapshot(true) {
            let gen = storage::HISTORY_SAVE.bump();
            storage::log::warn_on_err(
                "save_history_buckets",
                storage::HISTORY_SAVE.save_if_latest(gen, || storage::save_history_buckets(&buckets)),
            );
        }
    }
    if let Some(mut carrier_hist) = write_on_exit(&state.carrier_history) {
        if let Some(map) = carrier_hist.take_persist_snapshot() {
            let gen = storage::CARRIER_SAVE.bump();
            storage::log::warn_on_err(
                "save_carrier_history",
                storage::CARRIER_SAVE.save_if_latest(gen, || storage::save_carrier_history(&map)),
            );
        }
    }
    if let Some(mut stab) = write_on_exit(&state.stability) {
        stab.prepare_for_exit(crate::clock::now_ms());
        if let Some(map) = stab.take_persist_snapshot(true) {
            let gen = storage::STABILITY_SAVE.bump();
            storage::log::warn_on_err(
                "save_stability_store",
                storage::STABILITY_SAVE.save_if_latest(gen, || storage::save_stability_store(&map)),
            );
        }
    }
    panel_tunnel::shutdown_all();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    smoke::mark_process_start();
    if std::env::args().skip(1).any(|a| a == "--mcp") {
        ai_bridge::mcp::run_stdio();
        return;
    }
    let ui = std::env::args().nth(1).is_some_and(|arg| arg == "--clearpath-ui");
    let channel = ui.then(|| {
        platform::process::inherited_service().unwrap_or_else(|e| {
            eprintln!("Clearpath: {e}");
            std::process::exit(2);
        })
    });
    let mut smoke_home = smoke::requested().map(|out| {
        smoke::enable(out).unwrap_or_else(|err| {
            eprintln!("smoke: cannot prepare isolated data dir: {err}");
            std::process::exit(2);
        })
    });
    storage::log::install_panic_hook();
    // The UI only handles window RPCs. Keep background worker parallelism unchanged.
    let ui_runtime = channel.as_ref().and_then(|_| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .ok()
    });
    if let Some(rt) = &ui_runtime {
        tauri::async_runtime::set(rt.handle().clone());
    }
    let context = tauri::generate_context!();
    platform::process::release_startup_buffers();
    if let Some(socket) = channel {
        run_ui(context, socket, smoke_home);
        return;
    }
    storage::log::record("info", concat!("clearpath v", env!("CARGO_PKG_VERSION"), " starting"));
    let builder = tauri::Builder::default().enable_macos_default_menu(false);
    // 冒烟模式要能与正在运行的实例并存，所以不注册单实例。
    let builder = if smoke::active() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            desktop::show_main(app);
        }))
    };
    let builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(shortcuts::on_shortcut)
                .build(),
        )
        .plugin(tauri_plugin_autostart::Builder::new().app_name("Native ISP Cockpit").build())
        .plugin(tauri_plugin_notification::init());
    let app = builder
        .setup(move |app| {
            storage::initialize()?;
            let state = Arc::new(CockpitState::new());
            app.manage(Arc::clone(&state));
            let hotkeys = state.settings.try_read()?.global_shortcuts;
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            platform::power::install(app.handle(), Arc::clone(&state.poll_wake));
            tray::setup_tray_and_windows(app, Arc::clone(&state))?;
            engine::spawn(app.handle().clone(), Arc::clone(&state));
            engine::watchdog::spawn(Arc::clone(&state));
            poller::spawn_background_loops(app.handle().clone(), state);
            desktop::show_main(app.handle());
            if smoke::active() {
                return Ok(());
            }
            ai_bridge::spawn(app.handle().clone());
            shortcuts::apply(app.handle(), hotkeys);
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                #[cfg(not(target_os = "macos"))]
                if let Err(e) = app.deep_link().register_all() {
                    storage::log::record("warn", &format!("deep link registration failed: {e}"));
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        deep_link::handle(&handle, url.as_str());
                    }
                });
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for url in urls {
                        deep_link::handle(app.handle(), url.as_str());
                    }
                }
            }
            Ok(())
        })
        .build(context);
    let app = match app {
        Ok(app) => app,
        Err(err) => {
            storage::log::record("panic", &format!("tauri build failed: {err}"));
            eprintln!("error while building Clearpath: {err}");
            drop(smoke_home);
            std::process::exit(1);
        }
    };
    app.run(move |_app_handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => desktop::show_main(_app_handle),
        tauri::RunEvent::Exit => {
            if smoke::active() {
                drop(smoke_home.take());
                return;
            }
            if let Some(state) = _app_handle.try_state::<Arc<CockpitState>>() {
                persist_on_exit(&state);
                if write_on_exit(&state.settings).is_some_and(|s| s.engine_stop_on_quit) {
                    engine::commands::stop_on_exit(&state);
                }
            }
        }
        _ => {}
    });
}

fn run_ui(context: tauri::Context<tauri::Wry>, socket: std::os::unix::net::UnixStream, mut home: Option<storage::SmokeHome>) {
    use desktop::client;
    let local: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        commands::paint_traffic,
        commands::approve_idle_release,
        commands::report_first_paint,
        commands::play_ui_sound,
        commands::open_main_tab,
        commands::collapse_to_tray,
        commands::popover_visibility,
        commands::hide_popover,
        commands::inspect_request,
        commands::stop_inspection
    ];
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .menu(platform::window::compact_app_menu)
        .setup(move |app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            client::attach(app.handle(), socket)?;
            smoke::arm_timeout(app.handle());
            Ok(())
        })
        .on_window_event(|win, event| {
            if win.label() == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        tray::collapse_to_tray_internal(win.app_handle());
                    }
                    tauri::WindowEvent::Focused(_) | tauri::WindowEvent::Resized(_) => client::visibility(win.app_handle()),
                    _ => {}
                }
            }
        })
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() != "main"
                && matches!(invoke.message.command(), "collapse_to_tray" | "approve_idle_release" | "paint_traffic")
            {
                invoke.resolver.reject("仅可在主窗口操作");
                return true;
            }
            if matches!(
                invoke.message.command(),
                "paint_traffic"
                    | "approve_idle_release"
                    | "report_first_paint"
                    | "play_ui_sound"
                    | "open_main_tab"
                    | "collapse_to_tray"
                    | "popover_visibility"
                    | "hide_popover"
                    | "inspect_request"
                    | "stop_inspection"
            ) {
                local(invoke)
            } else {
                client::forward(invoke)
            }
        })
        .build(context);
    let app = result.unwrap_or_else(|e| {
        eprintln!("Clearpath UI: {e}");
        std::process::exit(1);
    });
    app.run(move |app, event| match event {
        tauri::RunEvent::Reopen { .. } => tray::idle::show(app, None),
        tauri::RunEvent::Opened { urls } => {
            for url in urls {
                client::opened(url.to_string());
            }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == "main" => {
            tray::idle::on_main_destroyed(app);
            client::retire_if_empty(app);
        }
        tauri::RunEvent::ExitRequested { code: None, api, .. } => {
            api.prevent_exit();
            if !tray::idle::keep_running(app) {
                client::quit();
            }
        }
        tauri::RunEvent::Exit => drop(home.take()),
        _ => {}
    });
}
