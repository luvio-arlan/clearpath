mod parse;

use crate::exit_detect::country_code_to_flag;
use crate::ip_care::eval::{build_ai_risk_items, parse_google_jump_gl};
use crate::ip_care::exit::{fetch_cf_trace, head_status_and_header, CfTrace};
use crate::ip_care::intel::{normalize_cc, parse_ipquery_json, IpapiData};
use crate::ip_care::{
    fetch_ipapi, fetch_ipquery, merge_ip_intel, no_redirect_client, query_all_dnsbl,
    read_bounded_json,
};
use crate::dns_leak::{evaluate_ipv6_probe, probe_ipv6_raw, Ipv6RawProbe};
use crate::local_probe::{fetch_exit_ipv4, leak_v4_client};
use crate::subscription::parser::region_label;
use parse::{
    classify_ip_kind, compute_exit_purity, is_google_probe_host, parse_direct_ipip, parse_direct_qq,
    parse_direct_speedtest, parse_google_client_subnet, resolve_google_exit, split_ipinfo_org,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Mutex, OnceLock};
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
    pub exit_source: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipv6_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_ipv6: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipv6_summary: Option<String>,
    pub google_region: Option<String>,
    pub google_status: String,
    pub partial: bool,
    pub error: Option<String>,
}

static DIRECT_CLIENT: OnceLock<Client> = OnceLock::new();

fn direct_probe_client() -> Option<&'static Client> {
    if DIRECT_CLIENT.get().is_none() {
        if let Ok(c) = crate::platform::http::client_builder()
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

#[derive(Clone, Default)]
struct Fallback {
    cc: Option<String>,
    city: Option<String>,
    asn: Option<String>,
    org: Option<String>,
}

struct OverseasSeed {
    ip: String,
    ipquery: Option<IpapiData>,
    fallback: Fallback,
}

fn non_empty(val: &Value, key: &str) -> Option<String> {
    val.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

async fn fetch_overseas_seed() -> Option<OverseasSeed> {
    fetch_seed_via(leak_v4_client()?).await
}

/// 经任意出站客户端（如出口探针监听）实测出口 IP 与信誉，信誉按 IP 缓存。
pub async fn probe_exit_via(client: &Client) -> Option<ExitIpDetail> {
    let seed = fetch_seed_via(client).await?;
    if let Some(hit) = cached_detail(&seed.ip) {
        return Some(hit);
    }
    Some(enrich_ip(&seed.ip, seed.ipquery, &seed.fallback).await)
}

async fn cf_trace_ip(client: &Client, url: &str) -> Option<String> {
    tokio::time::timeout(Duration::from_secs(5), fetch_cf_trace(client, url))
        .await
        .ok()??
        .ip
        .filter(|ip| ip.parse::<Ipv4Addr>().is_ok())
}

/// 直探目标自身 `/cdn-cgi/trace`；未托管于 Cloudflare 的 Google / AI 域名回退 Google ECS 或同节点 AI 探针，避免误回退普通出海出口。
pub async fn probe_host_exit_via(client: &Client, host: &str) -> Option<ExitIpDetail> {
    let target = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
    let ip = match cf_trace_ip(client, &format!("https://{target}/cdn-cgi/trace")).await {
        Some(ip) => ip,
        None if is_google_probe_host(host) => {
            let (sub, ai, seed) = tokio::join!(fetch_google_subnet(client), cf_trace_ip(client, "https://claude.ai/cdn-cgi/trace"), fetch_seed_via(client));
            resolve_google_exit(sub.as_deref(), &[ai.as_deref(), seed.as_ref().map(|s| s.ip.as_str())])
                .filter(|ip| ip.parse::<Ipv4Addr>().is_ok())
                .or(ai)?
        }
        None if crate::subscription::compose::is_ai_session_host(host) => match cf_trace_ip(client, "https://claude.ai/cdn-cgi/trace").await {
            Some(ip) => ip,
            None => cf_trace_ip(client, "https://chatgpt.com/cdn-cgi/trace").await?,
        },
        None => return None,
    };
    match cached_detail(&ip) {
        Some(hit) => Some(hit),
        None => Some(enrich_ip(&ip, None, &Fallback::default()).await),
    }
}

async fn fetch_seed_via(client: &Client) -> Option<OverseasSeed> {
    if let Ok(resp) = client.get("https://api.ipquery.io/?format=json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(ip) = non_empty(&val, "ip") {
                    return Some(OverseasSeed { ip, ipquery: Some(parse_ipquery_json(&val)), fallback: Fallback::default() });
                }
            }
        }
    }
    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if resp.status().is_success() {
            if let Some(val) = read_bounded_json(resp).await {
                if let Some(ip) = non_empty(&val, "ip") {
                    let (asn, org) = split_ipinfo_org(val.get("org").and_then(Value::as_str));
                    let fallback = Fallback {
                        cc: normalize_cc(val.get("country").and_then(Value::as_str)),
                        city: non_empty(&val, "city"),
                        asn,
                        org,
                    };
                    return Some(OverseasSeed { ip, ipquery: None, fallback });
                }
            }
        }
    }
    let ip = fetch_exit_ipv4(client).await?;
    Some(OverseasSeed { ip, ipquery: None, fallback: Fallback::default() })
}

