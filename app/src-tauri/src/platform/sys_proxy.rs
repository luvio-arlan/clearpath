use serde::Serialize;
#[cfg(target_os = "macos")]
use system_configuration::core_foundation::{
    base::CFType, dictionary::CFDictionary, number::CFNumber, string::CFString,
};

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
fn parse_scutil_proxy(output: &str) -> Vec<SysProxyState> {
    let field = |key: &str| -> Option<String> {
        output.lines().find_map(|line| {
            let trimmed = line.trim();
            let rest = trimmed.strip_prefix(key)?;
            let val = rest.trim_start().strip_prefix(':')?.trim();
            (!val.is_empty()).then(|| val.to_string())
        })
    };
    ["HTTP", "HTTPS", "SOCKS"].iter().map(|protocol| SysProxyState {
        enabled: field(&format!("{protocol}Enable")).as_deref() == Some("1"),
        host: field(&format!("{protocol}Proxy")).unwrap_or_default(),
        port: field(&format!("{protocol}Port")).and_then(|p| p.parse().ok()).unwrap_or(0),
    }).collect()
}

#[cfg(any(target_os = "macos", test))]
fn parse_service_proxy(output: &str) -> Result<SysProxyState, String> {
    let field = |key: &str| output.lines().find_map(|l| l.trim().strip_prefix(key).map(str::trim));
    match field("Enabled:") {
        Some("No") => Ok(SysProxyState::default()),
        Some("Yes") => Ok(SysProxyState {
            enabled: true,
            host: field("Server:").unwrap_or_default().into(),
            port: field("Port:").and_then(|s| s.parse().ok()).unwrap_or(0),
        }),
        _ => Err("无法识别网络服务的代理状态".into()),
    }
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
    if !state.enabled || points_to(state, expected_port) {
        return None;
    }
    Some("系统代理已由其他应用设置，请先关闭该代理后重试".into())
}

fn observed(states: &[SysProxyState], port: u16) -> Result<bool, String> {
    let matching = states.iter().filter(|s| points_to(s, port)).count();
    if matching == 0 {
        Ok(false)
    } else if matching == states.len() {
        Ok(true)
    } else {
        Err("仅部分协议指向澄径，请检查系统代理设置".into())
    }
}

pub async fn active(port: u16) -> Result<bool, String> {
    observed(&current().await?, port)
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
        Err(format!("{program} 执行失败（{}）", out.status))
    }
}

#[cfg(target_os = "macos")]
fn proxy_states(dict: &CFDictionary<CFString, CFType>) -> Option<Vec<SysProxyState>> {
    let number = |key: &str| match dict.find(CFString::new(key)) {
        Some(value) => value.downcast::<CFNumber>()?.to_i32(),
        None => Some(0),
    };
    ["HTTP", "HTTPS", "SOCKS"].iter().map(|protocol| {
        let host = match dict.find(CFString::new(&format!("{protocol}Proxy"))) {
            Some(value) => value.downcast::<CFString>()?.to_string(),
            None => String::new(),
        };
        Some(SysProxyState {
            enabled: number(&format!("{protocol}Enable"))? == 1,
            host,
            port: u16::try_from(number(&format!("{protocol}Port"))?).ok()?,
        })
    }).collect()
}

#[cfg(target_os = "macos")]
async fn current() -> Result<Vec<SysProxyState>, String> {
    tokio::time::timeout(std::time::Duration::from_secs(4), read_macos_proxy())
        .await
        .map_err(|_| "读取系统代理状态超时".to_string())?
}

