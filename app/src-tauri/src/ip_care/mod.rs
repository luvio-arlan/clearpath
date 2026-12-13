pub(crate) mod eval;
pub(crate) mod exit;
pub mod intel;
pub mod models;

use crate::models::{
    IpCareDnsblItem, IpCareGeoCrossCheck, IpCareGoogleRadar, IpCareHistoryPoint,
    IpCareReport, IpIntelKeys, NodeConfig,
};
use eval::{compute_geo_consistency, compute_score_and_findings, detect_drift, evaluate_google_radar};
use intel::{
    classify_dnsbl_answer, flag_to_country_code, merge_bool_flag, normalize_cc,
    parse_ipapi_json, parse_ipquery_json, IpapiData,
};
use reqwest::Client;
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::OnceLock;
use std::time::Duration;

pub(crate) const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DNSBL_ZONES: [(&str, &str); 5] = [
    ("b.barracudacentral.org", "Barracuda"),
    ("bl.spamcop.net", "SpamCop"),
    ("dnsbl-1.uceprotect.net", "UCEPROTECT L1"),
    ("dnsbl.dronebl.org", "DroneBL"),
    ("bl.blocklist.de", "Blocklist.de"),
];

static IP_CARE_CLIENT: OnceLock<Client> = OnceLock::new();
static IP_CARE_NO_REDIRECT: OnceLock<Client> = OnceLock::new();

fn http_client() -> Option<&'static Client> {
    if IP_CARE_CLIENT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(5))
            .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
            .pool_idle_timeout(Duration::from_secs(60))
            .user_agent(BROWSER_UA)
            .build()
        {
            let _ = IP_CARE_CLIENT.set(c);
        }
    }
    IP_CARE_CLIENT.get()
}

const MAX_HTTP_BODY_BYTES: usize = 512 * 1024;

pub(crate) async fn read_bounded_json(mut resp: reqwest::Response) -> Option<Value> {
    if resp.content_length().is_some_and(|len| len > MAX_HTTP_BODY_BYTES as u64) {
        return None;
    }
    let mut buf = Vec::new();
    while let Ok(Some(chunk)) = resp.chunk().await {
        if buf.len().saturating_add(chunk.len()) > MAX_HTTP_BODY_BYTES {
            return None;
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).ok()
}

pub(crate) fn no_redirect_client() -> Option<&'static Client> {
    if IP_CARE_NO_REDIRECT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(5))
            .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
            .pool_idle_timeout(Duration::from_secs(60))
            .user_agent(BROWSER_UA)
            .build()
        {
            let _ = IP_CARE_NO_REDIRECT.set(c);
        }
    }
    IP_CARE_NO_REDIRECT.get()
}

#[derive(Default)]
struct ThirdPartyIntel {
    abuseipdb_score: Option<u32>,
    abuseipdb_reports: Option<u32>,
    ipqs_score: Option<u32>,
    ipqs_proxy: Option<bool>,
    ipqs_vpn: Option<bool>,
    ipqs_tor: Option<bool>,
}

pub(crate) fn unavailable_radar(summary: &str) -> IpCareGoogleRadar {
    IpCareGoogleRadar {
        source: "unavailable".into(),
        google_jump_gl: None,
        youtube_premium_gl: None,
        youtube_music_gl: None,
        status: "unavailable".into(),
        summary: summary.into(),
    }
}

