use crate::local_probe::{fetch_exit_ipv4, leak_v4_client};
use crate::models::DetectedExitNode;

const MAX_GEO_BODY_BYTES: usize = 256 * 1024;

async fn read_bounded_json(mut resp: reqwest::Response) -> Option<serde_json::Value> {
    if resp.content_length().is_some_and(|len| len > MAX_GEO_BODY_BYTES as u64) {
        return None;
    }
    let mut buf = Vec::new();
    while let Ok(Some(chunk)) = resp.chunk().await {
        if buf.len().saturating_add(chunk.len()) > MAX_GEO_BODY_BYTES {
            return None;
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).ok()
}

pub fn country_code_to_flag(code: &str) -> String {
    let trimmed = code.trim().to_ascii_uppercase();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 2 && bytes.iter().all(|b| b.is_ascii_uppercase()) {
        let a = char::from_u32(0x1F1E6 + u32::from(bytes[0] - b'A'));
        let b = char::from_u32(0x1F1E6 + u32::from(bytes[1] - b'A'));
        if let (Some(ca), Some(cb)) = (a, b) {
            return format!("{ca}{cb}");
        }
    }
    "🌐".to_string()
}

#[derive(Debug, Default)]
struct ExitGeoHint {
    host: String,
    country_code: Option<String>,
    city: Option<String>,
    asn: Option<String>,
    org: Option<String>,
    is_datacenter: Option<bool>,
}

fn parse_exit_ipquery(val: &serde_json::Value) -> Option<ExitGeoHint> {
    let ip = val.get("ip").and_then(|v| v.as_str())?.trim().to_string();
    if ip.is_empty() {
        return None;
    }
    let parsed = crate::ip_care::intel::parse_ipquery_json(val);
    Some(ExitGeoHint {
        host: ip,
        country_code: parsed.country_code,
        city: parsed.city,
        asn: parsed.asn,
        org: parsed.org,
        is_datacenter: parsed.is_datacenter,
    })
}

fn parse_exit_ipinfo(val: &serde_json::Value) -> Option<ExitGeoHint> {
    let ip = val.get("ip").and_then(|v| v.as_str())?.trim().to_string();
    if ip.is_empty() {
        return None;
    }
    let country_code = val
        .get("country")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()));
    let city = val
        .get("city")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let raw_org = val
        .get("org")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (asn, org) = match raw_org {
        Some(text) => match text.split_once(' ') {
            Some((first, rest))
                if first.len() > 2 && first.starts_with("AS") && first[2..].chars().all(|c| c.is_ascii_digit()) =>
            {
                (Some(first.to_string()), Some(rest.trim().to_string()))
            }
            _ => (None, Some(text.to_string())),
        },
        None => (None, None),
    };
    Some(ExitGeoHint {
        host: ip,
        country_code,
        city,
        asn,
        org,
        is_datacenter: None,
    })
}

fn compact_isp_tag(hint: &ExitGeoHint) -> String {
    if hint.is_datacenter == Some(false) {
        return "ISP".to_string();
    }
    if let Some(org) = hint.org.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let short: String = org.chars().take(24).collect();
        return short.trim().to_string();
    }
    "代理出口".to_string()
}

fn build_detected_exit_node(
    hint: ExitGeoHint,
    proxy: &crate::mihomo::ActiveProxyInfo,
    existing_hosts: &[String],
) -> Result<DetectedExitNode, String> {
    let host = crate::validate::host(&hint.host)?;
    let flag = hint
        .country_code
        .as_deref()
        .map(country_code_to_flag)
        .unwrap_or_else(|| "🌐".to_string());
    let city = hint
        .city
        .clone()
        .or_else(|| hint.country_code.clone())
        .unwrap_or_else(|| host.clone());
    let isp_tag = compact_isp_tag(&hint);
    let already_exists = existing_hosts.iter().any(|h| h == &host);
    Ok(DetectedExitNode {
        host,
        vless_port: 443,
        flag,
        city,
        country_code: hint.country_code,
        isp_tag,
        asn: hint.asn,
        org: hint.org,
        proxy_name: proxy.proxy_name.clone(),
        mihomo_connected: proxy.connected,
        mihomo_mode: proxy.mode.clone(),
        already_exists,
    })
}

async fn fetch_exit_geo_hint() -> Option<ExitGeoHint> {
    let client = leak_v4_client()?;
    if let Ok(resp) = client.get("https://api.ipquery.io/?format=json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(hint) = parse_exit_ipquery(&val) {
                    return Some(hint);
                }
            }
        }
    }
    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(hint) = parse_exit_ipinfo(&val) {
                    return Some(hint);
                }
            }
        }
    }
    let ip = fetch_exit_ipv4(client).await?;
    Some(ExitGeoHint {
        host: ip,
        ..Default::default()
    })
}

pub async fn detect_current_exit_node() -> Result<DetectedExitNode, String> {
    let (proxy_info, hint_opt) =
        tokio::join!(crate::mihomo::detect_active_proxy(), fetch_exit_geo_hint());
    let mut hint = hint_opt.ok_or_else(|| "无法获取当前公网出口信息，请检查网络连接".to_string())?;
    let (intel, _) = crate::ip_care::fetch_ip_intel(&hint.host, None).await;
    if intel.country_code.is_some() {
        hint = ExitGeoHint {
            host: hint.host,
            country_code: intel.country_code,
            city: intel.city,
            asn: intel.asn,
            org: intel.org,
            is_datacenter: intel.is_datacenter,
        };
    }
    build_detected_exit_node(hint, &proxy_info, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn country_code_maps_to_flag_emoji_with_fallback() {
        assert_eq!(country_code_to_flag("us"), "🇺🇸");
        assert_eq!(country_code_to_flag("JP"), "🇯🇵");
        assert_eq!(country_code_to_flag("xx1"), "🌐");
    }

    #[test]
    fn exit_detection_parses_ipquery_ipinfo_and_marks_existing() {
        let proxy = crate::mihomo::ActiveProxyInfo {
            connected: true,
            mode: Some("rule".into()),
            proxy_name: Some("🇺🇸 SJ-01".into()),
        };
        let ipq = serde_json::json!({
            "ip": "198.51.100.77",
            "isp": { "asn": "AS7922", "org": "Comcast Cable" },
            "location": { "country_code": "US", "city": "San Jose" },
            "risk": { "is_datacenter": false }
        });
        let hint = parse_exit_ipquery(&ipq).unwrap();
        let node = build_detected_exit_node(hint, &proxy, &["198.51.100.77".into()]).unwrap();
        assert_eq!(node.flag, "🇺🇸");
        assert_eq!(node.city, "San Jose");
        assert_eq!(node.isp_tag, "ISP");
        assert!(node.already_exists);
        assert_eq!(node.proxy_name.as_deref(), Some("🇺🇸 SJ-01"));

        let ipi = serde_json::json!({
            "ip": "203.0.113.42",
            "country": "JP",
            "city": "Tokyo",
            "org": "AS2516 KDDI Corporation"
        });
        let hint2 = parse_exit_ipinfo(&ipi).unwrap();
        let node2 = build_detected_exit_node(hint2, &proxy, &[]).unwrap();
        assert_eq!(node2.flag, "🇯🇵");
        assert_eq!(node2.asn.as_deref(), Some("AS2516"));
        assert!(!node2.already_exists);
    }
}
