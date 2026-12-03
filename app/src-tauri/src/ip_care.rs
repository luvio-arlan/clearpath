use crate::ip_care_eval::{
    build_ai_risk_items, classify_dnsbl_answer, compute_geo_consistency, compute_score_and_findings,
    detect_drift, evaluate_google_radar, extract_youtube_gl, flag_to_country_code, merge_bool_flag,
    normalize_cc, parse_google_jump_gl, parse_ipapi_json, parse_ipquery_json, IpapiData,
};
use crate::models::{
    IpCareAiRiskItem, IpCareDnsblItem, IpCareGeoCrossCheck, IpCareGoogleRadar, IpCareHistoryPoint,
    IpCareReport, IpIntelKeys, NodeConfig,
};
use crate::ssh::{self, SshMode};
use chrono::Utc;
use reqwest::Client;
use serde_json::Value;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::OnceLock;
use std::time::Duration;

const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DNSBL_ZONES: [(&str, &str); 5] = [
    ("b.barracudacentral.org", "Barracuda"),
    ("bl.spamcop.net", "SpamCop"),
    ("dnsbl-1.uceprotect.net", "UCEPROTECT L1"),
    ("dnsbl.dronebl.org", "DroneBL"),
    ("bl.blocklist.de", "Blocklist.de"),
];

const SSH_EXIT_PROBE_SCRIPT: &str = r#"
command -v curl >/dev/null 2>&1 || exit 127
export LC_ALL=C
curl_probe() { curl -q --suppress-connect-headers "$@"; }
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
extract_yt_gl() {
  body=$(printf '%s' "$1" | tr '\n' ' ')
  for key in GL INNERTUBE_CONTEXT_GL contentRegion countryCode; do
    cc=$(printf '%s' "$body" | grep -oE "\"$key\"[[:space:]]*:[[:space:]]*\"[A-Za-z]{2}\"" | head -n 1 | sed -E 's/.*"([A-Za-z]{2})"$/\1/')
    if [ -n "$cc" ]; then printf '%s' "$cc"; return; fi
  done
}
printf 'G_JUMP=%s\n' "$(curl_probe -4 -sI -m 5 "http://www.google.com/" 2>/dev/null | grep -i '^location:' | head -n 1 | cut -d: -f2- | tr -d '\r')"
echo "YT_PREM=$(extract_yt_gl "$(curl_probe -4 -fsL --proto-redir '=https' -m 7 -A "$UA" "https://www.youtube.com/premium" 2>/dev/null | head -c 262144)")"
echo "YT_MUSIC=$(extract_yt_gl "$(curl_probe -4 -fsL --proto-redir '=https' -m 7 -A "$UA" "https://music.youtube.com/" 2>/dev/null | head -c 262144)")"
GPT_TR=$(curl_probe -4 -fs -m 5 "https://chatgpt.com/cdn-cgi/trace" 2>/dev/null | head -c 4096)
printf 'GPT_LOC=%s\n' "$(printf '%s\n' "$GPT_TR" | awk -F= '/^loc=/{print $2; exit}' | tr -d '\r')"
printf 'GPT_WARP=%s\n' "$(printf '%s\n' "$GPT_TR" | awk -F= '/^warp=/{print $2; exit}' | tr -d '\r')"
GPT_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://chatgpt.com/" 2>/dev/null | tr -d '\r')
printf 'GPT_CODE=%s\n' "$(printf '%s\n' "$GPT_HDR" | awk 'NR==1{print $2}')"
printf 'GPT_CF=%s\n' "$(printf '%s\n' "$GPT_HDR" | grep -i '^cf-mitigated:' | head -n 1 | cut -d: -f2-)"
CL_TR=$(curl_probe -4 -fs -m 5 "https://claude.ai/cdn-cgi/trace" 2>/dev/null | head -c 4096)
printf 'CLAUDE_LOC=%s\n' "$(printf '%s\n' "$CL_TR" | awk -F= '/^loc=/{print $2; exit}' | tr -d '\r')"
printf 'CLAUDE_WARP=%s\n' "$(printf '%s\n' "$CL_TR" | awk -F= '/^warp=/{print $2; exit}' | tr -d '\r')"
CA_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://api.anthropic.com/" 2>/dev/null | tr -d '\r')
printf 'CLAUDE_API_CODE=%s\n' "$(printf '%s\n' "$CA_HDR" | awk 'NR==1{print $2}')"
printf 'CLAUDE_API_CF=%s\n' "$(printf '%s\n' "$CA_HDR" | grep -i '^cf-mitigated:' | head -n 1 | cut -d: -f2-)"
GM_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://gemini.google.com/" 2>/dev/null | tr -d '\r')
printf 'GEMINI_CODE=%s\n' "$(printf '%s\n' "$GM_HDR" | awk 'NR==1{print $2}')"
printf 'GEMINI_LOC=%s\n' "$(printf '%s\n' "$GM_HDR" | grep -i '^location:' | head -n 1 | cut -d: -f2-)"
if command -v python3 >/dev/null 2>&1; then
  PORT25=$(python3 -I -c '
import socket
try:
    s = socket.create_connection(("aspmx.l.google.com", 25), timeout=2)
    s.close(); print("open")
except Exception:
    print("blocked")
' 2>/dev/null)
  echo "PORT25=${PORT25:-unknown}"
else
  echo "PORT25=unknown"
fi
"#;

static IP_CARE_CLIENT: OnceLock<Client> = OnceLock::new();
static IP_CARE_NO_REDIRECT: OnceLock<Client> = OnceLock::new();

fn http_client() -> Option<&'static Client> {
    if IP_CARE_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .timeout(Duration::from_secs(6))
            .connect_timeout(Duration::from_secs(4))
            .pool_idle_timeout(Duration::from_secs(60))
            .user_agent(BROWSER_UA)
            .build()
        {
            let _ = IP_CARE_CLIENT.set(c);
        }
    }
    IP_CARE_CLIENT.get()
}

