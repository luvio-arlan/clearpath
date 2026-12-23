use crate::local_probe::bounded_body;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv6Addr, UdpSocket};
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DnsResolverInfo {
    pub ip: String,
    pub geo: String,
    #[serde(default)]
    pub is_mainland: bool,
    #[serde(default)]
    pub is_edns: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeakCheckResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    pub exit_ipv4: Option<String>,
    pub ipv6_leak: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipv6_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_ipv6: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipv6_summary: Option<String>,
    pub matches_vps_ip: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dns_leak: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fake_ip_intercepted: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dns_resolvers: Vec<DnsResolverInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dns_summary: Option<String>,
    pub checked_at: String,
}

impl LeakCheckResult {
    pub fn from_exit(
        node_id: Option<String>,
        exit_ipv4: Option<String>,
        ipv6_leak: Option<bool>,
        matches_vps_ip: Option<bool>,
        checked_at: String,
    ) -> Self {
        Self {
            node_id,
            exit_ipv4,
            ipv6_leak,
            matches_vps_ip,
            checked_at,
            ..Self::default()
        }
    }

    pub fn with_ipv6_detail(
        mut self,
        ipv6_status: Option<String>,
        exit_ipv6: Option<String>,
        ipv6_summary: Option<String>,
    ) -> Self {
        self.ipv6_status = ipv6_status;
        self.exit_ipv6 = exit_ipv6;
        self.ipv6_summary = ipv6_summary;
        self
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ipv6Observation {
    pub ip: Option<Ipv6Addr>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ipv6Attempt {
    Observed(Ipv6Observation),
    Blocked,
    Inconclusive,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ipv6RawProbe {
    pub local_v6: Option<Ipv6Addr>,
    pub direct: Ipv6Attempt,
    pub proxy: Ipv6Attempt,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ipv6Verdict {
    pub ipv6_leak: Option<bool>,
    pub ipv6_status: Option<String>,
    pub exit_ipv6: Option<String>,
    pub ipv6_summary: Option<String>,
}

static LEAK_V6_PROXY_CLIENT: OnceLock<Client> = OnceLock::new();
static LEAK_V6_DIRECT_CLIENT: OnceLock<Client> = OnceLock::new();

fn leak_v6_proxy_client() -> Option<&'static Client> {
    if LEAK_V6_PROXY_CLIENT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
            .timeout(Duration::from_millis(2500))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
        {
            let _ = LEAK_V6_PROXY_CLIENT.set(c);
        }
    }
    LEAK_V6_PROXY_CLIENT.get()
}

fn leak_v6_direct_client() -> Option<&'static Client> {
    if LEAK_V6_DIRECT_CLIENT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
            .no_proxy()
            .local_address(IpAddr::V6(Ipv6Addr::UNSPECIFIED))
            .timeout(Duration::from_millis(2000))
            .connect_timeout(Duration::from_millis(1500))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
        {
            let _ = LEAK_V6_DIRECT_CLIENT.set(c);
        }
    }
    LEAK_V6_DIRECT_CLIENT.get()
}

pub fn is_global_unicast_ipv6(ip: Ipv6Addr) -> bool {
    let segs = ip.segments();
    (segs[0] & 0xe000) == 0x2000 && !(segs[0] == 0x2001 && segs[1] == 0x0db8)
}

pub fn same_ipv6_prefix64(a: Ipv6Addr, b: Ipv6Addr) -> bool {
    a.segments()[..4] == b.segments()[..4]
}

pub fn is_mainland_ipv6(ip: Ipv6Addr) -> bool {
    let [s0, s1, ..] = ip.segments();
    matches!(s0, 0x240e | 0x2408 | 0x2409 | 0x240a | 0x240c)
        || matches!((s0, s1), (0x2001, 0x0da8 | 0x0250) | (0x2400, 0xda00) | (0x2402, 0x4e00))
}

fn normalize_cc(raw: Option<&str>) -> Option<String> {
    let cc = raw?.trim().to_ascii_uppercase();
    (cc.len() == 2 && cc.bytes().all(|b| b.is_ascii_uppercase())).then_some(cc)
}

pub(crate) fn parse_cf_trace_ipv6(body: &[u8]) -> Option<Ipv6Observation> {
    let text = std::str::from_utf8(body).ok()?;
    let mut ip = None;
    let mut country = None;
    for line in text.lines() {
        if let Some(v) = line.trim().strip_prefix("ip=") {
            ip = v.trim().parse::<Ipv6Addr>().ok();
        } else if let Some(v) = line.trim().strip_prefix("loc=") {
            country = normalize_cc(Some(v));
        }
    }
    ip.map(|addr| Ipv6Observation { ip: Some(addr), country })
}

#[derive(Deserialize)]
struct IpinfoV6 {
    #[serde(default)]
    ip: String,
    #[serde(default)]
    country: Option<String>,
}

pub(crate) fn parse_ipinfo_ipv6(body: &[u8]) -> Option<Ipv6Observation> {
    let parsed: IpinfoV6 = serde_json::from_slice(body).ok()?;
    let ip = parsed.ip.trim().parse::<Ipv6Addr>().ok()?;
    Some(Ipv6Observation { ip: Some(ip), country: normalize_cc(parsed.country.as_deref()) })
}

pub(crate) fn parse_plain_ipv6(body: &[u8]) -> Option<Ipv6Observation> {
    let ip = std::str::from_utf8(body).ok()?.trim().parse::<Ipv6Addr>().ok()?;
    Some(Ipv6Observation { ip: Some(ip), country: None })
}

fn local_global_ipv6() -> Option<Ipv6Addr> {
    let sock = UdpSocket::bind("[::]:0").ok()?;
    sock.connect("[2606:4700:4700::1111]:443").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V6(v6) if is_global_unicast_ipv6(v6) => Some(v6),
        _ => None,
    }
}

