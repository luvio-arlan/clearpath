//! 冒烟模式 `--smoke [--smoke-out <file>]`：启动到主窗口首帧，静置后采样服务与界面宿主的合计 CPU 与常驻内存，写出 JSON 并退出。
//! 持久化目录重定向到临时目录，不读写用户配置；不注册单实例、深链与全局快捷键，可与正在运行的实例并存。

use crate::platform::process_stats;
use crate::tray::PopoverMode;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const SETTLE: Duration = Duration::from_secs(5);
const IDLE_WINDOW: Duration = Duration::from_secs(10);
const FIRST_PAINT_TIMEOUT: Duration = Duration::from_secs(90);

static GENERATION: OnceLock<u64> = OnceLock::new();

pub fn split() -> bool {
    active() && std::env::args().any(|v| v == "--smoke-split")
}

pub fn set_generation(generation: u64) {
    let _ = GENERATION.set(generation);
}

static START: OnceLock<Instant> = OnceLock::new();
static OUT: OnceLock<PathBuf> = OnceLock::new();
static MEASURING: AtomicBool = AtomicBool::new(false);
static MAIN_REPAINTED: AtomicBool = AtomicBool::new(false);
static PANEL_PAINTED: AtomicBool = AtomicBool::new(false);
static DONE: AtomicBool = AtomicBool::new(false);

pub fn mark_process_start() {
    START.get_or_init(Instant::now);
}

/// 命令行要求冒烟模式时返回结果文件路径。
pub fn requested() -> Option<PathBuf> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !args.iter().any(|a| a == "--smoke") {
        return None;
    }
    let explicit = args.iter().position(|a| a == "--smoke-out").and_then(|i| args.get(i + 1));
    Some(explicit.map_or_else(|| std::env::temp_dir().join("clearpath-smoke.json"), PathBuf::from))
}

pub fn enable(out: PathBuf) -> std::io::Result<crate::storage::SmokeHome> {
    let home = crate::storage::isolate_home_in_temp()?;
    OUT.set(out).map_err(|_| std::io::Error::other("smoke output already set"))?;
    Ok(home)
}

// 仅冒烟模式可延长空闲采样，供同机长时对照使用。发布门禁保持默认值。
fn idle_window() -> Duration {
    let mut args = std::env::args().skip_while(|arg| arg != "--smoke-idle-secs");
    args.nth(1).and_then(|v| v.parse::<u64>().ok())
        .filter(|secs| (10..=90_000).contains(secs))
        .map_or(IDLE_WINDOW, Duration::from_secs)
}

pub fn active() -> bool {
    OUT.get().is_some()
}

/// 前端首帧回报。平时只写一行启动耗时日志；冒烟模式下以主窗口首帧为起点测空闲开销。
pub fn on_first_paint(app: &AppHandle, view: &str) {
    let first_paint_ms = process_stats::since_launch().or_else(|| START.get().map(Instant::elapsed)).unwrap_or_default().as_millis();
    crate::storage::log::record("info", &format!("startup: {view} first paint after {first_paint_ms} ms"));
    if view == "popover" && active() {
        PANEL_PAINTED.store(true, Ordering::SeqCst);
    }
    if view != "main" || !active() {
        return;
    }
    if MEASURING.swap(true, Ordering::SeqCst) {
        MAIN_REPAINTED.store(true, Ordering::SeqCst);
        return;
    }
    let check_panel = std::env::args().any(|v| v == "--smoke-tray");
    if check_panel {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::tray::toggle_popover_at(&handle, 360., 0., 32., 22., crate::tray::PopoverMode::Hover);
        });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SETTLE);
        if split() {
            if GENERATION.get() == Some(&1) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
                std::thread::sleep(Duration::from_secs(35));
                finish(&app, serde_json::json!({"ok":false,"error":"first UI was not reclaimed"}));
                return;
            }
            if GENERATION.get() != Some(&2) || !PANEL_PAINTED.load(Ordering::SeqCst) {
                finish(&app, serde_json::json!({"ok":false,"error":"cold panel or second UI did not paint"}));
                return;
            }
        }
        if check_panel && !panel_ready(&app, PopoverMode::Hover) {
            finish(&app, serde_json::json!({ "ok": false, "error": "hover content not visible" }));
            return;
        }
        if std::env::args().any(|v| v == "--smoke-cycle") {
            if let Err(error) = exercise_reopen(&app) {
                finish(&app, serde_json::json!({ "ok": false, "error": error }));
                return;
            }
        }
        let before = process_stats::with_service();
        let window = Instant::now();
        let idle = idle_window();
        std::thread::sleep(idle);
        let after = process_stats::with_service();
        let wall = window.elapsed().as_secs_f64();
        let report = match (before, after) {
            (Some(b), Some(a)) => serde_json::json!({
                "ok": true,
                "firstPaintMs": first_paint_ms,
                "idleCpuPercent": (a.cpu.saturating_sub(b.cpu).as_secs_f64() / wall * 100.0 * 100.0).round() / 100.0,
                "residentBytes": a.resident_bytes,
                "idleWindowSecs": idle.as_secs(),
            }),
            _ => serde_json::json!({ "ok": false, "error": "process stats unavailable" }),
        };
        if check_panel && !PANEL_PAINTED.load(Ordering::SeqCst) {
            finish(&app, serde_json::json!({"ok":false,"error":"tray did not paint"}));
        } else {
            finish(&app, report);
        }
    });
}

