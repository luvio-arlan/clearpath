use crate::ip_care::intel::IpapiData;
use serde_json::Value;
use std::net::Ipv4Addr;

pub(crate) fn split_ipinfo_org(raw: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, None);
    };
    if let Some((first, rest)) = text.split_once(' ') {
        if first.len() > 2 && first.starts_with("AS") && first[2..].chars().all(|c| c.is_ascii_digit()) {
            return (Some(first.to_string()), Some(rest.trim().to_string()));
        }
    }
    (None, Some(text.to_string()))
}

pub(crate) type DirectParsed = (Option<String>, String, Option<String>);

fn direct_location(ip: Option<String>, country: &str, prov: &str, city: &str, isp_raw: &str) -> Option<DirectParsed> {
    let isp = (!isp_raw.is_empty()).then(|| isp_raw.to_string());
    let place = if !city.is_empty() && !prov.is_empty() && city != prov {
        format!("{prov} {city}")
    } else if !city.is_empty() {
        city.to_string()
    } else if !prov.is_empty() {
        prov.to_string()
    } else {
        country.to_string()
    };
    if ip.is_none() && place.is_empty() {
        return None;
    }
    let loc = match (place.is_empty(), isp.as_deref()) {
        (false, Some(sp)) => format!("{place} · {sp}"),
        (false, None) => place,
        (true, Some(sp)) => sp.to_string(),
        (true, None) => "本地网络".to_string(),
    };
    Some((ip, loc, isp))
}

fn trimmed<'a>(val: &'a Value, key: &str) -> &'a str {
    val.get(key).and_then(Value::as_str).map(str::trim).unwrap_or("")
}

pub(crate) fn parse_direct_speedtest(val: &Value) -> Option<DirectParsed> {
    let ip = Some(trimmed(val, "ip")).filter(|s| !s.is_empty()).map(str::to_string);
    direct_location(ip, trimmed(val, "country"), trimmed(val, "province"), trimmed(val, "city"), trimmed(val, "isp"))
}

pub(crate) fn parse_direct_qq(val: &Value) -> Option<DirectParsed> {
    if val.get("ret").and_then(Value::as_i64) != Some(0) {
        return None;
    }
    let ip = Some(trimmed(val, "ip")).filter(|s| !s.is_empty()).map(str::to_string);
    direct_location(ip, trimmed(val, "country"), trimmed(val, "province"), trimmed(val, "city"), trimmed(val, "isp"))
}

pub(crate) fn parse_direct_ipip(val: &Value) -> Option<DirectParsed> {
    let data = val.get("data")?;
    let ip = Some(trimmed(data, "ip")).filter(|s| !s.is_empty()).map(str::to_string);
    let loc_arr = data.get("location").and_then(Value::as_array)?;
    let get = |i: usize| loc_arr.get(i).and_then(Value::as_str).map(str::trim).unwrap_or("");
    direct_location(ip, get(0), get(1), get(2), get(4))
}

pub(crate) fn classify_ip_kind(intel: &IpapiData) -> (&'static str, &'static str) {
    if intel.is_dual_isp == Some(true) {
        ("dual_isp", "原生双 ISP")
    } else if intel.is_datacenter == Some(true) {
        ("datacenter", "机房 IP")
    } else if intel.is_datacenter == Some(false)
        || intel.asn_type.as_deref().is_some_and(|t| t.eq_ignore_ascii_case("isp"))
        || intel.company_type.as_deref().is_some_and(|t| t.eq_ignore_ascii_case("isp"))
    {
        ("isp", "原生 ISP")
    } else {
        ("unknown", "常规出口")
    }
}

pub(crate) fn compute_exit_purity(
    intel: &IpapiData,
    dnsbl_checked: u32,
    dnsbl_listed: u32,
) -> (Option<u32>, &'static str) {
    let has_signal = dnsbl_checked > 0
        || intel.is_datacenter.is_some()
        || intel.is_dual_isp.is_some()
        || intel.is_proxy.is_some()
        || intel.is_vpn.is_some()
        || intel.is_tor.is_some()
        || intel.is_abuser.is_some()
        || intel.abuser_score.is_some();
    if !has_signal {
        return (None, "unknown");
    }
    let mut score: i32 = 100;
    let mut critical = false;
    if dnsbl_listed > 0 {
        score -= (dnsbl_listed as i32) * 25;
        critical = true;
    }
    if intel.is_tor == Some(true) {
        score -= 30;
        critical = true;
    }
    if intel.is_abuser == Some(true) {
        score -= 20;
        critical = true;
    }
    if intel.is_proxy == Some(true) || intel.is_vpn == Some(true) {
        score -= 15;
    }
    if intel.is_datacenter == Some(true) {
        score -= 12;
    }
    if let Some(r) = intel.abuser_score {
        if r >= 0.50 {
            score -= 20;
            critical = true;
        } else if r >= 0.25 {
            score -= 10;
        }
    }
    let final_score = score.clamp(0, 100) as u32;
    let level = if final_score >= 80 && !critical {
        "clean"
    } else if final_score >= 55 && !critical {
        "watch"
    } else {
        "high"
    };
    (Some(final_score), level)
}

// dns.google 对 o-o.myaddr.l.google.com 的 TXT 应答会回显 Google 看到的客户端 /24。
pub(crate) fn parse_google_client_subnet(val: &Value) -> Option<String> {
    val.get("Answer")?.as_array()?.iter().find_map(|a| {
        let data = a.get("data")?.as_str()?.trim().trim_matches('"');
        let cidr = data.strip_prefix("edns0-client-subnet ")?.trim();
        let (net, len) = cidr.split_once('/')?;
        net.parse::<Ipv4Addr>().ok()?;
        (len.parse::<u8>().ok()? <= 32).then(|| cidr.to_string())
    })
}

