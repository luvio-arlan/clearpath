use crate::platform::elevate;
use std::path::PathBuf;

const HELPER_NAME: &str = if cfg!(windows) {
    "clearpath-helper.exe"
} else {
    "clearpath-helper"
};
const CORE_NAME: &str = if cfg!(windows) {
    "mihomo.exe"
} else {
    "mihomo"
};

fn bundled() -> Result<(PathBuf, PathBuf), String> {
    if crate::smoke::active() {
        return Err("冒烟测试不允许变更系统网络服务".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("无法定位应用目录")?;
    let (helper, core) = (dir.join(HELPER_NAME), dir.join(CORE_NAME));
    if !helper.is_file() || !core.is_file() {
        return Err(
            "当前构建未包含引擎组件（开发环境请先运行 node scripts/prepare-engine.mjs）".into(),
        );
    }
    Ok((helper, exe))
}

pub async fn install(update: bool) -> Result<(), String> {
    let (helper, exe) = bundled()?;
    elevate::run_elevated(&helper, elevate::install_args(&exe), update).await
}

pub async fn uninstall() -> Result<(), String> {
    let (helper, _) = bundled()?;
    elevate::run_elevated(&helper, "uninstall".into(), false).await
}