// A WKWebView with a 0 × 0 viewport still emits requestAnimationFrame and a first paint.
// Verify the displayed panel's size, content and hit testing using only booleans.
fn panel_ready(app: &AppHandle, mode: PopoverMode) -> bool {
    let Some(pop) = app.get_webview_window("popover") else { return false };
    let (w, h) = mode.logical_size();
    let script = format!(r#"(() => {{
      const shell = document.querySelector('.tray-shell[data-state="open"]');
      if (!shell || shell.inert || shell.dataset.mode !== '{}' || Math.abs(innerWidth - {w}) > 1 ||
          Math.abs(innerHeight - {h}) > 1 || Number(getComputedStyle(shell).opacity) < .95 ||
          !shell.innerText.trim() || !shell.contains(document.elementFromPoint(innerWidth/2,innerHeight/2))) return false;
      if (shell.dataset.mode === 'hover') return Boolean(shell.querySelector('svg'));
      return [...shell.querySelectorAll('button:not(:disabled)')].some(b => {{
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
      }});
    }})()"#, mode.as_str());
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    pop.eval_with_callback(script, move |result| { let _ = send.try_send(result == "true"); }).is_ok()
        && recv.recv_timeout(Duration::from_secs(2)).unwrap_or(false)
}

fn open_panel(app: &AppHandle, mode: PopoverMode) -> Result<(), &'static str> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        crate::tray::toggle_popover_at(&handle, 360., 0., 32., 22., mode);
    }).map_err(|_| "cannot open panel")?;
    for _ in 0..15 {
        std::thread::sleep(Duration::from_millis(250));
        if panel_ready(app, mode) {
            return Ok(());
        }
        if !app.get_webview_window("popover").is_some_and(|view| view.is_visible().unwrap_or(false)) {
            return Err("panel dismissed during interactive check");
        }
    }
    Err("panel content missing or not interactive")
}

// Exercise the normal close path, including the frontend permission and Wry last-window exit.
fn exercise_reopen(app: &AppHandle) -> Result<(), &'static str> {
    let wait_for = |check: &dyn Fn() -> bool| {
        for _ in 0..350 {
            if check() { return true; }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    };
    let panel = std::env::args().any(|v| v == "--smoke-tray");
    if panel {
        open_panel(app, PopoverMode::Hud)?;
        open_panel(app, PopoverMode::Menu)?;
    }
    for mode in [PopoverMode::Hud, PopoverMode::Menu] {
        crate::tray::hide_popover_animated(app);
        let main = app.get_webview_window("main").ok_or("missing main window")?;
        MAIN_REPAINTED.store(false, Ordering::SeqCst);
        main.close().map_err(|_| "close failed")?;
        drop(main);
        if !wait_for(&|| app.webview_windows().is_empty()) {
            return Err(if app.get_webview_window("main").is_some() {
                "idle main did not retire"
            } else {
                "hidden panel did not release its webview"
            });
        }
        crate::tray::idle::show(app, None);
        if !wait_for(&|| MAIN_REPAINTED.load(Ordering::SeqCst)) {
            return Err("reopened main did not paint");
        }
        if panel {
            PANEL_PAINTED.store(false, Ordering::SeqCst);
            open_panel(app, mode)?;
            if !wait_for(&|| PANEL_PAINTED.load(Ordering::SeqCst)) {
                return Err("reopened panel did not paint");
            }
        }
        std::thread::sleep(SETTLE);
    }
    Ok(())
}

/// 首帧迟迟不来（白屏、前端崩溃）时按失败退出，避免 CI 挂死。
pub fn arm_timeout(app: &AppHandle) {
    if !active() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_PAINT_TIMEOUT);
        if !MEASURING.load(Ordering::SeqCst) {
            let error = format!("main window did not report a first paint within {} s", FIRST_PAINT_TIMEOUT.as_secs());
            finish(&app, serde_json::json!({ "ok": false, "error": error }));
        }
    });
}

fn finish(app: &AppHandle, mut report: serde_json::Value) {
    if DONE.swap(true, Ordering::SeqCst) {
        return;
    }
    report["version"] = env!("CARGO_PKG_VERSION").into();
    if split() { report["uiGeneration"] = GENERATION.get().copied().into(); }
    report["os"] = std::env::consts::OS.into();
    report["arch"] = std::env::consts::ARCH.into();
    let ok = report["ok"].as_bool().unwrap_or(false);
    let written = match OUT.get().map(|out| crate::storage::write_report(out, &format!("{report}\n"))) {
        Some(Ok(())) => true,
        Some(Err(e)) => {
            crate::storage::log::record("error", &format!("smoke: cannot write result: {e}"));
            false
        }
        None => false,
    };
    app.exit(if ok && written { 0 } else { 1 });
}

#[cfg(test)]
mod tests {
    #[test]
    fn process_stats_are_available_on_this_platform() {
        let s = crate::platform::process_stats::sample();
        assert!(s.is_some_and(|s| s.resident_bytes > 0));
    }
}
