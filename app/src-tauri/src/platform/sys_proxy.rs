use serde::Serialize;

const DEFAULT_BYPASS_MACOS: [&str; 11] = [
    "127.0.0.1",
    "localhost",
    "*.local",
    "169.254/16",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "100.64.0.0/10",
    "*.lan",
    "*.home.arpa",
    "captive.apple.com",
];

#[cfg(any(windows, test))]
const DEFAULT_BYPASS_WIN: [&str; 8] = [
    "localhost",
    "127.*",
    "10.*",
    "172.16.*",
    "192.168.*",
    "169.254.*",
    "*.local",
    "<local>",
];

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SysProxyState {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
}

#[cfg(any(target_os = "macos", test))]
pub fn parse_scutil_proxy(output: &str) -> SysProxyState {
    let field = |key: &str| -> Option<String> {
        output.lines().find_map(|line| {
            let trimmed = line.trim();
            let rest = trimmed.strip_prefix(key)?;
            let val = rest.trim_start().strip_prefix(':')?.trim();
            (!val.is_empty()).then(|| val.to_string())
        })
    };
    let http_on = field("HTTPEnable").as_deref() == Some("1");
    let https_on = field("HTTPSEnable").as_deref() == Some("1");
    let socks_on = field("SOCKSEnable").as_deref() == Some("1");
    if http_on {
        return SysProxyState {
            enabled: true,
            host: field("HTTPProxy").unwrap_or_default(),
            port: field("HTTPPort").and_then(|p| p.parse().ok()).unwrap_or(0),
        };
    }
    if https_on {
        return SysProxyState {
            enabled: true,
            host: field("HTTPSProxy").unwrap_or_default(),
            port: field("HTTPSPort").and_then(|p| p.parse().ok()).unwrap_or(0),
        };
    }
    if socks_on {
        return SysProxyState {
            enabled: true,
            host: field("SOCKSProxy").unwrap_or_default(),
            port: field("SOCKSPort").and_then(|p| p.parse().ok()).unwrap_or(0),
        };
    }
    SysProxyState::default()
}

#[cfg(any(target_os = "macos", test))]
fn parse_network_services(output: &str) -> Vec<String> {
    output
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .map(String::from)
        .collect()
}

#[cfg(any(windows, test))]
pub fn parse_win_proxy_server(raw: &str) -> (String, u16) {
    let trimmed = raw.trim();
    let candidate = trimmed
        .split(';')
        .find_map(|part| part.strip_prefix("http=").or_else(|| part.strip_prefix("https=")))
        .unwrap_or_else(|| trimmed.split(';').next().unwrap_or(trimmed));
    let no_scheme = candidate
        .strip_prefix("http://")
        .or_else(|| candidate.strip_prefix("https://"))
        .or_else(|| candidate.strip_prefix("socks="))
        .unwrap_or(candidate);
    match no_scheme.rsplit_once(':') {
        Some((h, p)) => (h.trim().to_string(), p.trim().parse().unwrap_or(0)),
        None => (no_scheme.trim().to_string(), 0),
    }
}

pub fn build_bypass_list(extra: &[String], windows: bool) -> Vec<String> {
    let mut out: Vec<String> = if windows {
        #[cfg(any(windows, test))]
        {
            DEFAULT_BYPASS_WIN.iter().map(|s| (*s).to_string()).collect()
        }
        #[cfg(not(any(windows, test)))]
        {
            Vec::new()
        }
    } else {
        DEFAULT_BYPASS_MACOS.iter().map(|s| (*s).to_string()).collect()
    };
    for item in extra {
        let s = item.trim();
        if !s.is_empty() && !out.iter().any(|existing| existing.eq_ignore_ascii_case(s)) {
            out.push(s.to_string());
        }
    }
    out
}

fn points_to(state: &SysProxyState, port: u16) -> bool {
    let loopback = state.host == "127.0.0.1" || state.host.eq_ignore_ascii_case("localhost");
    state.enabled && loopback && state.port == port
}

pub fn foreign_conflict_from(state: &SysProxyState, expected_port: u16) -> Option<String> {
    if !state.enabled || state.port == 0 || points_to(state, expected_port) {
        return None;
    }
    Some(format!(
        "检测到系统代理正指向 {}:{}（非澄径端口 {}），可能导致应用流量未经过澄径。",
        if state.host.is_empty() { "未知主机" } else { &state.host },
        state.port,
        expected_port
    ))
}