fn no_redirect_client() -> Option<&'static Client> {
    if IP_CARE_NO_REDIRECT.get().is_none() {
        if let Ok(c) = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(6))
            .connect_timeout(Duration::from_secs(4))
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

struct ExitProbeData {
    probe_mode: String,
    google_radar: IpCareGoogleRadar,
    ai_risks: Vec<IpCareAiRiskItem>,
    port25_outbound: String,
}

fn unavailable_radar(summary: &str) -> IpCareGoogleRadar {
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
    let now = Utc::now();
    let checked_at = now.to_rfc3339();
    let checked_at_ms = now.timestamp_millis();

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
    let expected_from_flag = flag_to_country_code(&node.flag).map(str::to_string);

    let (ipquery, ipapi, geo_ipwho, geo_ipinfo, third_party, dnsbl_items, exit_data) = tokio::join!(
        fetch_ipquery(&ip_str),
        fetch_ipapi(&ip_str),
        fetch_ipwho(&ip_str),
        fetch_ipinfo(&ip_str),
        fetch_third_party_intel(&ip_str, keys),
        query_all_dnsbl(ip),
        probe_exit_perspective(node, &ip_str),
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

fn merge_ip_intel(primary: IpapiData, supplemental: IpapiData) -> IpapiData {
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
        geo: primary.geo,
    }
}

async fn fetch_ipquery(ip: &str) -> IpapiData {
    let mut fallback = IpapiData::default();
    fallback.geo.provider = "ipquery.io".into();
    let Some(client) = http_client() else { return fallback };
    let Ok(resp) = client.get(format!("https://api.ipquery.io/{ip}")).send().await else {
        return fallback;
    };
    if !resp.status().is_success() {
        return fallback;
    }
    resp.json::<Value>().await.map(|v| parse_ipquery_json(&v)).unwrap_or(fallback)
}

async fn fetch_ipapi(ip: &str) -> IpapiData {
    let mut fallback = IpapiData::default();
    fallback.geo.provider = "ipapi.is".into();
    let Some(client) = http_client() else { return fallback };
    let Ok(resp) = client.get(format!("https://api.ipapi.is/?q={ip}")).send().await else {
        return fallback;
    };
    if !resp.status().is_success() {
        return fallback;
    }
    resp.json::<Value>().await.map(|v| parse_ipapi_json(&v)).unwrap_or(fallback)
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
    let Ok(v) = resp.json::<Value>().await else { return item };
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
    let Ok(v) = resp.json::<Value>().await else { return item };
    item.country_code = normalize_cc(v.get("country").and_then(Value::as_str));
    item.city = v.get("city").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(trimmed) = v.get("org").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((first, rest)) = trimmed.split_once(' ') {
            if first.starts_with("AS") && first[2..].chars().all(|c| c.is_ascii_digit()) {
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
    let Ok(v) = resp.json::<Value>().await else { return (None, None) };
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
    let Ok(v) = resp.json::<Value>().await else { return (None, None, None, None) };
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
                if let Ok(v) = resp.json::<Value>().await {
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

async fn query_all_dnsbl(ip: Ipv4Addr) -> Vec<IpCareDnsblItem> {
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

async fn probe_exit_perspective(
    node: &NodeConfig,
    ip_str: &str,
) -> ExitProbeData {
    if let Some(ssh_data) = probe_via_ssh(node).await {
        return ssh_data;
    }
    if let Some(client) = no_redirect_client() {
        if crate::local_probe::fetch_exit_ipv4(client).await.as_deref() == Some(ip_str) {
            return probe_via_local_proxy(client).await;
        }
    }
    ExitProbeData {
        probe_mode: "local-only".into(),
        google_radar: unavailable_radar("SSH 不可达且本机未走此节点代理，仅完成外部只读情报"),
        ai_risks: [("chatgpt", "ChatGPT"), ("claude", "Claude"), ("gemini", "Gemini")]
            .into_iter()
            .map(|(k, name)| IpCareAiRiskItem {
                key: k.into(),
                name: name.into(),
                status: "unavailable".into(),
                http_code: None,
                region: None,
                detail: "需要 SSH 或本机代理指向此节点".into(),
            })
            .collect(),
        port25_outbound: "unknown".into(),
    }
}

async fn probe_via_ssh(node: &NodeConfig) -> Option<ExitProbeData> {
    let mut cmd = ssh::command(
        node,
        SshMode::Multiplexed { persist_secs: 180 },
        &[],
        SSH_EXIT_PROBE_SCRIPT,
    )
    .ok()?;
    cmd.kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(55), cmd.output()).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    parse_exit_probe(&output.stdout)
}

fn parse_exit_probe(stdout: &[u8]) -> Option<ExitProbeData> {
    let kv = crate::ssh_audit::parse_probe_fields(stdout, &[
        "G_JUMP", "YT_PREM", "YT_MUSIC", "GPT_LOC", "GPT_WARP", "GPT_CODE", "GPT_CF",
        "CLAUDE_LOC", "CLAUDE_WARP", "CLAUDE_API_CODE", "CLAUDE_API_CF",
        "GEMINI_CODE", "GEMINI_LOC", "PORT25",
    ])?;
    let get = |k: &str| kv.get(k).map(String::as_str).unwrap_or("");
    let ai_risks = build_ai_risk_items(
        get("GPT_CODE").parse().ok(),
        normalize_cc(Some(get("GPT_LOC"))),
        (!get("GPT_WARP").is_empty()).then(|| get("GPT_WARP").to_string()),
        get("GPT_CF"),
        normalize_cc(Some(get("CLAUDE_LOC"))),
        (!get("CLAUDE_WARP").is_empty()).then(|| get("CLAUDE_WARP").to_string()),
        get("CLAUDE_API_CODE").parse().ok(),
        get("CLAUDE_API_CF"),
        get("GEMINI_CODE").parse().ok(),
        get("GEMINI_LOC"),
    );
    let port25_outbound = match get("PORT25") {
        "open" => "open",
        "blocked" => "blocked",
        _ => "unknown",
    }
    .to_string();

    let google_radar = IpCareGoogleRadar {
        source: "ssh".into(),
        google_jump_gl: parse_google_jump_gl(get("G_JUMP")),
        youtube_premium_gl: normalize_cc(Some(get("YT_PREM"))),
        youtube_music_gl: normalize_cc(Some(get("YT_MUSIC"))),
        status: "unavailable".into(),
        summary: String::new(),
    };
    if google_radar.google_jump_gl.is_none()
        && google_radar.youtube_premium_gl.is_none()
        && google_radar.youtube_music_gl.is_none()
        && ai_risks.iter().all(|r| r.http_code.is_none() && r.region.is_none())
    {
        return None;
    }
    Some(ExitProbeData {
        probe_mode: "ssh+local".into(),
        google_radar,
        ai_risks,
        port25_outbound,
    })
}

async fn probe_via_local_proxy(client: &Client) -> ExitProbeData {
    let (g_jump, yt_prem, yt_music, gpt_trace, gpt_hdr, claude_trace, claude_api, gemini_hdr) = tokio::join!(
        async {
            client
                .head("http://www.google.com/")
                .send()
                .await
                .ok()
                .and_then(|r| r.headers().get("location")?.to_str().ok().and_then(parse_google_jump_gl))
        },
        fetch_yt_gl(client, "https://www.youtube.com/premium"),
        fetch_yt_gl(client, "https://music.youtube.com/"),
        fetch_cf_trace(client, "https://chatgpt.com/cdn-cgi/trace"),
        head_status_and_header(client, "https://chatgpt.com/", "cf-mitigated"),
        fetch_cf_trace(client, "https://claude.ai/cdn-cgi/trace"),
        head_status_and_header(client, "https://api.anthropic.com/", "cf-mitigated"),
        head_status_and_header(client, "https://gemini.google.com/", "location"),
    );
    let (gpt_loc, gpt_warp) = gpt_trace.unwrap_or((None, None));
    let (claude_loc, claude_warp) = claude_trace.unwrap_or((None, None));
    ExitProbeData {
        probe_mode: "proxy+local".into(),
        google_radar: IpCareGoogleRadar {
            source: "local-proxy".into(),
            google_jump_gl: g_jump,
            youtube_premium_gl: yt_prem,
            youtube_music_gl: yt_music,
            status: "unavailable".into(),
            summary: String::new(),
        },
        ai_risks: build_ai_risk_items(
            gpt_hdr.0, gpt_loc, gpt_warp, &gpt_hdr.1,
            claude_loc, claude_warp, claude_api.0, &claude_api.1,
            gemini_hdr.0, &gemini_hdr.1,
        ),
        port25_outbound: "unknown".into(),
    }
}

async fn fetch_yt_gl(client: &Client, url: &str) -> Option<String> {
    let body = probe_text(client, url, 262144).await?;
    extract_youtube_gl(&body)
}

async fn fetch_cf_trace(client: &Client, url: &str) -> Option<(Option<String>, Option<String>)> {
    let text = probe_text(client, url, 4096).await?;
    let (mut loc, mut warp) = (None, None);
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("loc=") {
            loc = normalize_cc(Some(v));
        } else if let Some(v) = line.strip_prefix("warp=") {
            warp = Some(v.trim().to_string());
        }
    }
    Some((loc, warp))
}

async fn head_status_and_header(client: &Client, url: &str, hdr: &str) -> (Option<u16>, String) {
    match client.head(url).send().await {
        Ok(resp) => (
            Some(resp.status().as_u16()),
            resp.headers().get(hdr).and_then(|v| v.to_str().ok()).unwrap_or("").to_string(),
        ),
        Err(_) => (None, String::new()),
    }
}

async fn probe_text(client: &Client, url: &str, limit: usize) -> Option<String> {
    let mut response = client.get(url).send().await.ok()?;
    for _ in 0..5 {
        if !response.status().is_redirection() { break; }
        let location = response.headers().get("location")?.to_str().ok()?;
        let next = response.url().join(location).ok()?;
        if next.scheme() != "https" { return None; }
        response = client.get(next).send().await.ok()?;
    }
    if !response.status().is_success() { return None; }
    let mut bytes = Vec::new();
    while bytes.len() < limit {
        let Some(chunk) = response.chunk().await.ok()? else { break };
        bytes.extend_from_slice(&chunk[..chunk.len().min(limit - bytes.len())]);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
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
    fn parse_exit_probe_uses_claude_trace_and_api() {
        let out = b"G_JUMP=https://www.google.com/?gl=US\nYT_PREM=US\nYT_MUSIC=US\nGPT_LOC=US\nGPT_WARP=off\nGPT_CODE=200\nGPT_CF=\nCLAUDE_LOC=US\nCLAUDE_WARP=off\nCLAUDE_API_CODE=404\nCLAUDE_API_CF=\nGEMINI_CODE=200\nGEMINI_LOC=\nPORT25=blocked\n";
        let data = parse_exit_probe(out).unwrap();
        let claude = data.ai_risks.iter().find(|r| r.key == "claude").unwrap();
        assert_eq!(claude.status, "clean");
        assert_eq!(claude.http_code, Some(404));
        assert_eq!(claude.region.as_deref(), Some("US"));
        assert_eq!(claude.detail, "API HTTP 404 · trace=US · warp=off");
        assert!(!SSH_EXIT_PROBE_SCRIPT.contains("\"https://claude.ai/\""));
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

    #[cfg(unix)]
    #[tokio::test]
    async fn ssh_and_local_youtube_agree_and_missing_curl_fails() {
        let missing = crate::platform::process::silent_command("/bin/sh")
            .args(["-c", SSH_EXIT_PROBE_SCRIPT]).env("PATH", "").output().await.unwrap();
        assert_eq!(missing.status.code(), Some(127));
        assert!(missing.stdout.is_empty());
        let (functions, _) = SSH_EXIT_PROBE_SCRIPT.split_once("printf 'G_JUMP").unwrap();
        let script = format!("{functions}\nextract_yt_gl \"$1\"");
        for body in ["<a href='https://google.cn/'>", "ytcfg.set({\"GL\" :\n \"jp\"})",
            r#"{"countryCode":"US", "INNERTUBE_CONTEXT_GL" : "SG"}"#] {
            let out = crate::platform::process::silent_command("/bin/sh").args(["-c", &script, "sh", body])
                .output().await.unwrap();
            assert!(out.status.success());
            assert_eq!(normalize_cc(std::str::from_utf8(&out.stdout).ok()), extract_youtube_gl(body));
        }
    }

    #[test]
    fn doh_distinguishes_negative_answers_from_incomplete_responses() {
        assert!(parse_doh_answer(&json!({"Status":3})).unwrap().is_empty());
        assert!(parse_doh_answer(&json!({"Status":0,"TC":true})).is_err());
        assert!(parse_doh_answer(&json!({"Status":0,"Answer":[{"type":1,"data":"invalid"}]})).is_err());
        assert_eq!(parse_doh_answer(&json!({"Status":0,"Answer":[{"type":1,"data":"127.0.0.2"}]})).unwrap(), ["127.0.0.2"]);
    }
}