async fn probe_direct_literal_v6() -> Ipv6Attempt {
    let Some(c) = leak_v6_direct_client() else {
        return Ipv6Attempt::Inconclusive;
    };
    match c.get("https://[2606:4700:4700::1111]/cdn-cgi/trace").send().await {
        Ok(resp) if resp.status().is_success() => bounded_body(resp, 4096)
            .await
            .ok()
            .as_deref()
            .and_then(parse_cf_trace_ipv6)
            .map_or(Ipv6Attempt::Inconclusive, Ipv6Attempt::Observed),
        Err(_) => Ipv6Attempt::Blocked,
        Ok(_) => Ipv6Attempt::Inconclusive,
    }
}

async fn probe_proxy_domain_v6() -> Ipv6Attempt {
    let Some(c) = leak_v6_proxy_client() else {
        return Ipv6Attempt::Inconclusive;
    };
    let first = match c.get("https://v6.ipinfo.io/json").send().await {
        Ok(resp) if resp.status().is_success() => bounded_body(resp, 4096)
            .await
            .ok()
            .as_deref()
            .and_then(parse_ipinfo_ipv6)
            .map_or(Ipv6Attempt::Inconclusive, Ipv6Attempt::Observed),
        Err(_) => Ipv6Attempt::Blocked,
        Ok(_) => Ipv6Attempt::Inconclusive,
    };
    if matches!(first, Ipv6Attempt::Observed(_)) {
        return first;
    }
    match c.get("https://api6.ipify.org").send().await {
        Ok(resp) if resp.status().is_success() => bounded_body(resp, 4096)
            .await
            .ok()
            .as_deref()
            .and_then(parse_plain_ipv6)
            .map_or(Ipv6Attempt::Inconclusive, Ipv6Attempt::Observed),
        Err(_) => first,
        Ok(_) => Ipv6Attempt::Inconclusive,
    }
}

pub async fn probe_ipv6_raw() -> Ipv6RawProbe {
    let local_v6 = local_global_ipv6();
    let (direct, proxy) = tokio::join!(probe_direct_literal_v6(), probe_proxy_domain_v6());
    Ipv6RawProbe { local_v6, direct, proxy }
}