#[cfg(target_os = "macos")]
async fn run_tool(program: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = super::process::silent_command(program);
    cmd.args(args).kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output())
        .await
        .map_err(|_| format!("{program} 超时"))?
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(target_os = "macos")]
pub async fn current() -> SysProxyState {
    match run_tool("/usr/sbin/scutil", &["--proxy"]).await {
        Ok(text) => parse_scutil_proxy(&text),
        Err(_) => SysProxyState::default(),
    }
}

// 只关闭指向本引擎端口的系统代理，绝不误关 Clash Verge 等其它客户端设置的代理。
pub async fn set(enable: bool, port: u16, extra_bypass: &[String]) -> Result<SysProxyState, String> {
    if !enable {
        let now = current().await;
        if !points_to(&now, port) {
            return Ok(now);
        }
    }
    apply(enable, port, extra_bypass).await
}

#[cfg(target_os = "macos")]
async fn apply(enable: bool, port: u16, extra_bypass: &[String]) -> Result<SysProxyState, String> {
    let raw_services = run_tool("/usr/sbin/networksetup", &["-listallnetworkservices"]).await?;
    let services = parse_network_services(&raw_services);
    if services.is_empty() {
        return Err("未找到可用的 macOS 网络服务".into());
    }
    let port_str = port.to_string();
    let bypass = build_bypass_list(extra_bypass, false);
    let mut handles = Vec::with_capacity(services.len());
    for svc in services {
        let port_str = port_str.clone();
        let bypass = bypass.clone();
        handles.push(tokio::spawn(async move {
            if enable {
                let a1 = ["-setwebproxy", svc.as_str(), "127.0.0.1", port_str.as_str()];
                let a2 = ["-setsecurewebproxy", svc.as_str(), "127.0.0.1", port_str.as_str()];
                let a3 = ["-setsocksfirewallproxy", svc.as_str(), "127.0.0.1", port_str.as_str()];
                let mut b_args = vec!["-setproxybypassdomains".to_string(), svc.clone()];
                b_args.extend(bypass);
                let b_refs: Vec<&str> = b_args.iter().map(String::as_str).collect();
                let (r1, r2, r3, _) = tokio::join!(
                    run_tool("/usr/sbin/networksetup", &a1),
                    run_tool("/usr/sbin/networksetup", &a2),
                    run_tool("/usr/sbin/networksetup", &a3),
                    run_tool("/usr/sbin/networksetup", &b_refs),
                );
                r1.and(r2).and(r3)
            } else {
                let a1 = ["-setwebproxystate", svc.as_str(), "off"];
                let a2 = ["-setsecurewebproxystate", svc.as_str(), "off"];
                let a3 = ["-setsocksfirewallproxystate", svc.as_str(), "off"];
                let (r1, r2, r3) = tokio::join!(
                    run_tool("/usr/sbin/networksetup", &a1),
                    run_tool("/usr/sbin/networksetup", &a2),
                    run_tool("/usr/sbin/networksetup", &a3),
                );
                r1.and(r2).and(r3)
            }
        }));
    }
    let mut applied = 0usize;
    let mut last_err = String::new();
    for handle in handles {
        match handle.await {
            Ok(Ok(_)) => applied += 1,
            Ok(Err(e)) => last_err = e,
            Err(e) => last_err = e.to_string(),
        }
    }
    if applied == 0 {
        return Err(if last_err.is_empty() { "设置系统代理失败".into() } else { last_err });
    }
    Ok(current().await)
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_READ, KEY_WRITE, REG_DWORD, REG_SZ,
    };

    const SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_dword(key: HKEY, name: &str) -> u32 {
        let mut val: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let wname = wide(name);
        let status = unsafe {
            RegQueryValueExW(key, wname.as_ptr(), null_mut(), null_mut(), (&mut val as *mut u32).cast(), &mut size)
        };
        if status == 0 { val } else { 0 }
    }

    fn read_sz(key: HKEY, name: &str) -> String {
        let wname = wide(name);
        let mut buf = vec![0u16; 512];
        let mut size = (buf.len() * 2) as u32;
        let status = unsafe {
            RegQueryValueExW(key, wname.as_ptr(), null_mut(), null_mut(), buf.as_mut_ptr().cast(), &mut size)
        };
        if status != 0 {
            return String::new();
        }
        let len = (size as usize / 2).min(buf.len());
        let end = buf[..len].iter().position(|&c| c == 0).unwrap_or(len);
        String::from_utf16_lossy(&buf[..end])
    }

    pub fn current_sync() -> SysProxyState {
        let mut hkey: HKEY = null_mut();
        let sub = wide(SUBKEY);
        if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return SysProxyState::default();
        }
        let enabled = read_dword(hkey, "ProxyEnable") != 0;
        let server = read_sz(hkey, "ProxyServer");
        unsafe { RegCloseKey(hkey) };
        if !enabled {
            return SysProxyState::default();
        }
        let (host, port) = parse_win_proxy_server(&server);
        SysProxyState { enabled, host, port }
    }

    pub fn set_sync(enable: bool, port: u16, extra_bypass: &[String]) -> Result<SysProxyState, String> {
        let mut hkey: HKEY = null_mut();
        let sub = wide(SUBKEY);
        let open = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_WRITE, &mut hkey) };
        if open != 0 {
            return Err(format!("打开系统代理注册表失败（{open}）"));
        }
        let flag: u32 = u32::from(enable);
        let w_enable = wide("ProxyEnable");
        let r1 = unsafe {
            RegSetValueExW(hkey, w_enable.as_ptr(), 0, REG_DWORD, (&flag as *const u32).cast(), 4)
        };
        let mut r2 = 0;
        if enable {
            let server = wide(&format!("127.0.0.1:{port}"));
            let w_server = wide("ProxyServer");
            let override_str = wide(&build_bypass_list(extra_bypass, true).join(";"));
            let w_override = wide("ProxyOverride");
            unsafe {
                r2 = RegSetValueExW(
                    hkey,
                    w_server.as_ptr(),
                    0,
                    REG_SZ,
                    server.as_ptr().cast(),
                    (server.len() * 2) as u32,
                );
                let _ = RegSetValueExW(
                    hkey,
                    w_override.as_ptr(),
                    0,
                    REG_SZ,
                    override_str.as_ptr().cast(),
                    (override_str.len() * 2) as u32,
                );
            }
        }
        unsafe {
            RegCloseKey(hkey);
            InternetSetOptionW(null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, null_mut(), 0);
            InternetSetOptionW(null_mut(), INTERNET_OPTION_REFRESH, null_mut(), 0);
        }
        if r1 != 0 || r2 != 0 {
            return Err("写入系统代理设置失败".into());
        }
        Ok(current_sync())
    }
}

