#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod ai_bridge;
mod carrier_probe;
mod clock;
mod commands;
mod deep_link;
mod demo;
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
                storage::HISTORY_SAVE
                    .save_if_latest(gen, || storage::save_history_buckets(&buckets)),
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
    let mut smoke_home = smoke::requested().map(|out| {
        smoke::enable(out).unwrap_or_else(|err| {
            eprintln!("smoke: cannot prepare isolated data dir: {err}");
            std::process::exit(2);
        })
    });
    storage::log::install_panic_hook();
    storage::log::record(
        "info",
        concat!("clearpath v", env!("CARGO_PKG_VERSION"), " starting"),
    );
    let builder = tauri::Builder::default();
    // 冒烟模式要能与正在运行的实例并存，所以不注册单实例。
    let builder = if smoke::active() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(state) = app.try_state::<Arc<CockpitState>>() {
                tray::show_main_window_internal(app, &state);
            }
        }))
    };
    let builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(shortcuts::on_shortcut)
                .build(),
        )
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Native ISP Cockpit")
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(platform::window::compact_app_menu);
    let app = builder
        .setup(move |app| {
            storage::initialize()?;
            let state = Arc::new(CockpitState::new());
            app.manage(Arc::clone(&state));
            let (initial_theme, hotkeys) = {
                let s = state.settings.try_read()?;
                (s.theme.clone(), s.global_shortcuts)
            };
            platform::window::configure_main_window(app, &initial_theme);
            platform::power::install(app.handle(), Arc::clone(&state.poll_wake));
            tray::setup_tray_and_windows(app, Arc::clone(&state))?;
            engine::spawn(app.handle().clone(), Arc::clone(&state));
            engine::watchdog::spawn(Arc::clone(&state));
            poller::spawn_background_loops(app.handle().clone(), state);
            smoke::arm_timeout(app.handle());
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
        .on_window_event(|win, event| {
            if win.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    tray::collapse_to_tray_internal(win.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::approve_idle_release,
            commands::list_nodes,
            commands::get_recent_logs,
            commands::record_ui_error,
            commands::report_first_paint,
            commands::get_active_node_id,
            commands::set_active_node,
            commands::detect_current_exit_node,
            commands::upsert_node,
            commands::delete_node,
            commands::reorder_nodes,
            commands::rename_node,
            commands::get_latest_telemetry,
            commands::get_live_traffic_history,
            commands::get_cached_diagnostics,
            commands::get_history_24h,
            commands::get_stability_report,
            commands::trigger_refresh,
            commands::probe_ai_endpoints_cmd,
            commands::probe_carrier_quality_cmd,
            commands::run_leak_check_cmd,
            commands::probe_exit_profile_cmd,
            commands::run_ssh_audit_cmd,
            commands::run_ip_care_cmd,
            commands::get_intel_keys_status,
            commands::save_intel_keys,
            commands::run_local_wifi_diag_cmd,
            commands::run_wifi_safe_fix_cmd,
            commands::get_platform_info,
            commands::play_ui_sound,
            commands::get_settings,
            commands::update_settings,
            commands::check_github_release_cmd,
            commands::get_cached_release,
            commands::prepare_for_update,
            commands::open_main_tab,
            commands::collapse_to_tray,
            commands::popover_visibility,
            commands::hide_popover,
            commands::quit_app,
            commands::list_subscriptions,
            commands::import_subscription,
            commands::refresh_subscription,
            commands::update_subscription_quota,
            commands::delete_subscription,
            commands::import_subscription_nodes,
            commands::get_custom_config,
            commands::save_custom_config,
            commands::compose_clash_config,
            commands::export_clash_config,
            commands::engine_status,
            commands::engine_install_helper,
            commands::engine_uninstall_helper,
            commands::engine_start,
            commands::engine_stop,
            commands::engine_set_mode,
            commands::engine_set_tun,
            commands::engine_set_system_proxy,
            commands::proxy_catalog,
            commands::proxy_select,
            commands::proxy_test,
            commands::proxy_rules,
            commands::trace_route,
            commands::update_geo_data,
            commands::take_deep_link_import,
            commands::webdav_status,
            commands::webdav_save,
            commands::webdav_backup,
            commands::webdav_restore,
            commands::probe_node_exit,
            commands::lan_address,
            commands::inspect_request,
            commands::stop_inspection,
            commands::ai_bridge_status,
            commands::ai_bridge_grant,
            commands::ai_bridge_undo,
            commands::ai_bridge_set_enabled,
            commands::ai_bridge_install,
            commands::ai_bridge_uninstall,
            commands::proxy_connections,
            commands::proxy_close_connection,
            commands::proxy_close_connections,
            commands::proxy_close_all_connections,
            commands::proxy_kernel_logs
        ])
        .build(tauri::generate_context!());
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
        tauri::RunEvent::Reopen { .. } => {
            if let Some(state) = _app_handle.try_state::<Arc<CockpitState>>() {
                tray::show_main_window_internal(_app_handle, &state);
            }
        }
        tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } if label == "main" => {
            tray::idle::on_main_destroyed(_app_handle);
        }
        tauri::RunEvent::ExitRequested { code: None, api, .. } if tray::idle::keep_running(_app_handle) => {
            api.prevent_exit();
        }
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
