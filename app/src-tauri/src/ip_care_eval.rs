use crate::models::{
    IpCareAiRiskItem, IpCareDnsblItem, IpCareFinding, IpCareGeoCrossCheck, IpCareGoogleRadar,
    IpCareHistoryPoint, IpCareReport,
};
use serde_json::Value;
use std::net::Ipv4Addr;

#[derive(Default)]
pub(crate) struct IpapiData {
    pub asn: Option<String>,
    pub org: Option<String>,
    pub country_code: Option<String>,
    pub city: Option<String>,
    pub asn_type: Option<String>,
    pub company_type: Option<String>,
    pub is_dual_isp: Option<bool>,
    pub is_datacenter: Option<bool>,
    pub is_proxy: Option<bool>,
    pub is_vpn: Option<bool>,
    pub is_tor: Option<bool>,
    pub is_abuser: Option<bool>,
    pub abuser_score: Option<f64>,
    pub geo: IpCareGeoCrossCheck,
}

pub(crate) fn merge_bool_flag(a: Option<bool>, b: Option<bool>) -> Option<bool> {
    match (a, b) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (Some(false), _) | (_, Some(false)) => Some(false),
        _ => None,
    }
}

pub(crate) fn normalize_cc(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()) {
        Some(s.to_ascii_uppercase())
    } else {
        None
    }
}

pub(crate) fn compute_geo_consistency(checks: &[IpCareGeoCrossCheck]) -> bool {
    let codes: Vec<&str> = checks
        .iter()
        .filter(|c| c.ok)
        .filter_map(|c| c.country_code.as_deref())
        .map(str::trim)
        .filter(|s| s.len() == 2)
        .collect();
    if codes.len() < 2 {
        return true;
    }
    codes.iter().all(|c| c.eq_ignore_ascii_case(codes[0]))
}

pub fn flag_to_country_code(flag: &str) -> Option<&'static str> {
    match flag.trim() {
        "🇺🇸" => Some("US"),
        "🇯🇵" => Some("JP"),
        "🇸🇬" => Some("SG"),
        "🇬🇧" => Some("GB"),
        "🇩🇪" => Some("DE"),
        "🇭🇰" => Some("HK"),
        "🇹🇼" => Some("TW"),
        "🇳🇱" => Some("NL"),
        "🇰🇷" => Some("KR"),
        "🇨🇦" => Some("CA"),
        "🇦🇺" => Some("AU"),
        _ => None,
    }
}

pub fn parse_abuser_score(val: Option<&Value>) -> Option<f64> {
    let v = val?;
    if let Some(n) = v.as_f64() {
        return n.is_finite().then_some(n);
    }
    v.as_str()?
        .split_whitespace()
        .next()?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}

pub(crate) fn parse_ipquery_json(v: &Value) -> IpapiData {
    let trim_str = |p: &str| {
        v.pointer(p)
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let asn = v.pointer("/isp/asn").and_then(|a| {
        a.as_u64().map(|n| format!("AS{n}")).or_else(|| {
            let t = a.as_str()?.trim();
            if t.is_empty() {
                return None;
            }
            let digits = t.strip_prefix("AS").unwrap_or(t);
            digits.parse::<u32>().ok().map(|n| format!("AS{n}"))
        })
    });
    let org = trim_str("/isp/org").or_else(|| trim_str("/isp/isp"));
    let country_code = normalize_cc(v.pointer("/location/country_code").and_then(Value::as_str));
    let city = trim_str("/location/city");
    let is_datacenter = v.pointer("/risk/is_datacenter").and_then(Value::as_bool);
    let asn_type = (is_datacenter == Some(false)).then(|| "isp".to_string());
    let abuser_score = v
        .pointer("/risk/risk_score")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(0.0, 100.0) / 100.0);

    let geo = IpCareGeoCrossCheck {
        provider: "ipquery.io".into(),
        country_code: country_code.clone(),
        city: city.clone(),
        asn: asn.clone(),
        org: org.clone(),
        ok: country_code.is_some(),
    };
    IpapiData {
        asn,
        org,
        country_code,
        city,
        asn_type,
        company_type: None,
        is_dual_isp: None,
        is_datacenter,
        is_proxy: v.pointer("/risk/is_proxy").and_then(Value::as_bool),
        is_vpn: v.pointer("/risk/is_vpn").and_then(Value::as_bool),
        is_tor: v.pointer("/risk/is_tor").and_then(Value::as_bool),
        is_abuser: None,
        abuser_score,
        geo,
    }
}

