//! One-time elevation to install / remove the bundled helper (macOS admin prompt, Windows UAC).
use crate::platform::process::silent_command;
use std::path::PathBuf;

const HELPER_NAME: &str = if cfg!(windows) { "clearpath-helper.exe" } else { "clearpath-helper" };
const CORE_NAME: &str = if cfg!(windows) { "mihomo.exe" } else { "mihomo" };
#[cfg(target_os = "macos")]
const AUTH_PROMPT: &str = "澄径需要安装或更新网络服务来接管系统流量。之后开关 TUN 不再需要密码。";

/// Tauri places `externalBin` sidecars next to the app executable (dev builds share target/).
fn bundled() -> Result<(PathBuf, PathBuf), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("无法定位应用目录")?;
    let (helper, core) = (dir.join(HELPER_NAME), dir.join(CORE_NAME));
    if !helper.is_file() || !core.is_file() {
        return Err("当前构建未包含引擎组件（开发环境请先运行 node scripts/prepare-engine.mjs）".into());
    }
    Ok((helper, exe))
}

#[cfg(any(target_os = "macos", test))]
pub fn applescript_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

#[cfg(any(windows, test))]
pub fn powershell_literal(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[cfg(any(target_os = "macos", windows, test))]
fn cancelled(output: &str) -> bool {
    output.contains("-128") || output.contains("User canceled") || output.contains("canceled by the user")
}

#[cfg(target_os = "macos")]
fn elevated_script(helper: &std::path::Path, args: &str) -> String {
    format!(
        "do shell script (quoted form of {}) & {} with administrator privileges with prompt {}",
        applescript_string(&helper.to_string_lossy()),
        applescript_string(&format!(" {args}")),
        applescript_string(AUTH_PROMPT)
    )
}

#[cfg(target_os = "macos")]
async fn run_elevated(helper: &std::path::Path, args: String) -> Result<(), String> {
    let out = silent_command("/usr/bin/osascript")
        .arg("-e")
        .arg(elevated_script(helper, &args))
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(())
    } else if cancelled(&text) {
        Err("已取消授权".into())
    } else {
        Err(crate::validate::label(text.trim()).chars().take(240).collect())
    }
}

#[cfg(windows)]
async fn run_elevated(helper: &std::path::Path, args: String) -> Result<(), String> {
    let script = format!(
        "$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value; \
         $p=Start-Process -FilePath {} -ArgumentList ({}).Replace('__SID__',$sid) -Verb RunAs -Wait -PassThru -WindowStyle Hidden; \
         exit $p.ExitCode",
        powershell_literal(&helper.to_string_lossy()),
        powershell_literal(&args)
    );
    let out = silent_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() {
        Ok(())
    } else if cancelled(&text) {
        Err("已取消授权".into())
    } else {
        Err(format!("安装网络服务失败（{}）", out.status.code().unwrap_or(-1)))
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
async fn run_elevated(_helper: &std::path::Path, _args: String) -> Result<(), String> {
    Err("当前平台暂不支持 TUN 引擎".into())
}

fn install_args(app_exe: &std::path::Path) -> String {
    let exe = app_exe.to_string_lossy();
    if cfg!(windows) {
        format!("install --sid __SID__ --app-exe \"{exe}\"")
    } else {
        // SAFETY: getuid has no preconditions and cannot fail.
        #[cfg(unix)]
        let uid = unsafe { libc::getuid() };
        #[cfg(not(unix))]
        let uid = 0;
        format!("install --uid {uid} --app-exe {}", shell_quote(&exe))
    }
}

pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub async fn install() -> Result<(), String> {
    let (helper, exe) = bundled()?;
    run_elevated(&helper, install_args(&exe)).await
}

pub async fn uninstall() -> Result<(), String> {
    let (helper, _) = bundled()?;
    run_elevated(&helper, "uninstall".into()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_paths_for_applescript_shell_and_powershell() {
        assert_eq!(applescript_string(r#"/A "b"\c"#), r#""/A \"b\"\\c""#);
        assert_eq!(shell_quote("/Apps/it's.app"), r"'/Apps/it'\''s.app'");
        assert_eq!(powershell_literal("C:\\O'Neil"), "'C:\\O''Neil'");
        assert!(cancelled("execution error: User canceled. (-128)"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_install_passes_uid_and_quoted_app_path() {
        let args = install_args(std::path::Path::new("/Applications/Clear path.app/Contents/MacOS/x"));
        assert!(args.starts_with("install --uid ") && args.ends_with("--app-exe '/Applications/Clear path.app/Contents/MacOS/x'"));
        let script = elevated_script(std::path::Path::new("/A/clearpath-helper"), &args);
        assert!(script.starts_with("do shell script (quoted form of \"/A/clearpath-helper\") & \" install --uid "));
        assert!(script.contains("with administrator privileges with prompt \"澄径需要安装"));
    }
}