#[cfg(target_os = "macos")]
async fn read_macos_proxy() -> Result<Vec<SysProxyState>, String> {
    // 系统调用超时后无法取消阻塞线程。最多保留一个；忙或读取失败时仍可用 scutil 回读。
    static READING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if let Ok(guard) = READING.try_lock() {
        let read = tokio::task::spawn_blocking(move || {
            let _guard = guard;
            let store = system_configuration::dynamic_store::SCDynamicStoreBuilder::new("Clearpath").build()?;
            proxy_states(&store.get_proxies()?)
        });
        if let Ok(Ok(Some(states))) = tokio::time::timeout(std::time::Duration::from_secs(1), read).await {
            return Ok(states);
        }
    }
    let text = run_tool("/usr/sbin/scutil", &["--proxy"]).await?;
    if !text.contains("<dictionary>") {
        return Err("无法读取系统代理状态".into());
    }
    Ok(parse_scutil_proxy(&text))
}

fn verify(enable: bool, reading: Result<bool, String>) -> Result<(), String> {
    if reading? == enable {
        Ok(())
    } else if enable {
        Err("系统代理写入后未指向澄径，请检查系统设置后重试".into())
    } else {
        Err("系统代理仍指向澄径，请检查系统设置后重试".into())
    }
}

pub async fn set(enable: bool, port: u16, extra_bypass: &[String]) -> Result<(), String> {
    if enable {
        if let Some(err) = foreign_proxy_conflict(port).await? {
            return Err(err);
        }
    }
    apply(enable, port, extra_bypass).await?;
    let mut reading = active(port).await;
    // macOS 动态存储在 networksetup 退出后仍可能短暂返回旧状态。
    for _ in 0..3 {
        if reading == Ok(enable) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        reading = active(port).await;
    }
    verify(enable, reading)
}

#[cfg(target_os = "macos")]
async fn apply_service(svc: &str, enable: bool, port: u16, bypass: &[String]) -> Result<(), String> {
    const TOOL: &str = "/usr/sbin/networksetup";
    let inspect = |option: &'static str| async move {
        let text = run_tool(TOOL, &[option, svc]).await?;
        parse_service_proxy(&text)
    };
    let (web, secure, socks) = tokio::try_join!(
        inspect("-getwebproxy"), inspect("-getsecurewebproxy"), inspect("-getsocksfirewallproxy")
    )?;
    if enable {
        for state in [&web, &secure, &socks] {
            if let Some(err) = foreign_conflict_from(state, port) {
                return Err(err);
            }
        }
        let mut args = vec!["-setproxybypassdomains", svc];
        args.extend(bypass.iter().map(String::as_str));
        run_tool(TOOL, &args).await?;
    }
    let change = |protocol: &'static str, state: SysProxyState| async move {
        if enable {
            run_tool(TOOL, &[&format!("-set{protocol}"), svc, "127.0.0.1", &port.to_string()]).await?;
        } else if points_to(&state, port) {
            run_tool(TOOL, &[&format!("-set{protocol}state"), svc, "off"]).await?;
        }
        Ok::<_, String>(())
    };
    let (r1, r2, r3) = tokio::join!(
        change("webproxy", web), change("securewebproxy", secure), change("socksfirewallproxy", socks)
    );
    r1.and(r2).and(r3)
}

