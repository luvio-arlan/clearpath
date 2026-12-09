use crate::exit_detect::country_code_to_flag;
use crate::ip_care::eval::{build_ai_risk_items, parse_google_jump_gl};
use crate::ip_care::exit::{fetch_cf_trace, head_status_and_header, CfTrace};
use crate::ip_care::intel::{normalize_cc, parse_ipquery_json, IpapiData};
use crate::ip_care::{
    fetch_ipapi, fetch_ipquery, merge_ip_intel, no_redirect_client, query_all_dnsbl,
    read_bounded_json,
};
use crate::local_probe::{fetch_exit_ipv4, leak_v4_client, probe_ipv6_leak};
use crate::subscription::parser::region_label;
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::Ipv4Addr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExitIpDetail {
    pub ip: String,
    pub flag: String,
    pub country_code: Option<String>,
    pub region_label: String,
    pub city: Option<String>,
    pub asn: Option<String>,
    pub org: Option<String>,
    pub ip_kind: String,
    pub ip_kind_label: String,
    pub purity_score: Option<u32>,
    pub purity_level: String,
    pub is_proxy: Option<bool>,
    pub is_vpn: Option<bool>,
    pub is_tor: Option<bool>,
    pub is_abuser: Option<bool>,
    pub dnsbl_checked: u32,
    pub dnsbl_listed: u32,
    pub risk_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExitAiService {
    pub key: String,
    pub name: String,
    pub status: String,
    pub region: Option<String>,
    pub exit_ip: Option<String>,
    pub latency_ms: Option<u32>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExitWebCheck {
    pub key: String,
    pub name: String,
    pub ok: bool,
    pub region: Option<String>,
    pub latency_ms: Option<u32>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DirectExitInfo {
    pub ip: Option<String>,
    pub location: String,
    pub isp: Option<String>,
    pub latency_ms: Option<u32>,
    pub is_direct: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExitProfileSnapshot {
    pub checked_at: String,
    pub checked_at_ms: i64,
    pub mode: String,
    pub active_proxy: Option<String>,
    pub overseas: Option<ExitIpDetail>,
    pub ai_exit: Option<ExitIpDetail>,
    pub ai_same_as_overseas: bool,
    pub ai_services: Vec<ExitAiService>,
    pub web_checks: Vec<ExitWebCheck>,
    pub direct: Option<DirectExitInfo>,
    pub ipv6_leak: Option<bool>,
    pub google_region: Option<String>,
    pub google_status: String,
    pub error: Option<String>,
}

static DIRECT_CLIENT: OnceLock<Client> = OnceLock::new();

fn direct_probe_client() -> Option<&'static Client> {
    if DIRECT_CLIENT.get().is_none() {
        if let Ok(c) = Client::builder()
            .timeout(Duration::from_secs(3))
            .connect_timeout(Duration::from_secs(2))
            .local_address(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED))
            .pool_idle_timeout(Duration::from_secs(30))
            .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
            .build()
        {
            let _ = DIRECT_CLIENT.set(c);
        }
    }
    DIRECT_CLIENT.get()
}

struct OverseasSeed {
    ip: String,
    ipquery: Option<IpapiData>,
    fallback_cc: Option<String>,
    fallback_city: Option<String>,
    fallback_asn: Option<String>,
    fallback_org: Option<String>,
}

async fn fetch_overseas_seed() -> Option<OverseasSeed> {
    let client = leak_v4_client()?;
    if let Ok(resp) = client.get("https://api.ipquery.io/?format=json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(ip) = val.get("ip").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    return Some(OverseasSeed {
                        ip: ip.to_string(),
                        ipquery: Some(parse_ipquery_json(&val)),
                        fallback_cc: None,
                        fallback_city: None,
                        fallback_asn: None,
                        fallback_org: None,
                    });
                }
            }
        }
    }
    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(ip) = val.get("ip").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    let cc = normalize_cc(val.get("country").and_then(Value::as_str));
                    let city = val.get("city").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                    let (asn, org) = split_ipinfo_org(val.get("org").and_then(Value::as_str));
                    return Some(OverseasSeed {
                        ip: ip.to_string(),
                        ipquery: None,
                        fallback_cc: cc,
                        fallback_city: city,
                        fallback_asn: asn,
                        fallback_org: org,
                    });
                }
            }
        }
    }
    let ip = fetch_exit_ipv4(client).await?;
    Some(OverseasSeed {
        ip,
        ipquery: None,
        fallback_cc: None,
        fallback_city: None,
        fallback_asn: None,
        fallback_org: None,
    })
}