fn classify_observed_ipv6(
    obs: &Ipv6Observation,
    local_v6: Option<Ipv6Addr>,
    expected_country: Option<&str>,
) -> Option<Ipv6Verdict> {
    let ip = obs.ip?;
    let cc = obs.country.as_deref();
    let exp = normalize_cc(expected_country);
    let ip_str = ip.to_string();

    if local_v6.is_some_and(|lv| lv == ip || same_ipv6_prefix64(lv, ip)) {
        let detail = match cc {
            Some(c) => format!("检测到本机公网 IPv6 绕过代理泄露（{c}）"),
            None => "检测到本机公网 IPv6 绕过代理泄露".into(),
        };
        return Some(Ipv6Verdict {
            ipv6_leak: Some(true),
            ipv6_status: Some("leaked".into()),
            exit_ipv6: Some(ip_str),
            ipv6_summary: Some(detail),
        });
    }

    if cc == Some("CN") || is_mainland_ipv6(ip) {
        return Some(Ipv6Verdict {
            ipv6_leak: Some(true),
            ipv6_status: Some("leaked".into()),
            exit_ipv6: Some(ip_str),
            ipv6_summary: Some("检测到国内公网 IPv6 直连泄露（CN）".into()),
        });
    }

    if let (Some(got), Some(expect)) = (cc, exp.as_deref()) {
        if got != expect {
            return Some(Ipv6Verdict {
                ipv6_leak: None,
                ipv6_status: Some("region_mismatch".into()),
                exit_ipv6: Some(ip_str),
                ipv6_summary: Some(format!("IPv6 出口地区与预期不符（{got} ≠ {expect}），请复核双栈分流")),
            });
        }
    }

    let summary = match cc {
        Some(c) => format!("经代理节点 IPv6 出站（{c} · 未泄露本机），防双栈分流建议服务端设 ForceIPv4"),
        None => "经代理节点 IPv6 出站（未泄露本机），防双栈分流建议服务端设 ForceIPv4".into(),
    };
    Some(Ipv6Verdict {
        ipv6_leak: Some(false),
        ipv6_status: Some("proxy_ipv6".into()),
        exit_ipv6: Some(ip_str),
        ipv6_summary: Some(summary),
    })
}

pub fn evaluate_ipv6_probe(raw: &Ipv6RawProbe, expected_country: Option<&str>) -> Ipv6Verdict {
    let direct_verdict = match &raw.direct {
        Ipv6Attempt::Observed(obs) => classify_observed_ipv6(obs, raw.local_v6, expected_country),
        _ => None,
    };
    if let Some(v) = direct_verdict.as_ref().filter(|v| v.ipv6_leak == Some(true)) {
        return v.clone();
    }
    let proxy_verdict = match &raw.proxy {
        Ipv6Attempt::Observed(obs) => classify_observed_ipv6(obs, raw.local_v6, expected_country),
        _ => None,
    };
    if let Some(v) = proxy_verdict.as_ref().filter(|v| v.ipv6_leak == Some(true)) {
        return v.clone();
    }
    if let Some(v) = direct_verdict.as_ref().filter(|v| v.ipv6_leak.is_none()) {
        return v.clone();
    }
    if let Some(v) = proxy_verdict.or(direct_verdict) {
        return v;
    }
    if matches!(raw.direct, Ipv6Attempt::Blocked) && matches!(raw.proxy, Ipv6Attempt::Blocked) {
        return Ipv6Verdict {
            ipv6_leak: Some(false),
            ipv6_status: Some("clean".into()),
            exit_ipv6: None,
            ipv6_summary: Some("未检测到 IPv6 出站".into()),
        };
    }
    Ipv6Verdict::default()
}

pub async fn probe_ipv6_leak(expected_country: Option<&str>) -> Ipv6Verdict {
    let raw = probe_ipv6_raw().await;
    evaluate_ipv6_probe(&raw, expected_country)
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct DnsLeakProbe {
    pub dns_leak: Option<bool>,
    pub fake_ip_intercepted: Option<bool>,
    pub resolvers: Vec<DnsResolverInfo>,
    pub summary: Option<String>,
}

#[derive(Deserialize)]
struct EdnsEntry {
    #[serde(default)]
    ip: String,
    #[serde(default)]
    geo: String,
}

#[derive(Deserialize)]
struct EdnsResponse {
    dns: Option<EdnsEntry>,
    edns: Option<EdnsEntry>,
}

pub fn is_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, _, _] = v4.octets();
            a == 198 && (b == 18 || b == 19)
        }
        IpAddr::V6(_) => false,
    }
}

