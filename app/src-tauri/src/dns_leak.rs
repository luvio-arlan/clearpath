use crate::local_probe::bounded_body;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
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
}