pub async fn run_ip_care_check(
    node: &NodeConfig,
    keys: &IpIntelKeys,
    prev_point: Option<&IpCareHistoryPoint>,
) -> IpCareReport {
    let now = time::OffsetDateTime::now_utc();
    let checked_at = crate::clock::rfc3339(now);
    let checked_at_ms = crate::clock::millis(now);

    let Some(ip) = resolve_target_ipv4(&node.host).await else {
        return IpCareReport {
            node_id: node.id.clone(),
            ip: node.host.clone(),
            checked_at,
            checked_at_ms,
            score: 0,
            risk_level: "unknown".into(),
            google_radar: unavailable_radar("无法解析节点 IPv4 地址"),
            port25_outbound: "unknown".into(),
            probe_mode: "local-only".into(),
            error: Some(format!("无法解析目标主机 IPv4: {}", node.host)),
            ..IpCareReport::default()
        };
    };
    let ip_str = ip.to_string();
    let expected_from_flag = flag_to_country_code(&node.flag);

    let (ipquery, ipapi, geo_ipwho, geo_ipinfo, third_party, dnsbl_items, exit_data) = tokio::join!(
        fetch_ipquery(&ip_str),
        fetch_ipapi(&ip_str),
        fetch_ipwho(&ip_str),
        fetch_ipinfo(&ip_str),
        fetch_third_party_intel(&ip_str, keys),
        query_all_dnsbl(ip),
        exit::probe_exit_perspective(node, &ip_str),
    );
    let intel = merge_ip_intel(ipquery, ipapi);

    let geo_checks = vec![intel.geo.clone(), geo_ipwho, geo_ipinfo];
    let country_code = intel.country_code.or_else(|| geo_checks.iter().find_map(|g| g.country_code.clone()));
    let city = intel.city.or_else(|| geo_checks.iter().find_map(|g| g.city.clone()));
    let asn = intel.asn.or_else(|| geo_checks.iter().find_map(|g| g.asn.clone()));
    let org = intel.org.or_else(|| geo_checks.iter().find_map(|g| g.org.clone()));
    let expected_country = expected_from_flag.or_else(|| country_code.clone());
    let geo_consistent = compute_geo_consistency(&geo_checks);

    let dnsbl_checked = dnsbl_items.iter().filter(|d| d.error.is_none()).count() as u32;
    let dnsbl_listed = dnsbl_items.iter().filter(|d| d.listed).count() as u32;

    let mut report = IpCareReport {
        node_id: node.id.clone(),
        ip: ip_str,
        checked_at,
        checked_at_ms,
        score: 100,
        risk_level: "clean".into(),
        expected_country,
        asn,
        org,
        country_code,
        city,
        asn_type: intel.asn_type,
        company_type: intel.company_type,
        is_dual_isp: intel.is_dual_isp,
        is_datacenter: intel.is_datacenter,
        is_proxy: merge_bool_flag(intel.is_proxy, third_party.ipqs_proxy),
        is_vpn: merge_bool_flag(intel.is_vpn, third_party.ipqs_vpn),
        is_tor: merge_bool_flag(intel.is_tor, third_party.ipqs_tor),
        is_abuser: intel.is_abuser,
        ipapi_abuser_score: intel.abuser_score,
        abuseipdb_score: third_party.abuseipdb_score,
        abuseipdb_reports: third_party.abuseipdb_reports,
        ipqs_score: third_party.ipqs_score,
        geo_consistent,
        geo_checks,
        dnsbl_checked,
        dnsbl_listed,
        dnsbl_items,
        google_radar: exit_data.google_radar,
        ai_risks: exit_data.ai_risks,
        port25_outbound: exit_data.port25_outbound,
        findings: Vec::new(),
        drift_alerts: Vec::new(),
        probe_mode: exit_data.probe_mode,
        error: None,
    };

    finalize_report(&mut report, prev_point);
    report
}

fn finalize_report(report: &mut IpCareReport, prev_point: Option<&IpCareHistoryPoint>) {
    evaluate_google_radar(&mut report.google_radar, report.expected_country.as_deref());
    if !report.geo_checks.iter().any(|g| g.ok) && report.dnsbl_checked == 0
        && report.ipqs_score.is_none() && report.abuseipdb_score.is_none()
        && report.is_abuser.is_none() && report.is_datacenter.is_none() && report.is_tor.is_none()
        && report.is_proxy.is_none() && report.is_vpn.is_none() && report.ipapi_abuser_score.is_none()
        && report.is_dual_isp.is_none() && report.google_radar.status == "unavailable"
        && report.ai_risks.iter().all(|r| r.status == "unavailable") {
        report.error = Some("未获取到可评分的 IP 情报，请稍后重试".into());
        report.risk_level = "unknown".into();
        report.score = 0;
        return;
    }
    let (score, risk_level, findings) = compute_score_and_findings(report);
    report.score = score;
    report.risk_level = risk_level;
    report.findings = findings;
    report.drift_alerts = detect_drift(prev_point, report);
}

pub fn to_history_point(report: &IpCareReport) -> IpCareHistoryPoint {
    let ai_total_count = report.ai_risks.iter().filter(|r| r.status != "unavailable").count() as u32;
    let ai_clean_count = report.ai_risks.iter().filter(|r| r.status == "clean").count() as u32;
    IpCareHistoryPoint {
        checked_at_ms: report.checked_at_ms,
        checked_at: report.checked_at.clone(),
        score: report.score,
        risk_level: report.risk_level.clone(),
        google_status: report.google_radar.status.clone(),
        dnsbl_listed: report.dnsbl_listed,
        abuseipdb_score: report.abuseipdb_score,
        ipqs_score: report.ipqs_score,
        ai_clean_count,
        ai_total_count,
    }
}

