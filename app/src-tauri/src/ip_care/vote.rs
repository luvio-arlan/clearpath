//! 归属地多源投票：单个 IP 库常有陈旧记录，国家取多数，城市与运营商只采信与多数一致的来源。

use super::intel::IpapiData;
use super::merge_ip_intel;
use crate::models::IpCareGeoCrossCheck;

/// 得票最多的国家；平票时取 `checks` 中靠前的来源。
fn vote_country(checks: &[&IpCareGeoCrossCheck]) -> Option<String> {
    let codes: Vec<&str> = checks.iter().filter_map(|c| c.country_code.as_deref()).collect();
    let votes = |cc: &str| codes.iter().filter(|c| **c == cc).count();
    let top = codes.iter().map(|cc| votes(cc)).max()?;
    codes.iter().find(|cc| votes(cc) == top).map(|cc| (*cc).to_string())
}

/// 国家与多数不符的来源整份作废（含机房、代理等信誉标记）；没给出国家的只丢弃城市。
fn align(mut data: IpapiData, country: Option<&str>) -> IpapiData {
    match (data.country_code.as_deref(), country) {
        (Some(own), Some(voted)) if own != voted => IpapiData::default(),
        (None, Some(_)) => {
            data.city = None;
            data
        }
        _ => data,
    }
}

/// 返回投票后的情报，以及各来源的原始结论供交叉核验展示。
pub(super) fn resolve_ip_intel(
    ipquery: IpapiData,
    ipapi: IpapiData,
    ipwho: IpCareGeoCrossCheck,
    ipinfo: IpCareGeoCrossCheck,
) -> (IpapiData, Vec<IpCareGeoCrossCheck>) {
    let country = vote_country(&[&ipinfo, &ipwho, &ipapi.geo, &ipquery.geo]);
    let checks = vec![ipquery.geo.clone(), ipapi.geo.clone(), ipwho, ipinfo];
    let mut intel = merge_ip_intel(align(ipquery, country.as_deref()), align(ipapi, country.as_deref()));
    for geo in checks.iter().filter(|g| g.country_code.is_some() && g.country_code == country) {
        intel.city = intel.city.or_else(|| geo.city.clone());
        intel.asn = intel.asn.or_else(|| geo.asn.clone());
        intel.org = intel.org.or_else(|| geo.org.clone());
    }
    intel.country_code = country;
    (intel, checks)
}

#[cfg(test)]
mod tests {
    use super::super::intel::{parse_ipapi_json, parse_ipquery_json};
    use super::*;
    use serde_json::json;

    fn geo(provider: &str, cc: Option<&str>, city: &str, asn: &str) -> IpCareGeoCrossCheck {
        IpCareGeoCrossCheck {
            provider: provider.into(),
            country_code: cc.map(Into::into),
            city: Some(city.into()),
            asn: Some(asn.into()),
            org: Some(format!("{provider} org")),
            ok: cc.is_some(),
        }
    }

    fn stale_ipquery() -> IpapiData {
        parse_ipquery_json(&json!({
            "isp": { "asn": "AS64500", "org": "Stale Owner" },
            "location": { "country_code": "HK", "city": "Hong Kong" },
            "risk": { "is_vpn": false, "is_tor": false, "is_proxy": false, "is_datacenter": false, "risk_score": 0 }
        }))
    }

    #[test]
    fn outvoted_source_loses_country_carrier_and_reputation() {
        let ipapi = parse_ipapi_json(&json!({
            "asn": "AS64501 Current Owner", "company": "Private Customer", "city": "Los Angeles", "country": "United States"
        }));
        let (intel, checks) = resolve_ip_intel(
            stale_ipquery(),
            ipapi,
            geo("ipwho.is", Some("US"), "Los Angeles", "AS64501"),
            geo("ipinfo.io", Some("US"), "Los Angeles", "AS64501"),
        );
        assert_eq!(intel.country_code.as_deref(), Some("US"));
        assert_eq!(intel.city.as_deref(), Some("Los Angeles"));
        assert_eq!(intel.asn.as_deref(), Some("AS64501"));
        assert_eq!((intel.is_datacenter, intel.asn_type, intel.abuser_score), (None, None, None));
        let codes: Vec<_> = checks.iter().map(|c| c.country_code.as_deref()).collect();
        assert_eq!(codes, [Some("HK"), Some("US"), Some("US"), Some("US")]);
    }

    #[test]
    fn tie_prefers_ipinfo_and_lone_source_still_counts() {
        let down = IpCareGeoCrossCheck::default;
        let (tie, _) = resolve_ip_intel(stale_ipquery(), IpapiData::default(), down(), geo("ipinfo.io", Some("US"), "Dallas", "AS1"));
        assert_eq!((tie.country_code.as_deref(), tie.city.as_deref()), (Some("US"), Some("Dallas")));

        let (lone, _) = resolve_ip_intel(stale_ipquery(), IpapiData::default(), down(), down());
        assert_eq!(lone.country_code.as_deref(), Some("HK"));
        assert_eq!(lone.is_datacenter, Some(false));

        let (none, _) = resolve_ip_intel(IpapiData::default(), IpapiData::default(), down(), down());
        assert_eq!(none.country_code, None);
    }

    #[test]
    fn source_without_country_keeps_reputation_but_not_city() {
        let ipapi = parse_ipapi_json(&json!({ "city": "Nowhere", "country": "Atlantis", "is_abuser": true }));
        let (intel, _) = resolve_ip_intel(IpapiData::default(), ipapi, geo("ipwho.is", Some("US"), "Dallas", "AS1"), Default::default());
        assert_eq!(intel.city.as_deref(), Some("Dallas"));
        assert_eq!(intel.is_abuser, Some(true));
    }
}