const MAINLAND_ISP_HINTS: [&str; 11] = [
    "chinanet",
    "china telecom",
    "china unicom",
    "china mobile",
    "china education",
    "cernet",
    "alibaba",
    "aliyun",
    "dnspod",
    "cnnic",
    "114dns",
];

pub fn is_mainland_dns_geo(geo: &str) -> bool {
    let trimmed = geo.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let country = lower.split(" - ").next().unwrap_or("").trim();
    if matches!(country, "hong kong" | "taiwan" | "macao" | "macau") {
        return false;
    }
    if country == "china" || country == "cn" || country.starts_with("china (") {
        return true;
    }
    country.is_empty() && MAINLAND_ISP_HINTS.iter().any(|h| lower.contains(h))
}

pub(crate) fn evaluate_dns_probe(
    fake_ip_intercepted: Option<bool>,
    body: Option<&[u8]>,
) -> DnsLeakProbe {
    let mut resolvers = Vec::new();
    if let Some(bytes) = body {
        if let Ok(parsed) = serde_json::from_slice::<EdnsResponse>(bytes) {
            if let Some(dns) = parsed.dns.filter(|d| !d.ip.trim().is_empty()) {
                let geo = dns.geo.trim().to_string();
                let is_mainland = is_mainland_dns_geo(&geo);
                resolvers.push(DnsResolverInfo {
                    ip: dns.ip.trim().to_string(),
                    geo,
                    is_mainland,
                    is_edns: false,
                });
            }
            if let Some(edns) = parsed.edns.filter(|d| !d.ip.trim().is_empty()) {
                let geo = edns.geo.trim().to_string();
                let is_mainland = is_mainland_dns_geo(&geo);
                resolvers.push(DnsResolverInfo {
                    ip: edns.ip.trim().to_string(),
                    geo,
                    is_mainland,
                    is_edns: true,
                });
            }
        }
    }

    if let Some(leaked) = resolvers.iter().find(|r| r.is_mainland) {
        let label = if leaked.geo.is_empty() { leaked.ip.as_str() } else { leaked.geo.as_str() };
        let summary = if leaked.is_edns {
            format!("检测到 EDNS 暴露本地网段（{label}）")
        } else {
            format!("检测到本地 DNS 泄露（{label}）")
        };
        return DnsLeakProbe {
            dns_leak: Some(true),
            fake_ip_intercepted,
            resolvers,
            summary: Some(summary),
        };
    }

    if let Some(primary) = resolvers.iter().find(|r| !r.is_edns) {
        let label = if primary.geo.is_empty() { primary.ip.as_str() } else { primary.geo.as_str() };
        let summary = if fake_ip_intercepted == Some(true) {
            format!("Fake-IP 已接管 · 解析器：{label}")
        } else {
            format!("海外 DNS 解析 · {label}")
        };
        return DnsLeakProbe {
            dns_leak: Some(false),
            fake_ip_intercepted,
            resolvers,
            summary: Some(summary),
        };
    }

    if fake_ip_intercepted == Some(true) {
        return DnsLeakProbe {
            dns_leak: Some(false),
            fake_ip_intercepted,
            resolvers,
            summary: Some("Fake-IP 已拦截本机 DNS 查询".into()),
        };
    }

    DnsLeakProbe {
        dns_leak: None,
        fake_ip_intercepted,
        resolvers,
        summary: None,
    }
}