pub(crate) fn parse_ipapi_json(v: &Value) -> IpapiData {
    let asn = v.pointer("/asn/asn").and_then(|a| {
        a.as_u64().map(|n| format!("AS{n}")).or_else(|| {
            a.as_str().map(|s| {
                let t = s.trim();
                if t.starts_with("AS") {
                    t.to_string()
                } else {
                    format!("AS{t}")
                }
            })
        })
    });
    let trim_str = |p: &str| {
        v.pointer(p)
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    // Anonymous free-tier responses use flat ASN/company strings and omit abuse data.
    let flat_asn = v.get("asn").and_then(Value::as_str).and_then(|s| s.split_whitespace().next());
    let asn = asn.or_else(|| {
        let digits = flat_asn?.strip_prefix("AS")?;
        digits.parse::<u32>().ok().map(|n| format!("AS{n}"))
    });
    let org = trim_str("/asn/org").or_else(|| trim_str("/company/name")).or_else(|| trim_str("/company"));
    let asn_type = trim_str("/asn/type").map(|s| s.to_ascii_lowercase());
    let company_type = trim_str("/company/type").map(|s| s.to_ascii_lowercase());
    let is_dual_isp = match (asn_type.as_deref(), company_type.as_deref()) {
        (Some(a), Some(c)) => Some(a == "isp" && c == "isp"),
        _ => None,
    };
    let country_code = normalize_cc(v.pointer("/location/country_code").and_then(Value::as_str));
    let city = trim_str("/location/city").or_else(|| trim_str("/city"));
    let abuser_score = parse_abuser_score(v.pointer("/company/abuser_score"))
        .or_else(|| parse_abuser_score(v.pointer("/asn/abuser_score")));

    let geo = IpCareGeoCrossCheck {
        provider: "ipapi.is".into(),
        country_code: country_code.clone(),
        city: city.clone(),
        asn: asn.clone(),
        org: org.clone(),
        ok: country_code.is_some() || asn.is_some(),
    };
    IpapiData {
        asn,
        org,
        country_code,
        city,
        asn_type,
        company_type,
        is_dual_isp,
        is_datacenter: v.get("is_datacenter").and_then(Value::as_bool),
        is_proxy: v.get("is_proxy").and_then(Value::as_bool),
        is_vpn: v.get("is_vpn").and_then(Value::as_bool),
        is_tor: v.get("is_tor").and_then(Value::as_bool),
        is_abuser: v.get("is_abuser").and_then(Value::as_bool),
        abuser_score,
        geo,
    }
}

pub fn is_dnsbl_policy_code(ip: &str) -> bool {
    ip.trim().starts_with("127.255.255.")
}

pub fn classify_dnsbl_answer(zone: &str, label: &str, answers: &[String]) -> IpCareDnsblItem {
    for ans in answers {
        let trimmed = ans.trim();
        if is_dnsbl_policy_code(trimmed) {
            return IpCareDnsblItem {
                zone: zone.into(),
                label: label.into(),
                listed: false,
                return_code: Some("resolver-policy".into()),
                error: Some("公共解析器策略限制".into()),
            };
        }
        if let Ok(v4) = trimmed.parse::<Ipv4Addr>() {
            let [a, b, c, d] = v4.octets();
            if a == 127 && b == 0 && c == 0 && d != 1 {
                return IpCareDnsblItem {
                    zone: zone.into(),
                    label: label.into(),
                    listed: true,
                    return_code: Some(trimmed.to_string()),
                    error: None,
                };
            }
        }
    }
    IpCareDnsblItem {
        zone: zone.into(),
        label: label.into(),
        listed: false,
        return_code: None,
        error: None,
    }
}

pub fn parse_google_jump_gl(location: &str) -> Option<String> {
    let url = reqwest::Url::parse(location.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    let domain = host.strip_prefix("www.").unwrap_or(host);
    for (needle, cc) in [
        ("google.cn", "CN"),
        ("g.cn", "CN"),
        ("google.com.hk", "HK"),
        ("google.com.tw", "TW"),
        ("google.co.jp", "JP"),
        ("google.co.uk", "GB"),
        ("google.com.sg", "SG"),
        ("google.de", "DE"),
        ("google.nl", "NL"),
        ("google.co.kr", "KR"),
        ("google.ca", "CA"),
        ("google.com.au", "AU"),
    ] {
        if domain == needle {
            return Some(cc.into());
        }
    }
    if domain != "google.com" { return None; }
    url.query_pairs().find(|(key, _)| key == "gl").and_then(|(_, value)| normalize_cc(Some(&value)))
}

pub fn extract_youtube_gl(body: &str) -> Option<String> {
    for key in ["\"GL\"", "\"INNERTUBE_CONTEXT_GL\"", "\"contentRegion\"", "\"countryCode\""] {
        for (pos, _) in body.match_indices(key) {
            let tail = body[pos + key.len()..].trim_ascii_start();
            let Some(cc) = tail.strip_prefix(':').map(str::trim_ascii_start) else { continue };
            if let Some((value, _)) = cc.strip_prefix('"').and_then(|s| s.split_once('"')) {
                if value.len() == 2 && value.bytes().all(|c| c.is_ascii_alphabetic()) {
                    return Some(value.to_ascii_uppercase());
                }
            }
        }
    }
    None
}

const AI_RESTRICTED_REGIONS: &[&str] = &["CN", "HK", "MO", "RU", "BY", "KP", "IR", "SY", "CU"];

fn is_restricted_region(cc: Option<&str>) -> bool {
    cc.is_some_and(|c| AI_RESTRICTED_REGIONS.iter().any(|r| r.eq_ignore_ascii_case(c)))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_ai_risk_items(
    gpt_code: Option<u16>,
    gpt_loc: Option<String>,
    gpt_warp: Option<String>,
    gpt_cf: &str,
    claude_loc: Option<String>,
    claude_warp: Option<String>,
    claude_api_code: Option<u16>,
    claude_api_cf: &str,
    gemini_code: Option<u16>,
    gemini_loc: &str,
) -> Vec<IpCareAiRiskItem> {
    let final_code = |code: Option<u16>| code.filter(|c| (200..600).contains(c));
    let (gpt_code, claude_api_code, gemini_code) = (
        final_code(gpt_code), final_code(claude_api_code), final_code(gemini_code),
    );
    let is_cf = |hdr: &str| hdr.trim().eq_ignore_ascii_case("challenge");
    fn clean_warp(w: &Option<String>) -> &str {
        w.as_deref().filter(|v| matches!(*v, "on" | "off" | "plus")).unwrap_or("未知")
    }
    let (gpt_status, gpt_detail) = if is_restricted_region(gpt_loc.as_deref()) {
        ("blocked", format!("trace={} · 地区不受支持", gpt_loc.as_deref().unwrap_or("未知")))
    } else {
        match gpt_code {
            None => ("unavailable", "未收到 ChatGPT 响应".to_string()),
            Some(c) if is_cf(gpt_cf) => ("challenge", format!("HTTP {c} · 触发 Cloudflare 盾质询")),
            Some(c @ (403 | 451)) => ("blocked", format!("HTTP {c} · 区域或 IP 受限")),
            Some(c) if c < 400 => (
                "clean",
                format!(
                    "HTTP {c} · trace={} · warp={}",
                    gpt_loc.as_deref().unwrap_or("未知"),
                    clean_warp(&gpt_warp),
                ),
            ),
            Some(c) => ("unavailable", format!("服务端返回 HTTP {c}")),
        }
    };
    let (cl_status, cl_detail) = if is_restricted_region(claude_loc.as_deref()) {
        ("blocked", format!("trace={} · 地区不受支持", claude_loc.as_deref().unwrap_or("未知")))
    } else {
        match claude_api_code {
            Some(c) if is_cf(claude_api_cf) => ("challenge", format!("API HTTP {c} · Cloudflare 质询")),
            Some(c @ (403 | 451)) => ("blocked", format!("API HTTP {c} · IP 或地区受限")),
            Some(c @ (429 | 500..=599)) => ("unavailable", format!("API HTTP {c} · 服务端限流或异常")),
            Some(c) if c < 500 => (
                "clean",
                format!(
                    "API HTTP {c} · trace={} · warp={}",
                    claude_loc.as_deref().unwrap_or("未知"),
                    clean_warp(&claude_warp),
                ),
            ),
            Some(c) => ("unavailable", format!("API HTTP {c}")),
            None => match claude_loc.as_deref() {
                Some(loc) => ("unavailable", format!("API 无响应 · trace={loc}")),
                None => ("unavailable", "未收到 Claude / Anthropic 响应".to_string()),
            },
        }
    };
    let loc_low = gemini_loc.to_ascii_lowercase();
    let (gm_status, gm_detail) = match gemini_code {
        None => ("unavailable", "未收到 Gemini 响应".to_string()),
        Some(c @ (403 | 451)) => ("blocked", format!("HTTP {c} · 地区受限")),
        Some(c) if loc_low.contains("google.cn") || loc_low.contains("unavailable") => {
            ("blocked", format!("HTTP {c} · 重定向至不可用区域"))
        }
        Some(c) if c < 400 => ("clean", format!("HTTP {c} · 出口正常可访问")),
        Some(c) => ("unavailable", format!("服务端返回 HTTP {c}")),
    };

    vec![
        IpCareAiRiskItem {
            key: "chatgpt".into(),
            name: "ChatGPT".into(),
            status: gpt_status.into(),
            http_code: gpt_code,
            region: gpt_loc,
            detail: gpt_detail,
        },
        IpCareAiRiskItem {
            key: "claude".into(),
            name: "Claude".into(),
            status: cl_status.into(),
            http_code: claude_api_code,
            region: claude_loc,
            detail: cl_detail,
        },
        IpCareAiRiskItem {
            key: "gemini".into(),
            name: "Gemini".into(),
            status: gm_status.into(),
            http_code: gemini_code,
            region: None,
            detail: gm_detail,
        },
    ]
}

pub fn evaluate_google_radar(radar: &mut IpCareGoogleRadar, expected_country: Option<&str>) {
    let present: Vec<&str> = [
        radar.google_jump_gl.as_deref(),
        radar.youtube_premium_gl.as_deref(),
        radar.youtube_music_gl.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect();
    if present.is_empty() {
        radar.status = "unavailable".into();
        if radar.summary.is_empty() {
            radar.summary = "未获取到 Google / YouTube 区域归属信号".into();
        }
        return;
    }
    if present.iter().any(|c| c.eq_ignore_ascii_case("CN")) {
        radar.status = "cn_locked".into();
        radar.summary = format!("检测到 Google 送中信号（{}）", present.join(" / "));
        return;
    }
    if let Some(exp) = expected_country {
        if present.iter().any(|c| !c.eq_ignore_ascii_case(exp)) {
            radar.status = "drifted".into();
            radar.summary = format!("归属漂移：期望 {exp}，实测 {}", present.join(" / "));
            return;
        }
    }
    radar.status = "ok".into();
    radar.summary = format!("三核区域一致（{}）", present.join(" / "));
}

fn push_finding(
    findings: &mut Vec<IpCareFinding>,
    severity: &str,
    code: &str,
    title: &str,
    evidence: String,
    action: &str,
) {
    findings.push(IpCareFinding {
        severity: severity.into(),
        code: code.into(),
        title: title.into(),
        evidence,
        action: action.into(),
    });
}

pub fn compute_score_and_findings(report: &IpCareReport) -> (u32, String, Vec<IpCareFinding>) {
    let mut score: i32 = 100;
    let mut f = Vec::new();

    match report.google_radar.status.as_str() {
        "cn_locked" => {
            score -= 45;
            push_finding(&mut f, "P0", "google_cn_locked", "Google 归属已送中 (CN)", report.google_radar.summary.clone(), "立刻停用该 IP 上所有开启定位的移动设备，避免登录国内 Google 账号并等待冷却或换 IP");
        }
        "drifted" => {
            score -= 15;
            push_finding(&mut f, "P1", "google_drifted", "Google / YouTube 区域漂移", report.google_radar.summary.clone(), "核查代理分流规则，避免定位/广告流量误走本节点并持续观察");
        }
        _ => {}
    }

    if report.dnsbl_listed > 0 {
        score -= (report.dnsbl_listed as i32) * 25;
        let zones: Vec<&str> = report.dnsbl_items.iter().filter(|d| d.listed).map(|d| d.label.as_str()).collect();
        push_finding(&mut f, "P0", "dnsbl_listed", "命中 DNSBL 反垃圾黑名单", format!("命中 {} 项：{}", report.dnsbl_listed, zones.join("、")), "确认 VPS 封堵 25 端口且无异常发信进程，必要时申诉除名或更换 IP");
    }

    if report.is_tor == Some(true) {
        score -= 30;
        push_finding(&mut f, "P0", "tor_exit", "被标记为 Tor 出口节点", "is_tor=true".into(), "建议尽快更换原生 ISP 节点");
    }
    if report.is_abuser == Some(true) {
        score -= 20;
        push_finding(&mut f, "P0", "abuser_flag", "存在历史滥用记录 (Abuser)", "is_abuser=true".into(), "排查开放代理或 BT 流量并持续关注风控");
    }
    if report.is_proxy == Some(true) || report.is_vpn == Some(true) {
        score -= 15;
        push_finding(&mut f, "P1", "proxy_vpn_flag", "被情报库识别为 Proxy / VPN", format!("is_proxy={:?}, is_vpn={:?}", report.is_proxy, report.is_vpn), "保持严格个人独享与零 BT/爬虫习惯，降低二次降权风险");
    }
    if report.is_datacenter == Some(true) {
        score -= 12;
        push_finding(
            &mut f, "P1", "datacenter_ip", "机房数据中心属性 (非双 ISP)",
            format!("asn_type={}, company_type={}", report.asn_type.as_deref().unwrap_or("-"), report.company_type.as_deref().unwrap_or("-")),
            "机房段在 AI 平台容忍度较低，高敏场景优先双 ISP 原生段",
        );
    } else if report.is_dual_isp == Some(false) {
        push_finding(
            &mut f, "P2", "non_dual_isp", "单边非 ISP 属性",
            format!("asn_type={}, company_type={}", report.asn_type.as_deref().unwrap_or("-"), report.company_type.as_deref().unwrap_or("-")),
            "可正常使用，关注 AI 平台是否出现 Cloudflare 盾质询",
        );
    }

    if let Some(s) = report.abuseipdb_score {
        if s >= 50 {
            score -= 25;
            push_finding(&mut f, "P0", "abuseipdb_high", "AbuseIPDB 滥用置信度高危", format!("滥用分 {s}/100（举报 {} 次）", report.abuseipdb_reports.unwrap_or(0)), "建议更换 IP 或严格隔离高价值账号");
        } else if s >= 15 {
            score -= 10;
            push_finding(&mut f, "P1", "abuseipdb_watch", "AbuseIPDB 存在轻度举报", format!("滥用分 {s}/100（举报 {} 次）", report.abuseipdb_reports.unwrap_or(0)), "开启 Fail2ban 与 Xray BT 阻断，观察 90 天衰减趋势");
        }
    }
    if let Some(s) = report.ipqs_score {
        if s >= 75 {
            score -= 25;
            push_finding(&mut f, "P0", "ipqs_high", "IPQS 欺诈分高危", format!("Fraud Score {s}/100"), "高欺诈分易触发风控，建议更换纯净原生段");
        } else if s >= 40 {
            score -= 10;
            push_finding(&mut f, "P1", "ipqs_watch", "IPQS 欺诈分偏高", format!("Fraud Score {s}/100"), "避免频繁切换地区，保持固定客户端与分流");
        }
    }
    if let Some(s) = report.ipapi_abuser_score {
        if s >= 0.50 {
            score -= 20;
            push_finding(&mut f, "P0", "ipapi_abuser_score", "IP 综合风险分高危", format!("risk_score={:.0}%", s * 100.0), "当前 IP 风险库分值偏高，建议排查滥用并评估更换纯净原生段");
        } else if s >= 0.25 {
            score -= 10;
            push_finding(&mut f, "P1", "ipapi_abuser_score", "IP 综合风险分偏高", format!("risk_score={:.0}%", s * 100.0), "同段存在轻度风控信号，保持独享低噪使用并持续观察");
        }
    }

    let ai_blocked: Vec<&str> = report.ai_risks.iter().filter(|r| r.status == "blocked").map(|r| r.name.as_str()).collect();
    if !ai_blocked.is_empty() {
        score -= 20;
        push_finding(&mut f, "P0", "ai_blocked", "主流 AI 平台拒绝或封锁此出口", format!("受阻：{}", ai_blocked.join("、")), "勿在此节点强行重试登录，核查归属或更换纯净出口");
    }
    let ai_challenged: Vec<&str> = report.ai_risks.iter().filter(|r| r.status == "challenge").map(|r| r.name.as_str()).collect();
    if !ai_challenged.is_empty() {
        score -= 12;
        push_finding(&mut f, "P1", "ai_challenge", "AI 平台触发人机盾质询", format!("质询：{}", ai_challenged.join("、")), "降低自动化并发并确保关闭 IPv6/WebRTC 泄露");
    }
    if report.port25_outbound == "open" {
        push_finding(
            &mut f,
            "P2",
            "port25_open",
            "邮件发信端口 (25) 未关闭",
            "VPS 可直连外部邮件发信端口 (SMTP 25)，不影响当前纯净分".into(),
            "独享可观察，或防火墙封堵 25 出站防垃圾邮件牵连 IP（不影响代理）",
        );
    }
    if f.is_empty() {
        push_finding(&mut f, "OK", "ip_clean", "IP 纯净度与风控状态良好", format!("双 ISP={:?} · DNSBL 零命中 · Google={}", report.is_dual_isp, report.google_radar.status), "继续保持独享、关闭定位与防 BT 规则的日常养护习惯");
    }

    let final_score = score.clamp(0, 100) as u32;
    let has_p0 = f.iter().any(|item| item.severity == "P0");
    let risk_level = if final_score >= 80 && !has_p0 {
        "clean"
    } else if final_score >= 55 && !has_p0 {
        "watch"
    } else {
        "high"
    };
    (final_score, risk_level.to_string(), f)
}

pub fn detect_drift(prev: Option<&IpCareHistoryPoint>, curr: &IpCareReport) -> Vec<String> {
    let Some(p) = prev else {
        return Vec::new();
    };
    let mut alerts = Vec::new();
    if curr.google_radar.status == "cn_locked" && p.google_status != "cn_locked" {
        alerts.push("新发现 Google 归属送中 (CN)，请立刻停止定位设备使用".into());
    }
    if p.score.saturating_sub(curr.score) >= 15 {
        alerts.push(format!("纯净度评分骤降：{} → {}", p.score, curr.score));
    }
    if curr.dnsbl_listed > p.dnsbl_listed {
        alerts.push(format!("新增 DNSBL 黑名单命中：{} → {} 项", p.dnsbl_listed, curr.dnsbl_listed));
    }
    let curr_clean = curr.ai_risks.iter().filter(|r| r.status == "clean").count() as u32;
    let curr_total = curr.ai_risks.iter().filter(|r| r.status != "unavailable").count() as u32;
    if p.ai_total_count > 0 && curr_total > 0 && curr_clean < p.ai_clean_count {
        alerts.push(format!("AI 平台洁净通过数下降：{}/{} → {}/{}", p.ai_clean_count, p.ai_total_count, curr_clean, curr_total));
    }
    alerts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_google_jump_and_youtube_gl() {
        assert_eq!(parse_google_jump_gl("https://elsewhere.test/?next=google.cn"), None);
        assert_eq!(parse_google_jump_gl("https://google.com.example/gl=us"), None);
        assert_eq!(parse_google_jump_gl("https://www.google.com/?gl=USA"), None);
        assert_eq!(parse_google_jump_gl("https://www.google.com/"), None);
        assert_eq!(extract_youtube_gl(r#"{"countryCode":"中"}"#), None);
        assert_eq!(extract_youtube_gl(r#"{"countryCode":"USA"}"#), None);
        assert_eq!(parse_google_jump_gl("http://www.google.cn/").as_deref(), Some("CN"));
        assert_eq!(parse_google_jump_gl("https://www.google.co.jp/?gws_rd=ssl").as_deref(), Some("JP"));
        assert_eq!(parse_google_jump_gl("https://www.google.com/?gl=US").as_deref(), Some("US"));
        assert_eq!(extract_youtube_gl(r#"{"INNERTUBE_CONTEXT_GL":"US","foo":1}"#).as_deref(), Some("US"));
        assert_eq!(extract_youtube_gl(r#"<a href="https://www.google.cn/sorry">"#), None);
        assert_eq!(extract_youtube_gl("ytcfg.set({\"GL\" :\n \"jp\"})").as_deref(), Some("JP"));
        assert_eq!(flag_to_country_code("🇺🇸"), Some("US"));
        assert_eq!(flag_to_country_code("🇯🇵"), Some("JP"));
        assert_eq!(flag_to_country_code("🌐"), None);
    }

    #[test]
    fn malformed_status_and_trace_do_not_become_clean_or_echo_remote_text() {
        let risks = build_ai_risk_items(Some(0), None, None, "", None, None, Some(503), "", Some(429), "");
        assert!(risks.iter().all(|r| r.status == "unavailable"));
        let risks = build_ai_risk_items(
            Some(200), None, Some("private-value".into()), "",
            Some("US".into()), Some("off".into()), Some(404), "",
            Some(200), "",
        );
        assert!(!risks[0].detail.contains("private-value"));
        assert_eq!(risks[1].status, "clean");
        assert_eq!(risks[1].region.as_deref(), Some("US"));
        assert_eq!(risks[1].http_code, Some(404));

        let cn = build_ai_risk_items(
            Some(200), Some("HK".into()), Some("off".into()), "",
            Some("CN".into()), Some("off".into()), Some(404), "",
            Some(200), "",
        );
        assert_eq!(cn[0].status, "blocked");
        assert_eq!(cn[1].status, "blocked");

        let api_cf = build_ai_risk_items(
            None, None, None, "",
            Some("US".into()), Some("off".into()), Some(403), "challenge",
            None, "",
        );
        assert_eq!(api_cf[1].status, "challenge");
    }

    #[test]
    fn parses_ipquery_datacenter_and_residential_isp() {
        let dc = parse_ipquery_json(&serde_json::json!({
            "isp": { "asn": "AS15169", "org": "Google LLC", "isp": "Google LLC" },
            "location": { "country_code": "US", "city": "Mountain View" },
            "risk": { "is_vpn": false, "is_tor": false, "is_proxy": false, "is_datacenter": true, "risk_score": 0 }
        }));
        assert_eq!(dc.asn.as_deref(), Some("AS15169"));
        assert_eq!(dc.is_datacenter, Some(true));
        assert_eq!(dc.is_proxy, Some(false));
        assert_eq!(dc.asn_type, None);
        assert_eq!(dc.abuser_score, Some(0.0));

        let res = parse_ipquery_json(&serde_json::json!({
            "isp": { "asn": "AS7922", "org": "Comcast", "isp": "Comcast" },
            "location": { "country_code": "US", "city": "San Jose" },
            "risk": { "is_vpn": false, "is_tor": false, "is_proxy": false, "is_datacenter": false, "risk_score": 25 }
        }));
        assert_eq!(res.is_datacenter, Some(false));
        assert_eq!(res.asn_type.as_deref(), Some("isp"));
        assert_eq!(res.abuser_score, Some(0.25));
    }

    #[test]
    fn spamhaus_policy_code_is_never_false_positive() {
        let policy = classify_dnsbl_answer("zen.spamhaus.org", "Spamhaus ZEN", &["127.255.255.254".into()]);
        assert!(!policy.listed);
        assert_eq!(policy.return_code.as_deref(), Some("resolver-policy"));
        assert!(policy.error.is_some());

        let listed = classify_dnsbl_answer("zen.spamhaus.org", "Spamhaus ZEN", &["127.0.0.2".into()]);
        assert!(listed.listed);
        assert_eq!(listed.return_code.as_deref(), Some("127.0.0.2"));

        let loopback = classify_dnsbl_answer("bl.spamcop.net", "SpamCop", &["127.0.0.1".into()]);
        assert!(!loopback.listed);
    }

    #[test]
    fn parses_ipapi_dual_isp_and_abuser_score() {
        let sample: Value = serde_json::from_str(
            r#"{
              "is_datacenter": false, "is_proxy": false, "is_vpn": false, "is_tor": false, "is_abuser": false,
              "asn": { "asn": 174, "org": "Cogent ISP", "type": "isp", "abuser_score": "0.0021 (Low)" },
              "company": { "name": "Home Fiber", "type": "isp", "abuser_score": "0.0001 (Very Low)" },
              "location": { "country_code": "US", "city": "Los Angeles" }
            }"#,
        )
        .unwrap();
        let parsed = parse_ipapi_json(&sample);
        assert_eq!(parsed.asn.as_deref(), Some("AS174"));
        assert_eq!(parsed.is_dual_isp, Some(true));
        assert_eq!(parsed.country_code.as_deref(), Some("US"));
        assert!((parsed.abuser_score.unwrap() - 0.0001).abs() < 1e-9);
        let asn_only = serde_json::json!({"asn": {"abuser_score": "0.0374 (High)"}});
        assert_eq!(parse_ipapi_json(&asn_only).abuser_score, Some(0.0374));
        let free = parse_ipapi_json(&serde_json::json!({"asn":"AS13335 Cloudflare, Inc.","company":"APNIC","city":"Brisbane"}));
        assert_eq!(free.asn.as_deref(), Some("AS13335"));
        assert_eq!(free.org.as_deref(), Some("APNIC"));
        assert!(free.abuser_score.is_none());
    }

    #[test]
    fn scoring_and_drift_detect_cn_lock_and_regressions() {
        let mut report = IpCareReport {
            is_dual_isp: Some(true),
            is_datacenter: Some(false),
            expected_country: Some("US".into()),
            google_radar: IpCareGoogleRadar {
                source: "ssh".into(),
                google_jump_gl: Some("US".into()),
                youtube_premium_gl: Some("CN".into()),
                youtube_music_gl: Some("US".into()),
                status: String::new(),
                summary: String::new(),
            },
            dnsbl_listed: 1,
            dnsbl_items: vec![IpCareDnsblItem {
                zone: "zen.spamhaus.org".into(),
                label: "Spamhaus ZEN".into(),
                listed: true,
                return_code: Some("127.0.0.2".into()),
                error: None,
            }],
            ai_risks: vec![IpCareAiRiskItem {
                key: "claude".into(),
                name: "Claude".into(),
                status: "blocked".into(),
                http_code: Some(403),
                region: None,
                detail: "403".into(),
            }],
            ..IpCareReport::default()
        };
        evaluate_google_radar(&mut report.google_radar, Some("US"));
        assert_eq!(report.google_radar.status, "cn_locked");

        let (score, risk, findings) = compute_score_and_findings(&report);
        assert_eq!(score, 10);
        assert_eq!(risk, "high");
        assert!(findings.iter().any(|f| f.code == "google_cn_locked"));

        report.score = score;
        let prev = IpCareHistoryPoint {
            score: 96,
            google_status: "ok".into(),
            dnsbl_listed: 0,
            ai_clean_count: 3,
            ai_total_count: 3,
            ..IpCareHistoryPoint::default()
        };
        let alerts = detect_drift(Some(&prev), &report);
        assert_eq!(alerts.len(), 4, "{alerts:?}");
    }
}