async fn resolve_target_ipv4(host: &str) -> Option<Ipv4Addr> {
    let trimmed = host.trim();
    if let Ok(v4) = trimmed.parse::<Ipv4Addr>() {
        return Some(v4);
    }
    let addrs = tokio::time::timeout(Duration::from_secs(4), tokio::net::lookup_host((trimmed, 443)))
        .await
        .ok()?
        .ok()?;
    addrs.into_iter().find_map(|s| match s.ip() {
        IpAddr::V4(v4) => Some(v4),
        IpAddr::V6(_) => None,
    })
}

pub(crate) fn merge_ip_intel(primary: IpapiData, supplemental: IpapiData) -> IpapiData {
    IpapiData {
        asn: primary.asn.or(supplemental.asn),
        org: primary.org.or(supplemental.org),
        country_code: primary.country_code.or(supplemental.country_code),
        city: primary.city.or(supplemental.city),
        asn_type: supplemental.asn_type.or(primary.asn_type),
        company_type: supplemental.company_type.or(primary.company_type),
        is_dual_isp: supplemental.is_dual_isp.or(primary.is_dual_isp),
        is_datacenter: primary.is_datacenter.or(supplemental.is_datacenter),
        is_proxy: primary.is_proxy.or(supplemental.is_proxy),
        is_vpn: primary.is_vpn.or(supplemental.is_vpn),
        is_tor: primary.is_tor.or(supplemental.is_tor),
        is_abuser: supplemental.is_abuser.or(primary.is_abuser),
        abuser_score: primary.abuser_score.or(supplemental.abuser_score),
        geo: if primary.geo.ok {
            primary.geo
        } else if supplemental.geo.ok {
            supplemental.geo
        } else {
            primary.geo
        },
    }
}

pub(crate) async fn fetch_ipquery(ip: &str) -> IpapiData {
    let mut fallback = IpapiData::default();
    fallback.geo.provider = "ipquery.io".into();
    let Some(client) = http_client() else { return fallback };
    let Ok(resp) = client.get(format!("https://api.ipquery.io/{ip}")).send().await else {
        return fallback;
    };
    if !resp.status().is_success() {
        return fallback;
    }
    read_bounded_json(resp).await.map(|v| parse_ipquery_json(&v)).unwrap_or(fallback)
}

pub(crate) async fn fetch_ipapi(ip: &str) -> IpapiData {
    let mut fallback = IpapiData::default();
    fallback.geo.provider = "ipapi.is".into();
    let Some(client) = http_client() else { return fallback };
    let Ok(resp) = client.get(format!("https://api.ipapi.is/?q={ip}")).send().await else {
        return fallback;
    };
    if !resp.status().is_success() {
        return fallback;
    }
    read_bounded_json(resp).await.map(|v| parse_ipapi_json(&v)).unwrap_or(fallback)
}

async fn fetch_ipwho(ip: &str) -> IpCareGeoCrossCheck {
    let mut item = IpCareGeoCrossCheck {
        provider: "ipwho.is".into(),
        ..IpCareGeoCrossCheck::default()
    };
    let Some(client) = http_client() else { return item };
    let Ok(resp) = client.get(format!("https://ipwho.is/{ip}")).send().await else { return item };
    if !resp.status().is_success() {
        return item;
    }
    let Some(v) = read_bounded_json(resp).await else { return item };
    if v.get("success").and_then(Value::as_bool) == Some(false) {
        return item;
    }
    item.country_code = normalize_cc(v.get("country_code").and_then(Value::as_str));
    item.city = v.get("city").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    item.asn = v.pointer("/connection/asn").and_then(Value::as_u64).map(|n| format!("AS{n}"));
    item.org = v
        .pointer("/connection/isp")
        .and_then(Value::as_str)
        .or_else(|| v.pointer("/connection/org").and_then(Value::as_str))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    item.ok = item.country_code.is_some();
    item
}