pub(crate) fn subnet_contains(cidr: &str, ip: &str) -> bool {
    let Some((net, len)) = cidr.split_once('/') else { return false };
    let (Ok(net), Ok(len), Ok(ip)) = (net.parse::<Ipv4Addr>(), len.parse::<u32>(), ip.parse::<Ipv4Addr>()) else {
        return false;
    };
    if len > 32 {
        return false;
    }
    let mask = if len == 0 { 0 } else { u32::MAX << (32 - len) };
    (u32::from(net) & mask) == (u32::from(ip) & mask)
}

/// Google 只回显 /24：命中已知完整出口 IP 时给出完整地址，否则保留网段本身。
pub(crate) fn resolve_google_exit(subnet: Option<&str>, known: &[Option<&str>]) -> Option<String> {
    let cidr = subnet?;
    known
        .iter()
        .flatten()
        .find(|ip| subnet_contains(cidr, ip))
        .map(|ip| (*ip).to_string())
        .or_else(|| Some(cidr.to_string()))
}

const GOOGLE_PROBE_SUFFIXES: &[&str] = &[
    "google.com",
    "googleapis.com",
    "googleapis.cn",
    "google",
    "ai.google.dev",
    "deepmind.com",
    "gstatic.com",
    "googleusercontent.com",
    "ggpht.com",
    "youtube.com",
    "youtu.be",
    "ytimg.com",
    "googlevideo.com",
];

pub(crate) fn is_google_probe_host(raw: &str) -> bool {
    let h = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    GOOGLE_PROBE_SUFFIXES
        .iter()
        .any(|s| h == *s || h.strip_suffix(s).is_some_and(|head| head.ends_with('.')))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn purity_and_ip_kind_score_dual_isp_vs_datacenter_and_listed() {
        let clean = IpapiData {
            is_dual_isp: Some(true),
            is_datacenter: Some(false),
            is_proxy: Some(false),
            is_vpn: Some(false),
            is_tor: Some(false),
            is_abuser: Some(false),
            abuser_score: Some(0.01),
            ..Default::default()
        };
        assert_eq!(classify_ip_kind(&clean), ("dual_isp", "原生双 ISP"));
        assert_eq!(compute_exit_purity(&clean, 5, 0), (Some(100), "clean"));

        let dc = IpapiData {
            is_datacenter: Some(true),
            is_proxy: Some(true),
            ..Default::default()
        };
        assert_eq!(classify_ip_kind(&dc), ("datacenter", "机房 IP"));
        assert_eq!(compute_exit_purity(&dc, 5, 0), (Some(73), "watch"));
        assert_eq!(compute_exit_purity(&dc, 5, 1), (Some(48), "high"));
        assert_eq!(compute_exit_purity(&IpapiData::default(), 0, 0), (None, "unknown"));
    }

    #[test]
    fn parses_domestic_direct_providers_cleanly() {
        let st = json!({ "ip": "116.228.1.2", "country": "中国", "province": "上海", "city": "上海", "isp": "电信" });
        let (ip, loc, isp) = parse_direct_speedtest(&st).unwrap();
        assert_eq!(ip.as_deref(), Some("116.228.1.2"));
        assert_eq!(loc, "上海 · 电信");
        assert_eq!(isp.as_deref(), Some("电信"));

        let ipip = json!({ "ret": "ok", "data": { "ip": "113.108.1.1", "location": ["中国", "广东", "深圳", "", "联通"] } });
        let (ip2, loc2, _) = parse_direct_ipip(&ipip).unwrap();
        assert_eq!(ip2.as_deref(), Some("113.108.1.1"));
        assert_eq!(loc2, "广东 深圳 · 联通");
        let qq = json!({ "ret": 0, "ip": "36.112.1.1", "country": "中国", "province": "北京", "city": "北京", "isp": "" });
        assert_eq!(parse_direct_qq(&qq).map(|d| d.1).as_deref(), Some("北京"));
        assert_eq!(parse_direct_qq(&json!({ "ret": -1 })), None);
        assert_eq!(split_ipinfo_org(Some("AS41378 Kirino LLC")), (Some("AS41378".into()), Some("Kirino LLC".into())));
        assert_eq!(split_ipinfo_org(Some("AS Corp")), (None, Some("AS Corp".into())));
    }

    #[test]
    fn google_seen_subnet_resolves_gemini_exit_ip() {
        let doh = json!({ "Status": 0, "Answer": [
            { "data": "172.253.244.155" },
            { "data": "edns0-client-subnet 192.220.61.0/24" }
        ]});
        let cidr = parse_google_client_subnet(&doh);
        assert_eq!(cidr.as_deref(), Some("192.220.61.0/24"));
        assert!(subnet_contains("192.220.61.0/24", "192.220.61.94"));
        assert!(!subnet_contains("192.220.61.0/24", "38.59.240.230"));
        assert!(!subnet_contains("bad", "1.1.1.1"));
        assert_eq!(
            resolve_google_exit(cidr.as_deref(), &[Some("38.59.240.230"), Some("192.220.61.94")]).as_deref(),
            Some("192.220.61.94")
        );
        assert_eq!(resolve_google_exit(cidr.as_deref(), &[None]).as_deref(), Some("192.220.61.0/24"));
        assert_eq!(resolve_google_exit(None, &[Some("1.1.1.1")]), None);
        assert_eq!(parse_google_client_subnet(&json!({ "Answer": [{ "data": "8.8.8.8" }] })), None);
        assert!(is_google_probe_host("gemini.google.com") && is_google_probe_host("labs.google"));
        assert!(!is_google_probe_host("notgoogle.com") && !is_google_probe_host("muse.ai"));
    }
}
