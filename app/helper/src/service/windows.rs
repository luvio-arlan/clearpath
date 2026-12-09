use super::InstallArgs;
use crate::paths::{self, SERVICE_NAME};
use crate::sys::{self, InstallRecord};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use tokio::sync::Notify;
use windows_sys::Win32::Foundation::{ERROR_CALL_NOT_IMPLEMENTED, NO_ERROR};
use windows_sys::Win32::System::Services::{
    RegisterServiceCtrlHandlerExW, SetServiceStatus, StartServiceCtrlDispatcherW, SERVICE_ACCEPT_SHUTDOWN,
    SERVICE_ACCEPT_STOP, SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SHUTDOWN, SERVICE_CONTROL_STOP, SERVICE_RUNNING,
    SERVICE_STATUS, SERVICE_STATUS_CURRENT_STATE, SERVICE_STOPPED, SERVICE_STOP_PENDING, SERVICE_TABLE_ENTRYW,
    SERVICE_WIN32_OWN_PROCESS,
};

static STOP: OnceLock<Arc<Notify>> = OnceLock::new();
static STATUS_HANDLE: AtomicUsize = AtomicUsize::new(0);

fn sc_path() -> String {
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{system}\System32\sc.exe")
}

fn sc(args: &[&str]) -> bool {
    sys::tool_blocking(&sc_path()).args(args).output().is_ok_and(|o| o.status.success())
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn copy_with_retry(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    let mut last = String::new();
    for _ in 0..20 {
        match std::fs::copy(src, dst) {
            Ok(_) => return Ok(()),
            Err(e) => last = e.to_string(),
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    Err(format!("复制 {} 失败：{last}", src.display()))
}

fn copy_bundled_geodata(src_dir: &std::path::Path) {
    let candidates = [src_dir.join("geodata"), src_dir.to_path_buf()];
    for name in paths::GEODATA_FILES {
        if let Some(src) = candidates.iter().map(|d| d.join(name)).find(|p| p.is_file()) {
            let _ = std::fs::copy(&src, paths::install_dir().join(name));
            let _ = std::fs::copy(&src, paths::state_dir().join(name));
        }
    }
}

pub fn install(args: &InstallArgs) -> Result<(), String> {
    let sid = args.user_sid.clone().ok_or("缺少安装用户 SID")?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let src_dir = exe.parent().ok_or("无法定位安装包目录")?;
    let src_core = src_dir.join(paths::CORE_BIN_NAME);
    sys::verify_core(&src_core)?;

    let existed = sc(&["query", SERVICE_NAME]);
    if existed {
        sc(&["stop", SERVICE_NAME]);
    }
    std::fs::create_dir_all(paths::install_dir()).map_err(|e| e.to_string())?;
    copy_with_retry(&exe, &paths::helper_bin())?;
    copy_with_retry(&src_core, &paths::core_bin())?;
    sys::verify_core(&paths::core_bin())?;
    let record = InstallRecord {
        user_sid: sid,
        app_exe: args.app_exe.clone().unwrap_or_default(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        ..InstallRecord::default()
    };
    let json = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    sys::write_private(&paths::install_record(), &json).map_err(|e| e.to_string())?;
    sys::ensure_private_dir(&paths::state_dir()).map_err(|e| e.to_string())?;
    copy_bundled_geodata(src_dir);

    let bin = format!("\"{}\" run", paths::helper_bin().display());
    let created = if existed {
        sc(&["config", SERVICE_NAME, "binPath=", &bin, "start=", "auto"])
    } else {
        sc(&["create", SERVICE_NAME, "binPath=", &bin, "start=", "auto", "obj=", "LocalSystem", "DisplayName=", "Clearpath Helper"])
    };
    if !created {
        return Err("注册 Windows 服务失败".into());
    }
    sc(&["failure", SERVICE_NAME, "reset=", "86400", "actions=", "restart/2000/restart/5000/restart/10000"]);
    if !sc(&["start", SERVICE_NAME]) {
        return Err("启动 Windows 服务失败".into());
    }
    Ok(())
}

pub fn uninstall() -> Result<(), String> {
    sc(&["stop", SERVICE_NAME]);
    sc(&["delete", SERVICE_NAME]);
    std::thread::sleep(std::time::Duration::from_millis(800));
    let _ = std::fs::remove_dir_all(paths::install_dir());
    Ok(())
}

/// A running service cannot delete its own image: unregister now, drop data and the kernel,
/// and leave the helper exe for the next elevated install/uninstall (or reboot) to replace.
pub fn remove_self() {
    sc(&["delete", SERVICE_NAME]);
    let _ = std::fs::remove_dir_all(paths::state_dir());
    let _ = std::fs::remove_file(paths::core_bin());
    let _ = std::fs::remove_file(paths::install_record());
}

fn report(state: SERVICE_STATUS_CURRENT_STATE) {
    let handle = STATUS_HANDLE.load(Ordering::SeqCst);
    if handle == 0 {
        return;
    }
    let status = SERVICE_STATUS {
        dwServiceType: SERVICE_WIN32_OWN_PROCESS,
        dwCurrentState: state,
        dwControlsAccepted: if state == SERVICE_RUNNING { SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN } else { 0 },
        dwWin32ExitCode: NO_ERROR,
        dwServiceSpecificExitCode: 0,
        dwCheckPoint: 0,
        dwWaitHint: if state == SERVICE_STOP_PENDING { 8000 } else { 0 },
    };
    // SAFETY: handle came from RegisterServiceCtrlHandlerExW and stays valid for the process.
    unsafe { SetServiceStatus(handle as _, &status) };
}

unsafe extern "system" fn handler(control: u32, _: u32, _: *mut std::ffi::c_void, _: *mut std::ffi::c_void) -> u32 {
    match control {
        SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
            report(SERVICE_STOP_PENDING);
            if let Some(stop) = STOP.get() {
                stop.notify_one();
            }
            NO_ERROR
        }
        SERVICE_CONTROL_INTERROGATE => NO_ERROR,
        _ => ERROR_CALL_NOT_IMPLEMENTED,
    }
}

unsafe extern "system" fn service_main(_argc: u32, _argv: *mut windows_sys::core::PWSTR) {
    let name = wide(SERVICE_NAME);
    // SAFETY: `name` is NUL-terminated; `handler` is a 'static extern fn.
    let handle = unsafe { RegisterServiceCtrlHandlerExW(name.as_ptr(), Some(handler), std::ptr::null()) };
    STATUS_HANDLE.store(handle as usize, Ordering::SeqCst);
    report(SERVICE_RUNNING);
    let stop = Arc::clone(STOP.get_or_init(|| Arc::new(Notify::new())));
    if let Ok(rt) = super::runtime() {
        let _ = rt.block_on(super::daemon(stop));
    }
    report(SERVICE_STOPPED);
}

pub fn run_service() -> Result<(), String> {
    let mut name = wide(SERVICE_NAME);
    let table = [
        SERVICE_TABLE_ENTRYW { lpServiceName: name.as_mut_ptr(), lpServiceProc: Some(service_main) },
        SERVICE_TABLE_ENTRYW { lpServiceName: std::ptr::null_mut(), lpServiceProc: None },
    ];
    // SAFETY: the table is NUL-entry terminated and outlives the blocking dispatcher call.
    if unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    Ok(())
}