async fn fetch_ipinfo(ip: &str) -> IpCareGeoCrossCheck {
    let mut item = IpCareGeoCrossCheck {
        provider: "ipinfo.io".into(),
        ..IpCareGeoCrossCheck::default()
    };
    let Some(client) = http_client() else { return item };
    let Ok(resp) = client.get(format!("https://ipinfo.io/{ip}/json")).send().await else { return item };
    if !resp.status().is_success() {
        return item;
    }
    let Some(v) = read_bounded_json(resp).await else { return item };
    item.country_code = normalize_cc(v.get("country").and_then(Value::as_str));
    item.city = v.get("city").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(trimmed) = v.get("org").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((first, rest)) = trimmed.split_once(' ') {
            if first.len() > 2 && first.starts_with("AS") && first[2..].chars().all(|c| c.is_ascii_digit()) {
                item.asn = Some(first.to_string());
                item.org = Some(rest.trim().to_string());
            } else {
                item.org = Some(trimmed.to_string());
            }
        } else {
            item.org = Some(trimmed.to_string());
        }
    }
    item.ok = item.country_code.is_some();
    item
}

async fn fetch_third_party_intel(ip: &str, keys: &IpIntelKeys) -> ThirdPartyIntel {
    let (abuse, ipqs) = tokio::join!(
        fetch_abuseipdb(ip, keys.abuseipdb_key.as_deref()),
        fetch_ipqs(ip, keys.ipqs_key.as_deref()),
    );
    ThirdPartyIntel {
        abuseipdb_score: abuse.0,
        abuseipdb_reports: abuse.1,
        ipqs_score: ipqs.0,
        ipqs_proxy: ipqs.1,
        ipqs_vpn: ipqs.2,
        ipqs_tor: ipqs.3,
    }
}

async fn fetch_abuseipdb(ip: &str, key: Option<&str>) -> (Option<u32>, Option<u32>) {
    let Ok(Some(api_key)) = crate::validate::intel_key(key.unwrap_or_default(), crate::validate::IntelProvider::AbuseIpDb) else {
        return (None, None);
    };
    let Some(client) = no_redirect_client() else { return (None, None) };
    let Ok(resp) = client
        .get(format!("https://api.abuseipdb.com/api/v2/check?ipAddress={ip}&maxAgeInDays=90"))
        .header("Key", api_key)
        .header("Accept", "application/json")
        .send()
        .await
    else {
        return (None, None);
    };
    if !resp.status().is_success() {
        return (None, None);
    }
    let Some(v) = read_bounded_json(resp).await else { return (None, None) };
    (
        v.pointer("/data/abuseConfidenceScore").and_then(Value::as_u64).map(|n| n.min(100) as u32),
        v.pointer("/data/totalReports").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()),
    )
}

async fn fetch_ipqs(ip: &str, key: Option<&str>) -> (Option<u32>, Option<bool>, Option<bool>, Option<bool>) {
    let Ok(Some(api_key)) = crate::validate::intel_key(key.unwrap_or_default(), crate::validate::IntelProvider::Ipqs) else {
        return (None, None, None, None);
    };
    let Some(client) = no_redirect_client() else { return (None, None, None, None) };
    let Ok(resp) = client
        .get(format!(
            "https://www.ipqualityscore.com/api/json/ip/{api_key}/{ip}?strictness=0&allow_public_access_points=true"
        ))
        .send()
        .await
    else {
        return (None, None, None, None);
    };
    if !resp.status().is_success() {
        return (None, None, None, None);
    }
    let Some(v) = read_bounded_json(resp).await else { return (None, None, None, None) };
    if v.get("success").and_then(Value::as_bool) != Some(true) {
        return (None, None, None, None);
    }
    (
        v.get("fraud_score").and_then(Value::as_u64).map(|n| n.min(100) as u32),
        v.get("proxy").and_then(Value::as_bool),
        v.get("vpn").and_then(Value::as_bool),
        v.get("tor").and_then(Value::as_bool),
    )
}

async fn doh_query_a(name: &str) -> Result<Vec<String>, String> {
    let client = http_client().ok_or_else(|| "HTTP 客户端不可用".to_string())?;
    let mut last_err = "DoH 查询失败".to_string();
    for url in [
        format!("https://cloudflare-dns.com/dns-query?name={name}&type=A"),
        format!("https://dns.google/resolve?name={name}&type=A"),
    ] {
        match client.get(&url).header("Accept", "application/dns-json").send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Some(v) = read_bounded_json(resp).await {
                    match parse_doh_answer(&v) {
                        Ok(ips) => return Ok(ips),
                        Err(err) => last_err = err,
                    }
                }
            }
            Ok(resp) => last_err = format!("DoH HTTP {}", resp.status().as_u16()),
            Err(e) => last_err = if e.is_timeout() { "DoH 查询超时" } else { "DoH 请求失败" }.into(),
        }
    }
    Err(last_err)
}