fn split_ipinfo_org(raw: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, None);
    };
    if let Some((first, rest)) = text.split_once(' ') {
        if first.starts_with("AS") && first[2..].chars().all(|c| c.is_ascii_digit()) {
            return (Some(first.to_string()), Some(rest.trim().to_string()));
        }
    }
    (None, Some(text.to_string()))
}

async fn timed_head(client: &Client, url: &str, hdr: &str) -> (Option<u16>, String, Option<u32>) {
    let t = Instant::now();
    let (code, val) = head_status_and_header(client, url, hdr).await;
    let ms = code.map(|_| (t.elapsed().as_secs_f64() * 1000.0).round().max(1.0) as u32);
    (code, val, ms)
}

pub(crate) fn parse_direct_speedtest(val: &Value) -> Option<(Option<String>, String, Option<String>)> {
    let ip = val.get("ip").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let country = val.get("country").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let prov = val.get("province").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let city = val.get("city").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let isp = val.get("isp").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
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

pub(crate) fn parse_direct_ipip(val: &Value) -> Option<(Option<String>, String, Option<String>)> {
    let data = val.get("data")?;
    let ip = data.get("ip").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let loc_arr = data.get("location").and_then(Value::as_array)?;
    let get = |i: usize| loc_arr.get(i).and_then(Value::as_str).map(str::trim).unwrap_or("");
    let (country, prov, city, isp_raw) = (get(0), get(1), get(2), get(4));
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

async fn probe_direct_raw() -> Option<(Option<String>, String, Option<String>, u32)> {
    let client = direct_probe_client()?;
    let t1 = Instant::now();
    if let Ok(resp) = client.get("https://forge.speedtest.cn/api/location/info").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some((ip, loc, isp)) = parse_direct_speedtest(&val) {
                    let ms = (t1.elapsed().as_secs_f64() * 1000.0).round().max(1.0) as u32;
                    return Some((ip, loc, isp, ms));
                }
            }
        }
    }
    let t2 = Instant::now();
    if let Ok(resp) = client.get("https://myip.ipip.net/json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some((ip, loc, isp)) = parse_direct_ipip(&val) {
                    let ms = (t2.elapsed().as_secs_f64() * 1000.0).round().max(1.0) as u32;
                    return Some((ip, loc, isp, ms));
                }
            }
        }
    }
    None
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

async fn enrich_ip(
    ip: &str,
    existing_ipquery: Option<IpapiData>,
    fallback_cc: Option<String>,
    fallback_city: Option<String>,
    fallback_asn: Option<String>,
    fallback_org: Option<String>,
) -> ExitIpDetail {
    let v4 = ip.parse::<Ipv4Addr>().ok();
    let (ipq, ipapi, dnsbl_items) = tokio::join!(
        async {
            match existing_ipquery {
                Some(data) => data,
                None => fetch_ipquery(ip).await,
            }
        },
        fetch_ipapi(ip),
        async {
            match v4 {
                Some(addr) => query_all_dnsbl(addr).await,
                None => Vec::new(),
            }
        },
    );
    let intel = merge_ip_intel(ipq, ipapi);
    let dnsbl_checked = dnsbl_items.iter().filter(|d| d.error.is_none()).count() as u32;
    let dnsbl_listed = dnsbl_items.iter().filter(|d| d.listed).count() as u32;
    let country_code = intel.country_code.clone().or(fallback_cc);
    let city = intel.city.clone().or(fallback_city);
    let asn = intel.asn.clone().or(fallback_asn);
    let org = intel.org.clone().or(fallback_org);
    let flag = country_code.as_deref().map(country_code_to_flag).unwrap_or_else(|| "🌐".into());
    let country_zh = region_label(&flag);
    let region_label_str = match (country_zh.is_empty(), city.as_deref()) {
        (false, Some(c)) => format!("{country_zh} · {c}"),
        (false, None) => country_zh.to_string(),
        (true, Some(c)) => c.to_string(),
        (true, None) => country_code.clone().unwrap_or_else(|| "未知地区".into()),
    };
    let (ip_kind, ip_kind_label) = classify_ip_kind(&intel);
    let (purity_score, purity_level) = compute_exit_purity(&intel, dnsbl_checked, dnsbl_listed);

    ExitIpDetail {
        ip: ip.to_string(),
        flag,
        country_code,
        region_label: region_label_str,
        city,
        asn,
        org,
        ip_kind: ip_kind.into(),
        ip_kind_label: ip_kind_label.into(),
        purity_score,
        purity_level: purity_level.into(),
        is_proxy: intel.is_proxy,
        is_vpn: intel.is_vpn,
        is_tor: intel.is_tor,
        is_abuser: intel.is_abuser,
        dnsbl_checked,
        dnsbl_listed,
        risk_score: intel.abuser_score,
    }
}