#[cfg(target_os = "macos")]
async fn apply(enable: bool, port: u16, extra_bypass: &[String]) -> Result<(), String> {
    let raw_services = run_tool("/usr/sbin/networksetup", &["-listallnetworkservices"]).await?;
    let services = parse_network_services(&raw_services);
    if services.is_empty() {
        return Err("未找到可用的 macOS 网络服务".into());
    }
    let bypass = build_bypass_list(extra_bypass, false);
    let mut tasks = tokio::task::JoinSet::new();
    for svc in services {
        let bypass = bypass.clone();
        tasks.spawn(async move { apply_service(&svc, enable, port, &bypass).await });
    }
    let mut result = Ok(());
    while let Some(task) = tasks.join_next().await {
        result = result.and(task.map_err(|e| e.to_string()).and_then(|r| r));
    }
    result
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

    fn read_dword(key: HKEY, name: &str) -> Result<u32, String> {
        let mut val: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let wname = wide(name);
        let status = unsafe {
            RegQueryValueExW(key, wname.as_ptr(), null_mut(), null_mut(), (&mut val as *mut u32).cast(), &mut size)
        };
        match status {
            0 => Ok(val),
            2 => Ok(0), // ProxyEnable 从未设置
            code => Err(format!("读取系统代理开关失败（{code}）")),
        }
    }

    fn read_sz(key: HKEY, name: &str) -> Result<String, String> {
        let wname = wide(name);
        let mut buf = vec![0u16; 512];
        let mut size = (buf.len() * 2) as u32;
        let status = unsafe {
            RegQueryValueExW(key, wname.as_ptr(), null_mut(), null_mut(), buf.as_mut_ptr().cast(), &mut size)
        };
        if status == 2 {
            return Ok(String::new());
        }
        if status != 0 {
            return Err(format!("读取系统代理地址失败（{status}）"));
        }
        let len = (size as usize / 2).min(buf.len());
        let end = buf[..len].iter().position(|&c| c == 0).unwrap_or(len);
        Ok(String::from_utf16_lossy(&buf[..end]))
    }

    pub fn current_sync() -> Result<Vec<SysProxyState>, String> {
        let mut hkey: HKEY = null_mut();
        let sub = wide(SUBKEY);
        if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_READ, &mut hkey) } != 0 {
            return Err("打开系统代理注册表失败".into());
        }
        let enabled = read_dword(hkey, "ProxyEnable");
        let server = read_sz(hkey, "ProxyServer");
        unsafe { RegCloseKey(hkey) };
        if enabled? == 0 {
            return Ok(Vec::new());
        }
        let server = server?;
        Ok(server.split(';').filter(|s| !s.trim().is_empty()).map(|item| {
            let (host, port) = parse_win_proxy_server(item);
            SysProxyState { enabled: true, host, port }
        }).collect())
    }

    pub fn set_sync(enable: bool, port: u16, extra_bypass: &[String]) -> Result<(), String> {
        if !enable && !observed(&current_sync()?, port)? {
            return Ok(());
        }
        let mut hkey: HKEY = null_mut();
        let sub = wide(SUBKEY);
        let open = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_WRITE, &mut hkey) };
        if open != 0 {
            return Err(format!("打开系统代理注册表失败（{open}）"));
        }
        let flag: u32 = u32::from(enable);
        let w_enable = wide("ProxyEnable");
        let mut status = 0;
        if enable {
            let server = wide(&format!("127.0.0.1:{port}"));
            let w_server = wide("ProxyServer");
            let override_str = wide(&build_bypass_list(extra_bypass, true).join(";"));
            let w_override = wide("ProxyOverride");
            unsafe {
                status = RegSetValueExW(
                    hkey,
                    w_server.as_ptr(),
                    0,
                    REG_SZ,
                    server.as_ptr().cast(),
                    (server.len() * 2) as u32,
                );
                if status == 0 {
                    status = RegSetValueExW(
                    hkey,
                    w_override.as_ptr(),
                    0,
                    REG_SZ,
                    override_str.as_ptr().cast(),
                    (override_str.len() * 2) as u32,
                    );
                }
            }
        }
        unsafe {
            if status == 0 {
                status = RegSetValueExW(hkey, w_enable.as_ptr(), 0, REG_DWORD, (&flag as *const u32).cast(), 4);
            }
            RegCloseKey(hkey);
            if status != 0 {
                return Err(format!("写入系统代理设置失败（{status}）"));
            }
            let changed = InternetSetOptionW(null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, null_mut(), 0);
            let refreshed = InternetSetOptionW(null_mut(), INTERNET_OPTION_REFRESH, null_mut(), 0);
            if changed == 0 || refreshed == 0 {
                return Err("通知系统刷新代理设置失败".into());
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
async fn current() -> Result<Vec<SysProxyState>, String> {
    tokio::task::spawn_blocking(win_impl::current_sync)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
async fn apply(enable: bool, port: u16, extra_bypass: &[String]) -> Result<(), String> {
    let extra = extra_bypass.to_vec();
    tokio::task::spawn_blocking(move || win_impl::set_sync(enable, port, &extra))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(any(target_os = "macos", windows)))]
async fn current() -> Result<Vec<SysProxyState>, String> {
    Ok(Vec::new())
}

#[cfg(not(any(target_os = "macos", windows)))]
async fn apply(_enable: bool, _port: u16, _extra_bypass: &[String]) -> Result<(), String> {
    Err("当前平台暂不支持自动设置系统代理".into())
}

pub async fn foreign_proxy_conflict(expected_port: u16) -> Result<Option<String>, String> {
    Ok(current().await?.iter().find_map(|s| foreign_conflict_from(s, expected_port)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readback_detects_partial_application_and_failed_cleanup() {
        let ours = SysProxyState { host: "localhost".into(), enabled: true, port: 7897 };
        assert!(observed(&[ours.clone(), SysProxyState::default()], 7897).is_err());
        assert!(verify(true, observed(&[ours], 7897)).is_ok());
        assert!(verify(false, Ok(true)).is_err());
        assert!(verify(true, Ok(false)).is_err());
        assert!(verify(false, Err("unknown".into())).is_err());
        assert!(parse_service_proxy("Enabled: No").is_ok());
        assert!(parse_service_proxy("unknown").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dynamic_store_matches_scutil_and_rejects_unexpected_types() {
        use system_configuration::core_foundation::base::TCFType;
        let mut fields = Vec::new();
        let mut text = String::new();
        for protocol in ["HTTP", "HTTPS", "SOCKS"] {
            fields.extend([
                (CFString::new(&format!("{protocol}Enable")), CFNumber::from(1).into_CFType()),
                (CFString::new(&format!("{protocol}Proxy")), CFString::new("localhost").into_CFType()),
                (CFString::new(&format!("{protocol}Port")), CFNumber::from(7897).into_CFType()),
            ]);
            text.push_str(&format!("{protocol}Enable : 1\n{protocol}Proxy : localhost\n{protocol}Port : 7897\n"));
            let states = proxy_states(&CFDictionary::from_CFType_pairs(&fields)).unwrap();
            assert_eq!(states, parse_scutil_proxy(&text));
            assert_eq!(observed(&states, 7897).is_err(), protocol != "SOCKS");
        }
        fields[0].1 = CFString::new("1").into_CFType();
        assert!(proxy_states(&CFDictionary::from_CFType_pairs(&fields)).is_none());
    }

    #[test]
    fn parses_scutil_and_windows_proxy_formats() {
        let on = "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7897\n  HTTPProxy : 127.0.0.1\n}\n";
        let st = parse_scutil_proxy(on).remove(0);
        assert_eq!(st, SysProxyState { enabled: true, host: "127.0.0.1".into(), port: 7897 });
        assert_eq!(foreign_conflict_from(&st, 7897), None);
        assert!(foreign_conflict_from(&st, 7890).is_some());
        assert!(points_to(&st, 7897));
        assert!(!points_to(&st, 7890), "never release another client's proxy");
        let lan = SysProxyState { enabled: true, host: "10.0.0.2".into(), port: 7897 };
        assert!(!points_to(&lan, 7897));
        assert!(!points_to(&SysProxyState::default(), 7897));

        let off = "<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n  SOCKSEnable : 0\n}\n";
        assert!(!observed(&parse_scutil_proxy(off), 7897).unwrap());

        assert_eq!(parse_win_proxy_server("127.0.0.1:7897"), ("127.0.0.1".into(), 7897));
        assert_eq!(parse_win_proxy_server("http=127.0.0.1:8080;https=127.0.0.1:8080"), ("127.0.0.1".into(), 8080));
        assert_eq!(parse_network_services("Header\nWi-Fi\n*Bluetooth PAN\nEthernet\n"), ["Wi-Fi", "Ethernet"]);
        assert!(build_bypass_list(&["*.corp.com".into()], false).contains(&"*.corp.com".into()));
    }
}