fn parse_doh_answer(v: &Value) -> Result<Vec<String>, String> {
    let invalid = || "DoH 响应格式无效".to_string();
    if v.get("TC").is_some_and(|tc| tc.as_bool() != Some(false)) {
        return Err("DoH 响应不完整".into());
    }
    match v.get("Status").and_then(Value::as_u64).ok_or_else(invalid)? {
        3 => return Ok(Vec::new()),
        0 => {}
        status => return Err(format!("DNS 状态码 {status}")),
    }
    let mut ips = Vec::new();
    if let Some(answer) = v.get("Answer") {
        for record in answer.as_array().ok_or_else(invalid)? {
            if record["type"].as_u64().ok_or_else(invalid)? == 1 {
                let ip: Ipv4Addr = record["data"].as_str().ok_or_else(invalid)?.parse().map_err(|_| invalid())?;
                ips.push(ip.to_string());
            }
        }
    }
    Ok(ips)
}

async fn query_dnsbl_zone(ip: Ipv4Addr, zone: &str, label: &str) -> IpCareDnsblItem {
    let [a, b, c, d] = ip.octets();
    match doh_query_a(&format!("{d}.{c}.{b}.{a}.{zone}")).await {
        Ok(answers) => classify_dnsbl_answer(zone, label, &answers),
        Err(err) => IpCareDnsblItem {
            zone: zone.into(), label: label.into(), error: Some(err), ..Default::default()
        },
    }
}

pub(crate) async fn query_all_dnsbl(ip: Ipv4Addr) -> Vec<IpCareDnsblItem> {
    let mut handles = Vec::with_capacity(DNSBL_ZONES.len());
    for (zone, label) in DNSBL_ZONES {
        handles.push(tokio::spawn(query_dnsbl_zone(ip, zone, label)));
    }
    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn active_dnsbl_zones_and_merge_ip_intel_work() {
        assert_eq!(DNSBL_ZONES.len(), 5);
        assert_eq!(
            DNSBL_ZONES.map(|(z, _)| z),
            [
                "b.barracudacentral.org",
                "bl.spamcop.net",
                "dnsbl-1.uceprotect.net",
                "dnsbl.dronebl.org",
                "bl.blocklist.de",
            ]
        );
        let primary = parse_ipquery_json(&json!({
            "isp": { "asn": "AS174", "org": "Cogent" },
            "location": { "country_code": "US", "city": "Los Angeles" },
            "risk": { "is_datacenter": false, "is_proxy": false, "is_vpn": false, "is_tor": false, "risk_score": 12 }
        }));
        let supplemental = parse_ipapi_json(&json!({
            "asn": { "asn": 174, "org": "Cogent Alt", "type": "isp" },
            "company": { "name": "Home ISP", "type": "isp" },
            "is_abuser": false,
            "is_datacenter": true
        }));
        let merged = merge_ip_intel(primary, supplemental);
        assert_eq!(merged.geo.provider, "ipquery.io");
        assert_eq!(merged.org.as_deref(), Some("Cogent"));
        assert_eq!(merged.is_datacenter, Some(false));
        assert_eq!(merged.is_dual_isp, Some(true));
        assert_eq!(merged.company_type.as_deref(), Some("isp"));
        assert_eq!(merged.is_abuser, Some(false));
        assert!((merged.abuser_score.unwrap() - 0.12).abs() < 1e-9);
    }


    #[test]
    fn no_evidence_does_not_produce_clean_history_or_drift() {
        let mut report = IpCareReport::default();
        finalize_report(&mut report, Some(&IpCareHistoryPoint { score: 95, ..Default::default() }));
        assert_eq!(report.risk_level, "unknown");
        assert!(report.error.is_some() && report.score == 0);
        assert!(report.findings.is_empty() && report.drift_alerts.is_empty());
        let mut partial = IpCareReport { ipqs_score: Some(80), ..Default::default() };
        finalize_report(&mut partial, None);
        assert!(partial.error.is_none());
        assert_eq!(partial.risk_level, "high");
    }


    #[test]
    fn doh_distinguishes_negative_answers_from_incomplete_responses() {
        assert!(parse_doh_answer(&json!({"Status":3})).unwrap().is_empty());
        assert!(parse_doh_answer(&json!({"Status":0,"TC":true})).is_err());
        assert!(parse_doh_answer(&json!({"Status":0,"Answer":[{"type":1,"data":"invalid"}]})).is_err());
        assert_eq!(parse_doh_answer(&json!({"Status":0,"Answer":[{"type":1,"data":"127.0.0.2"}]})).unwrap(), ["127.0.0.2"]);
    }
}