fn elapsed_ms(t: Instant) -> u32 {
    (t.elapsed().as_secs_f64() * 1000.0).round().max(1.0) as u32
}

// 首包含 TCP/TLS/代理握手（~4 RTT），延迟取复用连接的第二次往返，才是用户实际感知的响应速度。
async fn timed_head(client: &Client, url: &str, hdr: &str) -> (Option<u16>, String, Option<u32>) {
    let cold = Instant::now();
    let (code, val) = head_status_and_header(client, url, hdr).await;
    if code.is_none() {
        return (None, val, None);
    }
    let cold_ms = elapsed_ms(cold);
    let warm = Instant::now();
    let warm_ms = client.head(url).send().await.ok().map(|_| elapsed_ms(warm));
    (code, val, Some(warm_ms.unwrap_or(cold_ms)))
}

async fn fetch_google_subnet(client: &Client) -> Option<String> {
    let resp = client
        .get("https://dns.google/resolve?name=o-o.myaddr.l.google.com&type=TXT")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    parse_google_client_subnet(&read_bounded_json(resp).await?)
}

async fn direct_lookup(client: &Client, url: &str, parse: fn(&Value) -> Option<parse::DirectParsed>) -> Option<parse::DirectParsed> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    read_bounded_json(resp).await.as_ref().and_then(parse)
}

// 国内 IP 归属接口常被 WAF 按来源拦截，多源并发取首个成功；延迟独立取国内站点复用连接往返。
async fn probe_direct_raw() -> Option<(Option<String>, String, Option<String>, u32)> {
    let client = direct_probe_client()?;
    let (ipip, qq, speedtest, site) = tokio::join!(
        direct_lookup(client, "https://myip.ipip.net/json", parse_direct_ipip),
        direct_lookup(client, "https://r.inews.qq.com/api/ip2city", parse_direct_qq),
        direct_lookup(client, "https://forge.speedtest.cn/api/location/info", parse_direct_speedtest),
        timed_head(client, "https://www.baidu.com/", "date"),
    );
    let latency = site.2;
    match ipip.or(qq).or(speedtest) {
        Some((ip, loc, isp)) => Some((ip, loc, isp, latency.unwrap_or(0))),
        None => latency.map(|ms| (None, "国内站点可达".to_string(), None, ms)),
    }
}

