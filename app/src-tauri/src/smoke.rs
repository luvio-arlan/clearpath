//! 冒烟模式 `--smoke [--smoke-out <file>]`：启动到主窗口首帧，静置后采样主进程 CPU 与常驻内存，写出 JSON 并退出。
//! 持久化目录重定向到临时目录，不读写用户配置；不注册单实例、深链与全局快捷键，可与正在运行的实例并存。

use crate::platform::process_stats;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::AppHandle;

const SETTLE: Duration = Duration::from_secs(5);
const IDLE_WINDOW: Duration = Duration::from_secs(10);
const FIRST_PAINT_TIMEOUT: Duration = Duration::from_secs(90);

static START: OnceLock<Instant> = OnceLock::new();
static OUT: OnceLock<PathBuf> = OnceLock::new();
static MEASURING: AtomicBool = AtomicBool::new(false);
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

pub fn enable(out: PathBuf) -> std::io::Result<()> {
    crate::storage::isolate_home_in_temp(&format!("clearpath-smoke-{}", std::process::id()))?;
    if OUT.set(out).is_err() {
        crate::storage::log::record("warn", "smoke: output path set twice");
    }
    Ok(())
}

pub fn active() -> bool {
    OUT.get().is_some()
}

/// 前端首帧回报。平时只写一行启动耗时日志；冒烟模式下以主窗口首帧为起点测空闲开销。
pub fn on_first_paint(app: &AppHandle, view: &str) {
    let first_paint_ms = START.get().map_or(0, |s| s.elapsed().as_millis());
    crate::storage::log::record("info", &format!("startup: {view} first paint after {first_paint_ms} ms"));
    if view != "main" || !active() || MEASURING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SETTLE);
        let before = process_stats::sample();
        let window = Instant::now();
        std::thread::sleep(IDLE_WINDOW);
        let after = process_stats::sample();
        let wall = window.elapsed().as_secs_f64();
        let report = match (before, after) {
            (Some(b), Some(a)) => serde_json::json!({
                "ok": true,
                "firstPaintMs": first_paint_ms,
                "idleCpuPercent": (a.cpu.saturating_sub(b.cpu).as_secs_f64() / wall * 100.0 * 100.0).round() / 100.0,
                "residentBytes": a.resident_bytes,
                "idleWindowSecs": IDLE_WINDOW.as_secs(),
            }),
            _ => serde_json::json!({ "ok": false, "error": "process stats unavailable" }),
        };
        finish(&app, report);
    });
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