#[cfg(windows)]
pub async fn current() -> SysProxyState {
    tokio::task::spawn_blocking(win_impl::current_sync)
        .await
        .unwrap_or_default()
}

#[cfg(windows)]
async fn apply(enable: bool, port: u16, extra_bypass: &[String]) -> Result<SysProxyState, String> {
    let extra = extra_bypass.to_vec();
    tokio::task::spawn_blocking(move || win_impl::set_sync(enable, port, &extra))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn current() -> SysProxyState {
    SysProxyState::default()
}

#[cfg(not(any(target_os = "macos", windows)))]
async fn apply(_enable: bool, _port: u16, _extra_bypass: &[String]) -> Result<SysProxyState, String> {
    Err("当前平台暂不支持自动设置系统代理".into())
}

pub async fn foreign_proxy_conflict(expected_port: u16) -> Option<String> {
    let state = current().await;
    foreign_conflict_from(&state, expected_port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scutil_and_windows_proxy_formats() {
        let on = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7897\n  HTTPProxy : 127.0.0.1\n}\n";
        let st = parse_scutil_proxy(on);
        assert_eq!(st, SysProxyState { enabled: true, host: "127.0.0.1".into(), port: 7897 });
        assert_eq!(foreign_conflict_from(&st, 7897), None);
        assert!(foreign_conflict_from(&st, 7890).is_some());
        assert!(points_to(&st, 7897));
        assert!(!points_to(&st, 7890), "never release another client's proxy");
        let lan = SysProxyState { enabled: true, host: "10.0.0.2".into(), port: 7897 };
        assert!(!points_to(&lan, 7897));
        assert!(!points_to(&SysProxyState::default(), 7897));

        let off = "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  SOCKSEnable : 0\n}\n";
        assert!(!parse_scutil_proxy(off).enabled);

        assert_eq!(parse_win_proxy_server("127.0.0.1:7897"), ("127.0.0.1".into(), 7897));
        assert_eq!(parse_win_proxy_server("http=127.0.0.1:8080;https=127.0.0.1:8080"), ("127.0.0.1".into(), 8080));
        assert_eq!(parse_network_services("Header\nWi-Fi\n*Bluetooth PAN\nEthernet\n"), ["Wi-Fi", "Ethernet"]);
        assert!(build_bypass_list(&["*.corp.com".into()], false).contains(&"*.corp.com".into()));
    }
}