pub async fn probe_exit_profile() -> ExitProfileSnapshot {
    let now = Utc::now();
    let checked_at = now.to_rfc3339();
    let checked_at_ms = now.timestamp_millis();

    let Some(nr_client) = no_redirect_client() else {
        return ExitProfileSnapshot {
            checked_at,
            checked_at_ms,
            mode: "unknown".into(),
            active_proxy: None,
            overseas: None,
            ai_exit: None,
            ai_same_as_overseas: true,
            ai_services: Vec::new(),
            web_checks: Vec::new(),
            direct: None,
            ipv6_leak: None,
            google_region: None,
            google_status: "unavailable".into(),
            error: Some("HTTP 客户端初始化失败".into()),
        };
    };

    let (
        proxy_info,
        overseas_seed,
        gpt_trace,
        gpt_hdr,
        claude_trace,
        claude_api,
        gemini_hdr,
        google_jump,
        google_204,
        github_zen,
        direct_raw,
        ipv6_leak_raw,
    ) = tokio::join!(
        crate::mihomo::detect_active_proxy(),
        fetch_overseas_seed(),
        fetch_cf_trace(nr_client, "https://chatgpt.com/cdn-cgi/trace"),
        timed_head(nr_client, "https://chatgpt.com/", "cf-mitigated"),
        fetch_cf_trace(nr_client, "https://claude.ai/cdn-cgi/trace"),
        timed_head(nr_client, "https://api.anthropic.com/", "cf-mitigated"),
        timed_head(nr_client, "https://gemini.google.com/", "location"),
        timed_head(nr_client, "http://www.google.com/", "location"),
        timed_head(nr_client, "https://www.google.com/generate_204", "date"),
        timed_head(nr_client, "https://api.github.com/zen", "date"),
        probe_direct_raw(),
        probe_ipv6_leak(),
    );

    let mode = proxy_info
        .mode
        .as_deref()
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "unknown".into());
    let gpt: CfTrace = gpt_trace.unwrap_or_default();
    let claude: CfTrace = claude_trace.unwrap_or_default();
    let ai_trace_ip = gpt
        .ip
        .clone()
        .or_else(|| claude.ip.clone())
        .filter(|ip| ip.parse::<Ipv4Addr>().is_ok());

    let primary_ip = overseas_seed
        .as_ref()
        .map(|s| s.ip.clone())
        .or_else(|| ai_trace_ip.clone());
    let ai_split_ip = match (primary_ip.as_deref(), ai_trace_ip.as_deref()) {
        (Some(p), Some(a)) if p != a => Some(a.to_string()),
        _ => None,
    };

    let (overseas, ai_exit) = tokio::join!(
        async {
            let ip = primary_ip.as_deref()?;
            let seed = overseas_seed.as_ref();
            Some(
                enrich_ip(
                    ip,
                    seed.and_then(|s| s.ipquery.clone()),
                    seed.and_then(|s| s.fallback_cc.clone()),
                    seed.and_then(|s| s.fallback_city.clone()),
                    seed.and_then(|s| s.fallback_asn.clone()),
                    seed.and_then(|s| s.fallback_org.clone()),
                )
                .await,
            )
        },
        async {
            let ip = ai_split_ip.as_deref()?;
            Some(enrich_ip(ip, None, None, None, None, None).await)
        }
    );

    let ai_risks = build_ai_risk_items(
        gpt_hdr.0,
        gpt.loc.clone(),
        gpt.warp.clone(),
        &gpt_hdr.1,
        claude.loc.clone(),
        claude.warp.clone(),
        claude_api.0,
        &claude_api.1,
        gemini_hdr.0,
        &gemini_hdr.1,
    );
    let ai_latencies = [gpt_hdr.2, claude_api.2, gemini_hdr.2];
    let ai_ips = [gpt.ip.clone(), claude.ip.clone(), None];
    let ai_services: Vec<ExitAiService> = ai_risks
        .into_iter()
        .enumerate()
        .map(|(i, r)| ExitAiService {
            key: r.key,
            name: r.name,
            status: r.status,
            region: r.region,
            exit_ip: ai_ips.get(i).cloned().flatten(),
            latency_ms: ai_latencies.get(i).copied().flatten(),
            detail: r.detail,
        })
        .collect();

    let google_region = parse_google_jump_gl(&google_jump.1);
    let google_ok = google_204.0.is_some_and(|c| c < 400);
    let expected_cc = overseas.as_ref().and_then(|o| o.country_code.as_deref());
    let google_status = match (google_region.as_deref(), expected_cc, google_ok) {
        (Some(cc), _, _) if cc.eq_ignore_ascii_case("CN") => "cn_locked",
        (Some(cc), Some(exp), _) if !cc.eq_ignore_ascii_case(exp) => "drifted",
        (Some(_), _, _) | (None, _, true) => "ok",
        _ => "unavailable",
    }
    .to_string();

    let web_checks = vec![
        ExitWebCheck {
            key: "google".into(),
            name: "Google".into(),
            ok: google_ok && google_status != "cn_locked",
            region: google_region.clone(),
            latency_ms: google_204.2.or(google_jump.2),
            detail: match google_status.as_str() {
                "cn_locked" => "地区判定 CN".into(),
                "drifted" => format!("归属漂移 {}", google_region.as_deref().unwrap_or("--")),
                "ok" => google_region
                    .as_deref()
                    .map(|cc| format!("区域 {cc}"))
                    .unwrap_or_else(|| "正常可达".into()),
                _ => "暂不可达".into(),
            },
        },
        ExitWebCheck {
            key: "github".into(),
            name: "GitHub".into(),
            ok: github_zen.0.is_some_and(|c| c < 500),
            region: overseas.as_ref().and_then(|o| o.country_code.clone()),
            latency_ms: github_zen.2,
            detail: if github_zen.0.is_some_and(|c| c < 500) {
                "连通正常".into()
            } else {
                "连接超时".into()
            },
        },
    ];

    let direct = direct_raw.map(|(ip, loc, isp, ms)| {
        let same_as_proxy = match (ip.as_deref(), overseas.as_ref().map(|o| o.ip.as_str())) {
            (Some(d), Some(o)) => d == o,
            _ => false,
        };
        let is_direct = mode == "direct" || (!same_as_proxy && mode != "global");
        DirectExitInfo {
            ip,
            location: if !is_direct && mode == "global" {
                overseas
                    .as_ref()
                    .map(|o| format!("全局经代理 · {}", o.region_label))
                    .unwrap_or(loc)
            } else {
                loc
            },
            isp,
            latency_ms: Some(ms),
            is_direct,
        }
    });

    let ipv6_leak = overseas.as_ref().and(ipv6_leak_raw);
    let error = if overseas.is_none() && direct.is_none() {
        Some("无法探测当前网络出口，请检查网络连接".into())
    } else {
        None
    };

    ExitProfileSnapshot {
        checked_at,
        checked_at_ms,
        mode,
        active_proxy: proxy_info.proxy_name,
        overseas,
        ai_same_as_overseas: ai_exit.is_none(),
        ai_exit,
        ai_services,
        web_checks,
        direct,
        ipv6_leak,
        google_region,
        google_status,
        error,
    }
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
    }
}