pub async fn probe_dns_leak(client: Option<&Client>) -> DnsLeakProbe {
    let token = format!("{}", uuid::Uuid::new_v4().simple());
    let host = format!("{token}.edns.ip-api.com");
    let fake_ip_intercepted =
        match tokio::time::timeout(Duration::from_secs(2), tokio::net::lookup_host((host.as_str(), 443))).await {
            Ok(Ok(addrs)) => {
                let list: Vec<IpAddr> = addrs.map(|a| a.ip()).collect();
                (!list.is_empty()).then(|| list.iter().copied().any(is_fake_ip))
            }
            _ => None,
        };

    let body = match client {
        Some(c) => {
            let url = format!("https://{host}/json");
            match tokio::time::timeout(Duration::from_secs(4), c.get(&url).send()).await {
                Ok(Ok(resp)) if resp.status().is_success() => bounded_body(resp, 8192).await.ok(),
                _ => None,
            }
        }
        None => None,
    };

    evaluate_dns_probe(fake_ip_intercepted, body.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_fake_ip_range_and_mainland_dns_leaks_without_false_positives() {
        assert!(is_fake_ip("198.18.0.42".parse().unwrap()));
        assert!(is_fake_ip("198.19.255.1".parse().unwrap()));
        assert!(!is_fake_ip("198.51.100.1".parse().unwrap()));
        assert!(!is_fake_ip("2001:db8::1".parse().unwrap()));

        assert!(is_mainland_dns_geo("China - ChinaNet"));
        assert!(is_mainland_dns_geo("China - Alibaba (US) Technology"));
        assert!(!is_mainland_dns_geo("Hong Kong - Cloudflare, Inc."));
        assert!(!is_mainland_dns_geo("Taiwan - Chunghwa Telecom"));
        assert!(!is_mainland_dns_geo("United States - Google LLC"));
        assert!(!is_mainland_dns_geo("Japan - Cloudflare"));
    }

    #[test]
    fn evaluates_clean_leaked_edns_and_fake_ip_only_verdicts() {
        let clean = evaluate_dns_probe(
            Some(true),
            Some(br#"{"dns":{"ip":"172.68.1.2","geo":"United States - Cloudflare"}}"#),
        );
        assert_eq!(clean.dns_leak, Some(false));
        assert!(clean.summary.as_deref().unwrap().contains("Fake-IP"));

        let leak = evaluate_dns_probe(
            Some(false),
            Some(br#"{"dns":{"ip":"202.96.134.133","geo":"China - ChinaNet"}}"#),
        );
        assert_eq!(leak.dns_leak, Some(true));
        assert!(leak.summary.as_deref().unwrap().contains("泄露"));

        let ecs_leak = evaluate_dns_probe(
            Some(false),
            Some(br#"{"dns":{"ip":"1.1.1.1","geo":"United States - Cloudflare"},"edns":{"ip":"113.87.0.0","geo":"China - ChinaNet"}}"#),
        );
        assert_eq!(ecs_leak.dns_leak, Some(true));
        assert!(ecs_leak.summary.as_deref().unwrap().contains("EDNS"));

        let local_only = evaluate_dns_probe(Some(true), None);
        assert_eq!(local_only.dns_leak, Some(false));
        assert_eq!(evaluate_dns_probe(Some(false), None).dns_leak, None);
    }

    #[test]
    fn evaluates_dual_probe_ipv6_attribution_without_false_positives_or_blind_spots() {
        // 1. Clean: IPv6 unreachable on both direct literal & proxy domain paths.
        let clean = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: None,
                direct: Ipv6Attempt::Blocked,
                proxy: Ipv6Attempt::Blocked,
            },
            Some("US"),
        );
        assert_eq!(clean.ipv6_leak, Some(false));
        assert_eq!(clean.ipv6_status.as_deref(), Some("clean"));
        assert_eq!(clean.exit_ipv6, None);
        for (direct, proxy) in [(Ipv6Attempt::Blocked, Ipv6Attempt::Inconclusive), (Ipv6Attempt::Inconclusive, Ipv6Attempt::Blocked)] {
            let raw = Ipv6RawProbe { local_v6: None, direct, proxy };
            assert_eq!(evaluate_ipv6_probe(&raw, None).ipv6_leak, None);
        }

        // 2. Dual-stack proxy IPv6 (e.g. DMIT US IPv6): NOT a local leak -> proxy_ipv6.
        let dmit_v6 = parse_ipinfo_ipv6(
            br#"{"ip":"2605:52c0:2:7e57:be24:11ff:fe2d:3e58","country":"US"}"#,
        )
        .unwrap();
        let proxy_v6 = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: None,
                direct: Ipv6Attempt::Blocked,
                proxy: Ipv6Attempt::Observed(dmit_v6.clone()),
            },
            Some("US"),
        );
        assert_eq!(proxy_v6.ipv6_leak, Some(false));
        assert_eq!(proxy_v6.ipv6_status.as_deref(), Some("proxy_ipv6"));
        assert_eq!(proxy_v6.exit_ipv6.as_deref(), Some("2605:52c0:2:7e57:be24:11ff:fe2d:3e58"));
        assert!(proxy_v6.ipv6_summary.as_deref().unwrap().contains("ForceIPv4"));

        // 3. Direct literal bypass catches real local IPv6 leak even when Fake-IP blocks proxy probe!
        let local_bypass = parse_cf_trace_ipv6(b"fl=1\nip=240e:3b4:1234:5678::abcd\nloc=CN\n").unwrap();
        let leaked_direct = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: Some("240e:3b4:1234:5678::1".parse().unwrap()),
                direct: Ipv6Attempt::Observed(local_bypass),
                proxy: Ipv6Attempt::Blocked,
            },
            Some("US"),
        );
        assert_eq!(leaked_direct.ipv6_leak, Some(true));
        assert_eq!(leaked_direct.ipv6_status.as_deref(), Some("leaked"));

        // 4. Overseas user with same-country local IPv6: /64 privacy-extension match catches leak.
        let same_cc_local = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: Some("2600:1700:abcd:1234::11".parse().unwrap()),
                direct: Ipv6Attempt::Observed(Ipv6Observation {
                    ip: Some("2600:1700:abcd:1234:9999::22".parse().unwrap()),
                    country: Some("US".into()),
                }),
                proxy: Ipv6Attempt::Blocked,
            },
            Some("US"),
        );
        assert_eq!(same_cc_local.ipv6_leak, Some(true));
        assert_eq!(same_cc_local.ipv6_status.as_deref(), Some("leaked"));

        // 5. Mainland ISP IPv6 prefix catches leak even without country metadata (api6.ipify fallback).
        let cn_plain = parse_plain_ipv6(b"2409:8a55:1234::9\n").unwrap();
        let leaked_cn = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: None,
                direct: Ipv6Attempt::Blocked,
                proxy: Ipv6Attempt::Observed(cn_plain),
            },
            None,
        );
        assert_eq!(leaked_cn.ipv6_leak, Some(true));
        assert_eq!(leaked_cn.ipv6_status.as_deref(), Some("leaked"));

        // Region alone cannot prove a local bypass.
        let mismatch = evaluate_ipv6_probe(
            &Ipv6RawProbe {
                local_v6: None,
                direct: Ipv6Attempt::Blocked,
                proxy: Ipv6Attempt::Observed(Ipv6Observation {
                    ip: Some("2001:df0:1234::1".parse().unwrap()),
                    country: Some("JP".into()),
                }),
            },
            Some("US"),
        );
        assert_eq!(mismatch.ipv6_leak, None);
        assert_eq!(mismatch.ipv6_status.as_deref(), Some("region_mismatch"));
        assert!(mismatch.ipv6_summary.as_deref().unwrap().contains("JP ≠ US"));

        // 7. Helper guards: link-local, loopback, ULA, and documentation ranges are never local global IPv6.
        assert!(!is_global_unicast_ipv6("::1".parse().unwrap()));
        assert!(!is_global_unicast_ipv6("fe80::1".parse().unwrap()));
        assert!(!is_global_unicast_ipv6("fd00::1".parse().unwrap()));
        assert!(!is_global_unicast_ipv6("2001:db8::1".parse().unwrap()));
        assert!(is_global_unicast_ipv6("2605:52c0:2:7e57::1".parse().unwrap()));
        assert!(parse_plain_ipv6(b"Error: unavailable").is_none());
    }
}
