//! Install / uninstall / daemon entry per platform. `install` and `uninstall` run elevated once
//! (admin prompt / UAC); afterwards the app talks to the running service without a password.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use crate::kernel;
use crate::sanitize::Controller;
use crate::server::{self, Ctx};
use std::sync::Arc;
use tokio::sync::Notify;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct InstallArgs {
    pub uid: Option<u32>,
    pub user_sid: Option<String>,
    pub app_exe: Option<String>,
}

pub fn parse_install_args(args: &[String]) -> Result<InstallArgs, String> {
    let mut out = InstallArgs::default();
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let value = it.next().ok_or_else(|| format!("{flag} 缺少取值"))?;
        match flag.as_str() {
            "--uid" => out.uid = Some(value.parse().map_err(|_| "无效的 uid")?),
            "--sid" => out.user_sid = Some(value.clone()),
            "--app-exe" => out.app_exe = Some(value.clone()),
            other => return Err(format!("未知参数 {other}")),
        }
    }
    Ok(out)
}

pub fn install(args: &InstallArgs) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let res = macos::install(args);
    #[cfg(windows)]
    let res = windows::install(args);
    #[cfg(not(any(target_os = "macos", windows)))]
    let res = {
        let _ = args;
        Err("当前平台暂不支持网络服务".to_string())
    };
    res
}

pub fn uninstall() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let res = macos::uninstall();
    #[cfg(windows)]
    let res = windows::uninstall();
    #[cfg(not(any(target_os = "macos", windows)))]
    let res = Err("当前平台暂不支持网络服务".to_string());
    res
}

pub fn run() -> Result<(), String> {
    #[cfg(windows)]
    let res = windows::run_service();
    #[cfg(unix)]
    let res = {
        let stop = Arc::new(Notify::new());
        runtime()?.block_on(async {
            let signal_stop = Arc::clone(&stop);
            tokio::spawn(async move {
                use tokio::signal::unix::{signal, SignalKind};
                if let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) {
                    tokio::select! {
                        _ = term.recv() => {}
                        _ = int.recv() => {}
                    }
                }
                signal_stop.notify_one();
            });
            daemon(stop).await
        })
    };
    res
}

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|e| e.to_string())
}

fn pick_controller() -> Result<Controller, String> {
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map_err(|e| e.to_string())?
        .port();
    Ok(Controller { addr: format!("127.0.0.1:{port}"), secret: crate::sys::random_hex(24)? })
}

/// Serves until `stop` fires (signal / SCM stop) or an Uninstall request was answered.
async fn daemon(stop: Arc<Notify>) -> Result<(), String> {
    let record = crate::sys::load_install_record().ok_or("缺少安装记录，请重新安装网络服务")?;
    let core = kernel::spawn(pick_controller()?);
    let ctx = Arc::new(Ctx { core: core.clone(), record, uninstall: Notify::new() });
    let removing = tokio::select! {
        res = server::serve(Arc::clone(&ctx)) => {
            res.map_err(|e| e.to_string())?;
            false
        }
        () = stop.notified() => false,
        () = ctx.uninstall.notified() => true,
    };
    core.stop().await;
    if removing {
        remove_self();
    }
    Ok(())
}

fn remove_self() {
    #[cfg(target_os = "macos")]
    macos::remove_self();
    #[cfg(windows)]
    windows::remove_self();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_install_flags_strictly() {
        let args: Vec<String> = ["--uid", "501", "--app-exe", "/Applications/Clearpath.app"].map(String::from).to_vec();
        assert_eq!(
            parse_install_args(&args),
            Ok(InstallArgs { uid: Some(501), user_sid: None, app_exe: Some("/Applications/Clearpath.app".into()) })
        );
        assert!(parse_install_args(&["--uid".into()]).is_err());
        assert!(parse_install_args(&["--uid".into(), "root".into()]).is_err());
        assert!(parse_install_args(&["--exec".into(), "x".into()]).is_err());
    }
}