fn build_detail(ip: &str, intel: &IpapiData, dnsbl: Option<(u32, u32)>, fb: &Fallback) -> ExitIpDetail {
    let country_code = intel.country_code.clone().or_else(|| fb.cc.clone());
    let city = intel.city.clone().or_else(|| fb.city.clone());
    let flag = country_code.as_deref().map(country_code_to_flag).unwrap_or_else(|| "🌐".into());
    let country_zh = region_label(&flag);
    let region_label_str = match (country_zh.is_empty(), city.as_deref()) {
        (false, Some(c)) => format!("{country_zh} · {c}"),
        (false, None) => country_zh.to_string(),
        (true, Some(c)) => c.to_string(),
        (true, None) => country_code.clone().unwrap_or_else(|| "未知地区".into()),
    };
    let (ip_kind, ip_kind_label) = classify_ip_kind(intel);
    let (dnsbl_checked, dnsbl_listed) = dnsbl.unwrap_or((0, 0));
    let (purity_score, purity_level) = match dnsbl {
        Some(_) => compute_exit_purity(intel, dnsbl_checked, dnsbl_listed),
        None => (None, "pending"),
    };
    ExitIpDetail {
        ip: ip.to_string(),
        flag,
        country_code,
        region_label: region_label_str,
        city,
        asn: intel.asn.clone().or_else(|| fb.asn.clone()),
        org: intel.org.clone().or_else(|| fb.org.clone()),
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

const INTEL_TTL: Duration = Duration::from_secs(15 * 60);
const INTEL_CACHE_MAX: usize = 16;
static INTEL_CACHE: OnceLock<Mutex<HashMap<String, (Instant, ExitIpDetail)>>> = OnceLock::new();

fn cached_detail(ip: &str) -> Option<ExitIpDetail> {
    let guard = INTEL_CACHE.get_or_init(Default::default).lock().ok()?;
    guard.get(ip).filter(|(at, _)| at.elapsed() < INTEL_TTL).map(|(_, d)| d.clone())
}

fn store_detail(detail: &ExitIpDetail) {
    if let Ok(mut guard) = INTEL_CACHE.get_or_init(Default::default).lock() {
        guard.retain(|_, (at, _)| at.elapsed() < INTEL_TTL);
        if guard.len() >= INTEL_CACHE_MAX {
            guard.clear();
        }
        guard.insert(detail.ip.clone(), (Instant::now(), detail.clone()));
    }
}

async fn enrich_ip(ip: &str, existing: Option<IpapiData>, fb: &Fallback) -> ExitIpDetail {
    let v4 = ip.parse::<Ipv4Addr>().ok();
    let (ipq, ipapi, dnsbl_items) = tokio::join!(
        async {
            match existing {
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
    let checked = dnsbl_items.iter().filter(|d| d.error.is_none()).count() as u32;
    let listed = dnsbl_items.iter().filter(|d| d.listed).count() as u32;
    let detail = build_detail(ip, &intel, Some((checked, listed)), fb);
    if detail.purity_score.is_some() || checked > 0 {
        store_detail(&detail);
    }
    detail
}

type Head = (Option<u16>, String, Option<u32>);

struct Probe {
    checked_at: String,
    checked_at_ms: i64,
    mode: String,
    active_proxy: Option<String>,
    seed: Option<OverseasSeed>,
    primary_ip: Option<String>,
    ai_split_ip: Option<String>,
    gpt: CfTrace,
    claude: CfTrace,
    gpt_hdr: Head,
    claude_api: Head,
    gemini_hdr: Head,
    google_jump: Head,
    google_204: Head,
    github_zen: Head,
    google_subnet: Option<String>,
    direct_raw: Option<(Option<String>, String, Option<String>, u32)>,
    ipv6_raw: Ipv6RawProbe,
}

impl Probe {
    fn quick_detail(&self, ip: &str) -> ExitIpDetail {
        let seed = self.seed.as_ref().filter(|s| s.ip == ip);
        let intel = seed.and_then(|s| s.ipquery.clone()).unwrap_or_default();
        let fb = seed.map(|s| s.fallback.clone()).unwrap_or_default();
        build_detail(ip, &intel, None, &fb)
    }
}

fn assemble(p: &Probe, overseas: Option<ExitIpDetail>, ai_exit: Option<ExitIpDetail>, partial: bool) -> ExitProfileSnapshot {
    let ai_risks = build_ai_risk_items(
        p.gpt_hdr.0,
        p.gpt.loc.clone(),
        p.gpt.warp.clone(),
        &p.gpt_hdr.1,
        p.claude.loc.clone(),
        p.claude.warp.clone(),
        p.claude_api.0,
        &p.claude_api.1,
        p.gemini_hdr.0,
        &p.gemini_hdr.1,
    );
    let google_region = parse_google_jump_gl(&p.google_jump.1);
    let gemini_ip = resolve_google_exit(
        p.google_subnet.as_deref(),
        &[p.gpt.ip.as_deref(), p.claude.ip.as_deref(), p.primary_ip.as_deref()],
    );
    let exits = [
        (p.gpt.ip.clone(), "cloudflare", p.gpt_hdr.2, None),
        (p.claude.ip.clone(), "cloudflare", p.claude_api.2, None),
        (gemini_ip, "google", p.gemini_hdr.2, google_region.clone()),
    ];
    let ai_services: Vec<ExitAiService> = ai_risks
        .into_iter()
        .zip(exits)
        .map(|(r, (exit_ip, source, latency_ms, region))| ExitAiService {
            key: r.key,
            name: r.name,
            status: r.status,
            region: r.region.or(region),
            exit_source: exit_ip.is_some().then(|| source.to_string()),
            exit_ip,
            latency_ms,
            detail: r.detail,
        })
        .collect();

    let google_ok = p.google_204.0.is_some_and(|c| c < 400);
    let expected_cc = overseas.as_ref().and_then(|o| o.country_code.as_deref());
    let google_status = match (google_region.as_deref(), expected_cc, google_ok) {
        (Some(cc), _, _) if cc.eq_ignore_ascii_case("CN") => "cn_locked",
        (Some(cc), Some(exp), _) if !cc.eq_ignore_ascii_case(exp) => "drifted",
        (Some(_), _, _) | (None, _, true) => "ok",
        _ => "unavailable",
    }
    .to_string();
    let github_ok = p.github_zen.0.is_some_and(|c| c < 500);
    let web_checks = vec![
        ExitWebCheck {
            key: "google".into(),
            name: "Google".into(),
            ok: google_ok && google_status != "cn_locked",
            region: google_region.clone(),
            latency_ms: p.google_204.2.or(p.google_jump.2),
            detail: match google_status.as_str() {
                "cn_locked" => "地区判定 CN".into(),
                "drifted" => format!("归属漂移 {}", google_region.as_deref().unwrap_or("--")),
                "ok" => google_region.as_deref().map(|cc| format!("区域 {cc}")).unwrap_or_else(|| "正常可达".into()),
                _ => "暂不可达".into(),
            },
        },
        ExitWebCheck {
            key: "github".into(),
            name: "GitHub".into(),
            ok: github_ok,
            region: overseas.as_ref().and_then(|o| o.country_code.clone()),
            latency_ms: p.github_zen.2,
            detail: if github_ok { "连通正常".into() } else { "连接超时".into() },
        },
    ];

    let direct = p.direct_raw.clone().map(|(ip, loc, isp, ms)| {
        let same_as_proxy = match (ip.as_deref(), overseas.as_ref().map(|o| o.ip.as_str())) {
            (Some(d), Some(o)) => d == o,
            _ => false,
        };
        let is_direct = p.mode == "direct" || (!same_as_proxy && p.mode != "global");
        let location = match (is_direct, overseas.as_ref()) {
            (false, Some(o)) if p.mode == "global" => format!("全局经代理 · {}", o.region_label),
            _ => loc,
        };
        DirectExitInfo { ip, location, isp, latency_ms: (ms > 0).then_some(ms), is_direct }
    });

    let ipv6 = overseas.as_ref().map(|o| evaluate_ipv6_probe(&p.ipv6_raw, o.country_code.as_deref()));
    let error = (overseas.is_none() && direct.is_none()).then(|| "无法探测当前网络出口，请检查网络连接".to_string());
    ExitProfileSnapshot {
        checked_at: p.checked_at.clone(),
        checked_at_ms: p.checked_at_ms,
        mode: p.mode.clone(),
        active_proxy: p.active_proxy.clone(),
        ipv6_leak: ipv6.as_ref().and_then(|v| v.ipv6_leak),
        ipv6_status: ipv6.as_ref().and_then(|v| v.ipv6_status.clone()),
        exit_ipv6: ipv6.as_ref().and_then(|v| v.exit_ipv6.clone()),
        ipv6_summary: ipv6.and_then(|v| v.ipv6_summary),
        overseas,
        ai_same_as_overseas: ai_exit.is_none(),
        ai_exit,
        ai_services,
        web_checks,
        direct,
        google_region,
        google_status,
        partial,
        error,
    }
}

fn unavailable_snapshot(checked_at: String, checked_at_ms: i64) -> ExitProfileSnapshot {
    ExitProfileSnapshot {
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
        ipv6_status: None,
        exit_ipv6: None,
        ipv6_summary: None,
        google_region: None,
        google_status: "unavailable".into(),
        partial: false,
        error: Some("HTTP 客户端初始化失败".into()),
    }
}

const SNAPSHOT_TTL_MS: i64 = 10 * 60_000;

/// 出口 IPv4 已通但全部 AI 服务均在传输层超时（无任何 HTTP 响应耗时），属于启动竞态或瞬时抖动，不应长期缓存。
pub(crate) fn snapshot_incomplete(snap: &ExitProfileSnapshot) -> bool {
    snap.error.is_none()
        && snap.mode != "direct"
        && snap.overseas.is_some()
        && !snap.ai_services.is_empty()
        && snap.ai_services.iter().all(|s| s.latency_ms.is_none())
}

/// 引擎、线路、模式与休眠唤醒都会主动清缓存；这里再按主分组当前线路比对，兜住自动测速组静默换线。
pub fn snapshot_reusable(snap: &ExitProfileSnapshot, now_ms: i64, leaf: Option<&str>) -> bool {
    snap.error.is_none()
        && !snap.partial
        && !snapshot_incomplete(snap)
        && crate::clock::is_fresh(now_ms, snap.checked_at_ms, SNAPSHOT_TTL_MS)
        && leaf.is_none_or(|l| snap.active_proxy.as_deref() == Some(l))
}

/// 两段式：连通性与 AI 判定先行（≈1–2s 内通过 `on_partial` 推送），IP 信誉与 DNSBL 随后补全并按 IP 缓存。
pub async fn probe_exit_profile(
    force: bool,
    leaf: Option<String>,
    on_partial: impl FnOnce(&ExitProfileSnapshot),
) -> ExitProfileSnapshot {
    let now = time::OffsetDateTime::now_utc();
    let Some(nr) = no_redirect_client() else {
        return unavailable_snapshot(crate::clock::rfc3339(now), crate::clock::millis(now));
    };

    let (proxy_info, seed, gpt, gpt_hdr, claude, claude_api, gemini_hdr, google_jump, google_204, github_zen, google_subnet, direct_raw, ipv6_raw) = tokio::join!(
        crate::mihomo::detect_active_proxy(),
        fetch_overseas_seed(),
        fetch_cf_trace(nr, "https://chatgpt.com/cdn-cgi/trace"),
        timed_head(nr, "https://chatgpt.com/", "cf-mitigated"),
        fetch_cf_trace(nr, "https://claude.ai/cdn-cgi/trace"),
        timed_head(nr, "https://api.anthropic.com/", "cf-mitigated"),
        timed_head(nr, "https://gemini.google.com/", "location"),
        timed_head(nr, "http://www.google.com/", "location"),
        timed_head(nr, "https://www.google.com/generate_204", "date"),
        timed_head(nr, "https://api.github.com/zen", "date"),
        fetch_google_subnet(nr),
        probe_direct_raw(),
        probe_ipv6_raw(),
    );

    let gpt = gpt.unwrap_or_default();
    let claude = claude.unwrap_or_default();
    let ai_trace_ip = [gpt.ip.as_deref(), claude.ip.as_deref()]
        .into_iter()
        .flatten()
        .find(|ip| ip.parse::<Ipv4Addr>().is_ok())
        .map(str::to_string);
    let primary_ip = seed.as_ref().map(|s| s.ip.clone()).or_else(|| ai_trace_ip.clone());
    let ai_split_ip = match (primary_ip.as_deref(), ai_trace_ip.as_deref()) {
        (Some(p), Some(a)) if p != a => Some(a.to_string()),
        _ => None,
    };
    let probe = Probe {
        checked_at: crate::clock::rfc3339(now),
        checked_at_ms: crate::clock::millis(now),
        mode: proxy_info.mode.as_deref().map(str::to_ascii_lowercase).unwrap_or_else(|| "unknown".into()),
        active_proxy: leaf.or(proxy_info.proxy_name),
        seed,
        primary_ip,
        ai_split_ip,
        gpt,
        claude,
        gpt_hdr,
        claude_api,
        gemini_hdr,
        google_jump,
        google_204,
        github_zen,
        google_subnet,
        direct_raw,
        ipv6_raw,
    };

    let lookup = |ip: Option<&String>| ip.and_then(|ip| (!force).then(|| cached_detail(ip)).flatten());
    let (hit_main, hit_ai) = (lookup(probe.primary_ip.as_ref()), lookup(probe.ai_split_ip.as_ref()));
    let need_main = probe.primary_ip.is_some() && hit_main.is_none();
    let need_ai = probe.ai_split_ip.is_some() && hit_ai.is_none();
    if !need_main && !need_ai {
        return assemble(&probe, hit_main, hit_ai, false);
    }
    let partial_snap = assemble(
        &probe,
        hit_main.clone().or_else(|| probe.primary_ip.as_deref().map(|ip| probe.quick_detail(ip))),
        hit_ai.clone().or_else(|| probe.ai_split_ip.as_deref().map(|ip| probe.quick_detail(ip))),
        true,
    );
    if !snapshot_incomplete(&partial_snap) {
        on_partial(&partial_snap);
    }

    let (overseas, ai_exit) = tokio::join!(
        async {
            match (hit_main, probe.primary_ip.as_deref()) {
                (Some(hit), _) => Some(hit),
                (None, Some(ip)) => {
                    let seed = probe.seed.as_ref().filter(|s| s.ip == ip);
                    let fb = seed.map(|s| s.fallback.clone()).unwrap_or_default();
                    Some(enrich_ip(ip, seed.and_then(|s| s.ipquery.clone()), &fb).await)
                }
                (None, None) => None,
            }
        },
        async {
            match (hit_ai, probe.ai_split_ip.as_deref()) {
                (Some(hit), _) => Some(hit),
                (None, Some(ip)) => Some(enrich_ip(ip, None, &Fallback::default()).await),
                (None, None) => None,
            }
        }
    );
    assemble(&probe, overseas, ai_exit, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap(at: i64, leaf: Option<&str>) -> ExitProfileSnapshot {
        let mut s = unavailable_snapshot(String::new(), at);
        s.error = None;
        s.active_proxy = leaf.map(Into::into);
        s
    }

    #[test]
    fn reuses_snapshot_only_while_fresh_and_on_same_line() {
        let s = snap(1_000, Some("SJ"));
        assert!(snapshot_reusable(&s, 2_000, Some("SJ")));
        assert!(snapshot_reusable(&s, 2_000, None));
        assert!(!snapshot_reusable(&s, 2_000, Some("LA")), "auto group switched line");
        assert!(!snapshot_reusable(&s, 1_000 + SNAPSHOT_TTL_MS, Some("SJ")));
        assert!(!snapshot_reusable(&s, 500, Some("SJ")), "clock went backwards");
        let mut partial = s.clone();
        partial.partial = true;
        assert!(!snapshot_reusable(&partial, 2_000, Some("SJ")));

        let mut timed_out = s.clone();
        timed_out.mode = "rule".into();
        timed_out.overseas = Some(build_detail("203.0.113.1", &IpapiData::default(), None, &Fallback::default()));
        timed_out.ai_services = vec![ExitAiService {
            key: "chatgpt".into(), name: "ChatGPT".into(), status: "unknown".into(),
            region: None, exit_ip: None, exit_source: None, latency_ms: None, detail: String::new(),
        }];
        assert!(snapshot_incomplete(&timed_out));
        assert!(!snapshot_reusable(&timed_out, 2_000, Some("SJ")));
        timed_out.ai_services[0].latency_ms = Some(210);
        timed_out.ai_services[0].status = "blocked".into();
        assert!(!snapshot_incomplete(&timed_out));
        assert!(snapshot_reusable(&timed_out, 2_000, Some("SJ")));
    }
}
