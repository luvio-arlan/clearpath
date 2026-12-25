use crate::models::{IpCareDnsblItem, IpCareGeoCrossCheck};
use serde_json::Value;
use std::net::Ipv4Addr;

#[derive(Default, Clone)]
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

/// ipapi.is 免费接口只给英文国家名；表外的国家视为弃权，不参与投票。
const COUNTRY_NAMES: [(&str, &str); 48] = [
    ("Argentina", "AR"), ("Australia", "AU"), ("Austria", "AT"), ("Belgium", "BE"),
    ("Brazil", "BR"), ("Bulgaria", "BG"), ("Canada", "CA"), ("Chile", "CL"),
    ("China", "CN"), ("Czechia", "CZ"), ("Czech Republic", "CZ"), ("Denmark", "DK"),
    ("Finland", "FI"), ("France", "FR"), ("Germany", "DE"), ("Hong Kong", "HK"),
    ("Hungary", "HU"), ("India", "IN"), ("Indonesia", "ID"), ("Ireland", "IE"),
    ("Israel", "IL"), ("Italy", "IT"), ("Japan", "JP"), ("Luxembourg", "LU"),
    ("Macao", "MO"), ("Malaysia", "MY"), ("Mexico", "MX"), ("Netherlands", "NL"),
    ("The Netherlands", "NL"), ("New Zealand", "NZ"), ("Norway", "NO"), ("Philippines", "PH"),
    ("Poland", "PL"), ("Portugal", "PT"), ("Romania", "RO"), ("Russia", "RU"),
    ("Singapore", "SG"), ("South Africa", "ZA"), ("South Korea", "KR"), ("Spain", "ES"),
    ("Sweden", "SE"), ("Switzerland", "CH"), ("Taiwan", "TW"), ("Thailand", "TH"),
    ("United Arab Emirates", "AE"), ("United Kingdom", "GB"), ("United States", "US"), ("Vietnam", "VN"),
];

fn country_name_to_code(name: &str) -> Option<String> {
    COUNTRY_NAMES.iter().find(|(n, _)| n.eq_ignore_ascii_case(name.trim())).map(|(_, cc)| (*cc).to_string())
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

pub fn flag_to_country_code(flag: &str) -> Option<String> {
    let mut chars = flag.trim().chars();
    let (a, b) = (chars.next()?, chars.next()?);
    if chars.next().is_some() {
        return None;
    }
    let to_ascii = |c: char| -> Option<char> {
        let code = u32::from(c);
        (0x1F1E6..=0x1F1FF)
            .contains(&code)
            .then(|| char::from((code - 0x1F1E6) as u8 + b'A'))
    };
    Some(format!("{}{}", to_ascii(a)?, to_ascii(b)?))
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
    let country_code = country_code.or_else(|| country_name_to_code(v.get("country")?.as_str()?));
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

#[cfg(test)]
mod tests {
    use super::*;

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
        let free = parse_ipapi_json(&serde_json::json!({"asn":"AS13335 Cloudflare, Inc.","company":"APNIC","city":"Brisbane","country":"Australia"}));
        assert_eq!(free.asn.as_deref(), Some("AS13335"));
        assert_eq!(free.org.as_deref(), Some("APNIC"));
        assert_eq!(free.country_code.as_deref(), Some("AU"));
        assert!(free.abuser_score.is_none());
    }
}
