use serde::{Deserialize, Serialize};

pub const ALLOWED_MODES: [&str; 3] = ["rule", "global", "direct"];
pub const ALLOWED_COMPOSE_MODES: [&str; 2] = ["merge", "managed"];
pub const ALLOWED_PROCESS_MODES: [&str; 2] = ["strict", "off"];
pub const ALLOWED_TUN_STACKS: [&str; 3] = ["mixed", "system", "gvisor"];
pub const ALLOWED_DNS_MODES: [&str; 2] = ["fake-ip", "redir-host"];
pub const ALLOWED_FINGERPRINTS: [&str; 5] = ["chrome", "firefox", "safari", "ios", "random"];
pub const MAX_CUSTOM_RULES: usize = 200;
pub const MAX_DNS_SERVERS: usize = 12;
pub const MAX_EXTRA_YAML_BYTES: usize = 32 * 1024;
pub const MAX_BYPASS_ENTRIES: usize = 500;
pub const MAX_FAKE_IP_FILTERS: usize = 300;
pub const MAX_CHAINS: usize = 32;
pub const MAX_ENTRY_DNS: usize = 4;
pub const MIN_TUN_MTU: u16 = 1280;
pub const MAX_TUN_MTU: u16 = 9000;
pub const MAX_QUOTA_BYTES: u64 = 1024 * 1024 * 1024 * 1024 * 1024;
/// 自动折算系数以千分比存储，0.5× ~ 4× 之外视为校准输入错误。
pub const MIN_RATIO_MILLI: u32 = 500;
pub const MAX_RATIO_MILLI: u32 = 4000;
/// 两次校准之间原始计数至少增长 1 GB（十进制）才学习系数，避免小样本放大误差。
pub const MIN_LEARN_RAW_DELTA: u64 = 1_000_000_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BypassEntry {
    pub kind: String,
    pub value: String,
    #[serde(default)]
    pub dns: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyChain {
    pub relay: String,
    pub landing: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

fn default_multiplier() -> u8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionUserInfo {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    pub expire: Option<i64>,
}

impl SubscriptionUserInfo {
    pub fn used_bytes(&self) -> u64 {
        self.upload.saturating_add(self.download)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionQuotaOverride {
    #[serde(default = "default_multiplier")]
    pub multiplier: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expire: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibrated_used_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calibrated_raw_baseline: Option<u64>,
    /// 自动模式：用相邻两次校准的「面板增量 ÷ 原始增量」折算新增流量。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_ratio: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learned_ratio_milli: Option<u32>,
}

impl Default for SubscriptionQuotaOverride {
    fn default() -> Self {
        Self {
            multiplier: 1,
            total_bytes: None,
            expire: None,
            calibrated_used_bytes: None,
            calibrated_raw_baseline: None,
            auto_ratio: false,
            learned_ratio_milli: None,
        }
    }
}

impl SubscriptionQuotaOverride {
    pub fn normalize(&mut self) {
        self.multiplier = if self.multiplier >= 2 { 2 } else { 1 };
        self.total_bytes = self.total_bytes.filter(|&v| v > 0).map(|v| v.min(MAX_QUOTA_BYTES));
        self.expire = self.expire.filter(|&v| v > 0);
        self.calibrated_used_bytes = self.calibrated_used_bytes.map(|v| v.min(MAX_QUOTA_BYTES));
        if self.calibrated_used_bytes.is_none() {
            self.calibrated_raw_baseline = None;
        } else {
            self.calibrated_raw_baseline = Some(self.calibrated_raw_baseline.unwrap_or(0));
        }
        if self.auto_ratio {
            self.multiplier = 2;
            self.learned_ratio_milli = self
                .learned_ratio_milli
                .filter(|r| (MIN_RATIO_MILLI..=MAX_RATIO_MILLI).contains(r));
        } else {
            self.learned_ratio_milli = None;
        }
    }

    /// 新增原始流量折算为计费流量：已学到系数优先，否则按 1× / 2×。
    pub fn scale(&self, raw: u64) -> u64 {
        match self.learned_ratio_milli.filter(|_| self.auto_ratio) {
            Some(milli) => u64::try_from(u128::from(raw) * u128::from(milli) / 1000).unwrap_or(u64::MAX),
            None => raw.saturating_mul(if self.multiplier >= 2 { 2 } else { 1 }),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.multiplier <= 1
            && self.total_bytes.is_none()
            && self.expire.is_none()
            && self.calibrated_used_bytes.is_none()
            && !self.auto_ratio
    }

    pub fn clear_stale_calibration(&mut self, raw_used: u64) {
        if let Some(baseline) = self.calibrated_raw_baseline {
            if raw_used < baseline {
                self.calibrated_used_bytes = None;
                self.calibrated_raw_baseline = None;
            }
        }
    }
}

/// 用上一次校准锚点与本次校准值学习折算系数；样本不足或结果离谱时返回 None。
pub fn learn_ratio_milli(prev: &SubscriptionQuotaOverride, raw_used_now: u64, calibrated_now: u64) -> Option<u32> {
    let prev_used = prev.calibrated_used_bytes?;
    let prev_raw = prev.calibrated_raw_baseline?;
    let raw_delta = raw_used_now.checked_sub(prev_raw).filter(|&d| d >= MIN_LEARN_RAW_DELTA)?;
    let billed_delta = calibrated_now.checked_sub(prev_used)?;
    let milli = u128::from(billed_delta) * 1000 / u128::from(raw_delta);
    u32::try_from(milli)
        .ok()
        .filter(|r| (MIN_RATIO_MILLI..=MAX_RATIO_MILLI).contains(r))
}

pub fn effective_user_info(
    raw: Option<&SubscriptionUserInfo>,
    override_cfg: Option<&SubscriptionQuotaOverride>,
) -> Option<SubscriptionUserInfo> {
    let Some(ov) = override_cfg.filter(|o| !o.is_empty()) else {
        return raw.cloned();
    };
    let raw_up = raw.map_or(0, |r| r.upload);
    let raw_down = raw.map_or(0, |r| r.download);
    let raw_used = raw_up.saturating_add(raw_down);

    let (upload, download) = match ov.calibrated_used_bytes {
        Some(calibrated) => {
            let baseline = ov.calibrated_raw_baseline.unwrap_or(0);
            if raw.is_some() && raw_used < baseline {
                (ov.scale(raw_up), ov.scale(raw_down))
            } else {
                let delta = ov.scale(raw_used.saturating_sub(baseline));
                (0, calibrated.saturating_add(delta))
            }
        }
        None => (ov.scale(raw_up), ov.scale(raw_down)),
    };

    let total = ov
        .total_bytes
        .filter(|&v| v > 0)
        .or_else(|| raw.map(|r| r.total))
        .unwrap_or(0);
    let expire = ov
        .expire
        .filter(|&v| v > 0)
        .or_else(|| raw.and_then(|r| r.expire));

    if raw.is_none() && total == 0 && expire.is_none() && ov.calibrated_used_bytes.is_none() {
        return None;
    }

    Some(SubscriptionUserInfo {
        upload,
        download,
        total,
        expire,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionLive {
    pub profile_id: String,
    pub profile_name: String,
    pub node_count: usize,
    pub user_info: Option<SubscriptionUserInfo>,
    pub mihomo_connected: bool,
    pub selected: Option<String>,
    pub proxy_name: Option<String>,
    pub proxy_flag: String,
    #[serde(default)]
    pub delay_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedProxyPreview {
    pub index: usize,
    pub name: String,
    pub protocol: String,
    pub server: String,
    pub port: u16,
    pub flag: String,
    pub city: String,
    pub isp_tag: String,
    pub already_in_fleet: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSubscriptionMeta {
    pub id: String,
    pub name: String,
    pub source_type: String,
    #[serde(default)]
    pub url: Option<String>,
    pub format: String,
    pub node_count: usize,
    #[serde(default)]
    pub rule_count: usize,
    #[serde(default)]
    pub group_count: usize,
    #[serde(default)]
    pub user_info: Option<SubscriptionUserInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota_override: Option<SubscriptionQuotaOverride>,
    pub updated_at: String,
    #[serde(default)]
    pub update_interval_hours: Option<u32>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionProfile {
    pub id: String,
    pub name: String,
    pub source_type: String,
    pub has_url: bool,
    pub url_preview: Option<String>,
    pub format: String,
    pub node_count: usize,
    pub rule_count: usize,
    pub group_count: usize,
    pub user_info: Option<SubscriptionUserInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_user_info: Option<SubscriptionUserInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota_override: Option<SubscriptionQuotaOverride>,
    pub updated_at: String,
    pub update_interval_hours: Option<u32>,
    pub last_error: Option<String>,
    pub nodes: Vec<ParsedProxyPreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomConfig {
    pub mode: String,
    pub mixed_port: u16,
    pub allow_lan: bool,
    pub ipv6: bool,
    pub tcp_concurrent: bool,
    pub keep_alive_idle: u16,
    pub keep_alive_interval: u16,
    pub client_fingerprint: String,
    pub tun_enable: bool,
    pub tun_stack: String,
    pub tun_mtu: u16,
    pub tun_strict_route: bool,
    pub sniffer_enable: bool,
    pub dns_enable: bool,
    pub dns_enhanced_mode: String,
    pub block_quic: bool,
    pub cn_direct: bool,
    pub direct_dns: Vec<String>,
    pub proxy_dns: Vec<String>,
    pub fake_ip_filter: Vec<String>,
    pub custom_rules: Vec<String>,
    pub extra_yaml: String,
    pub bypass_lan: bool,
    pub bypass_captive: bool,
    pub bypass: Vec<BypassEntry>,
    pub chains: Vec<ProxyChain>,
    pub system_proxy: bool,
    pub compose_mode: String,
    pub find_process_mode: String,
}

impl Default for CustomConfig {
    fn default() -> Self {
        Self {
            mode: "rule".to_string(),
            mixed_port: 7897,
            allow_lan: false,
            ipv6: false,
            tcp_concurrent: true,
            keep_alive_idle: 15,
            keep_alive_interval: 15,
            client_fingerprint: "chrome".to_string(),
            tun_enable: true,
            tun_stack: "mixed".to_string(),
            tun_mtu: 0,
            tun_strict_route: true,
            sniffer_enable: true,
            dns_enable: true,
            dns_enhanced_mode: "fake-ip".to_string(),
            block_quic: true,
            cn_direct: true,
            direct_dns: vec![
                "https://223.5.5.5/dns-query".to_string(),
                "https://1.12.12.12/dns-query".to_string(),
            ],
            proxy_dns: vec![
                "https://cloudflare-dns.com/dns-query".to_string(),
                "https://dns.google/dns-query".to_string(),
            ],
            fake_ip_filter: Vec::new(),
            custom_rules: Vec::new(),
            extra_yaml: String::new(),
            bypass_lan: true,
            bypass_captive: true,
            bypass: Vec::new(),
            chains: Vec::new(),
            system_proxy: false,
            compose_mode: "merge".to_string(),
            find_process_mode: "strict".to_string(),
        }
    }
}

const LEGACY_DIRECT_DNS: [&str; 2] = ["https://dns.alidns.com/dns-query", "https://doh.pub/dns-query"];

impl CustomConfig {
    pub fn normalize(&mut self) {
        if !ALLOWED_MODES.contains(&self.mode.as_str()) {
            self.mode = "rule".to_string();
        }
        if !ALLOWED_COMPOSE_MODES.contains(&self.compose_mode.as_str()) {
            self.compose_mode = "merge".to_string();
        }
        if !ALLOWED_PROCESS_MODES.contains(&self.find_process_mode.as_str()) {
            self.find_process_mode = "strict".to_string();
        }
        if self.mixed_port == 0 {
            self.mixed_port = 7897;
        }
        self.keep_alive_idle = self.keep_alive_idle.clamp(5, 300);
        self.keep_alive_interval = self.keep_alive_interval.clamp(5, 300);
        if !ALLOWED_FINGERPRINTS.contains(&self.client_fingerprint.as_str()) {
            self.client_fingerprint = "chrome".to_string();
        }
        if !ALLOWED_TUN_STACKS.contains(&self.tun_stack.as_str()) {
            self.tun_stack = "mixed".to_string();
        }
        if self.tun_mtu != 0 {
            self.tun_mtu = self.tun_mtu.clamp(MIN_TUN_MTU, MAX_TUN_MTU);
        }
        if !ALLOWED_DNS_MODES.contains(&self.dns_enhanced_mode.as_str()) {
            self.dns_enhanced_mode = "fake-ip".to_string();
        }
        self.direct_dns = sanitize_lines(&self.direct_dns, MAX_DNS_SERVERS);
        self.proxy_dns = sanitize_lines(&self.proxy_dns, MAX_DNS_SERVERS);
        // 旧默认值需先经 53 端口解析 DoH 域名，企业 / 校园网封锁公共 DNS 时国内域名全部 SERVFAIL。
        if self.direct_dns.is_empty() || self.direct_dns == LEGACY_DIRECT_DNS {
            self.direct_dns = Self::default().direct_dns;
        }
        if self.proxy_dns.is_empty() {
            self.proxy_dns = Self::default().proxy_dns;
        }
        self.custom_rules = sanitize_lines(&self.custom_rules, MAX_CUSTOM_RULES);
        if self.extra_yaml.len() > MAX_EXTRA_YAML_BYTES {
            let mut end = MAX_EXTRA_YAML_BYTES;
            while end > 0 && !self.extra_yaml.is_char_boundary(end) {
                end -= 1;
            }
            self.extra_yaml.truncate(end);
        }
        self.extra_yaml = self.extra_yaml.replace("\r\n", "\n");
        self.fake_ip_filter = super::bypass::normalize_fake_ip_filters(&self.fake_ip_filter);
        self.bypass = super::bypass::normalize_entries(&self.bypass);
        let mut seen = std::collections::HashSet::new();
        self.chains = self
            .chains
            .iter()
            .map(|c| ProxyChain {
                relay: crate::validate::label(&c.relay),
                landing: crate::validate::label(&c.landing),
                enabled: c.enabled,
            })
            .filter(|c| !c.relay.is_empty() && !c.landing.is_empty() && c.relay != c.landing)
            .filter(|c| seen.insert(c.landing.clone()))
            .take(MAX_CHAINS)
            .collect();
    }
}

fn sanitize_lines(items: &[String], max: usize) -> Vec<String> {
    items
        .iter()
        .map(|s| {
            s.chars()
                .filter(|c| !c.is_control())
                .collect::<String>()
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .take(max)
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigValidationIssue {
    pub severity: String,
    pub code: String,
    pub line: Option<usize>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposedConfigResult {
    pub yaml: String,
    pub proxy_count: usize,
    pub rule_count: usize,
    pub issues: Vec<ConfigValidationIssue>,
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSubscriptionRequest {
    pub name: Option<String>,
    pub url: Option<String>,
    pub raw_content: Option<String>,
    pub profile_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportNodesRequest {
    pub profile_id: String,
    pub updated_at: String,
    pub node_indices: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportNodesResult {
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub nodes: Vec<crate::models::NodeConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClashConfigRequest {
    pub profile_id: Option<String>,
    pub config: Option<CustomConfig>,
    #[serde(default)]
    pub apply_to_mihomo: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSubscriptionQuotaRequest {
    pub profile_id: String,
    #[serde(default = "default_multiplier")]
    pub multiplier: u8,
    #[serde(default)]
    pub total_bytes: Option<u64>,
    #[serde(default)]
    pub expire: Option<i64>,
    #[serde(default)]
    pub calibrated_used_bytes: Option<u64>,
    #[serde(default)]
    pub recalibrate: bool,
    #[serde(default)]
    pub auto_ratio: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MihomoApplyResult {
    pub ok: bool,
    pub saved_path: String,
    pub reloaded_mihomo: bool,
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1024 * 1024 * 1024;

    #[test]
    fn effective_user_info_applies_bidirectional_multiplier_without_calibration() {
        let raw = SubscriptionUserInfo {
            upload: GIB,
            download: 3 * GIB,
            total: 500 * GIB,
            expire: None,
        };
        let ov = SubscriptionQuotaOverride {
            multiplier: 2,
            ..Default::default()
        };
        let eff = effective_user_info(Some(&raw), Some(&ov)).unwrap();
        assert_eq!(eff.upload, 2 * GIB);
        assert_eq!(eff.download, 6 * GIB);
        assert_eq!(eff.used_bytes(), 8 * GIB);
        assert_eq!(eff.total, 500 * GIB);
    }

    #[test]
    fn effective_user_info_tracks_anchor_delta_and_handles_cycle_reset() {
        let mut ov = SubscriptionQuotaOverride {
            multiplier: 2,
            total_bytes: None,
            expire: Some(1_799_769_599),
            calibrated_used_bytes: Some(11 * GIB),
            calibrated_raw_baseline: Some(4 * GIB),
            ..Default::default()
        };
        let next = SubscriptionUserInfo {
            upload: GIB / 2,
            download: 5 * GIB,
            total: 500 * GIB,
            expire: None,
        };
        let eff = effective_user_info(Some(&next), Some(&ov)).unwrap();
        assert_eq!(eff.used_bytes(), 14 * GIB);
        assert_eq!(eff.expire, Some(1_799_769_599));

        let reset = SubscriptionUserInfo {
            upload: 0,
            download: GIB,
            total: 500 * GIB,
            expire: None,
        };
        assert_eq!(effective_user_info(Some(&reset), Some(&ov)).unwrap().used_bytes(), 2 * GIB);
        ov.clear_stale_calibration(reset.used_bytes());
        assert_eq!(ov.calibrated_used_bytes, None);
        assert_eq!(ov.calibrated_raw_baseline, None);
        let later = SubscriptionUserInfo {
            upload: 0,
            download: 5 * GIB,
            total: 500 * GIB,
            expire: None,
        };
        assert_eq!(effective_user_info(Some(&later), Some(&ov)).unwrap().used_bytes(), 10 * GIB);
    }

    #[test]
    fn auto_ratio_learns_from_two_calibrations_and_scales_new_traffic() {
        const GB: u64 = 1_000_000_000;
        let first = SubscriptionQuotaOverride {
            multiplier: 2,
            calibrated_used_bytes: Some(20 * GB),
            calibrated_raw_baseline: Some(9 * GB),
            auto_ratio: true,
            ..Default::default()
        };
        // 面板从 20 GB 涨到 47.12 GB，原始计数从 9 GB 涨到 21 GB → 2.26×
        let ratio = learn_ratio_milli(&first, 21 * GB, 47_120_000_000).unwrap();
        assert_eq!(ratio, 2260);
        // 样本太小、面板倒退、系数离谱都拒绝学习
        assert_eq!(learn_ratio_milli(&first, 9 * GB + GB / 2, 22 * GB), None);
        assert_eq!(learn_ratio_milli(&first, 21 * GB, 19 * GB), None);
        assert_eq!(learn_ratio_milli(&first, 21 * GB, 90 * GB), None);

        let mut ov = SubscriptionQuotaOverride {
            calibrated_used_bytes: Some(47_120_000_000),
            calibrated_raw_baseline: Some(21 * GB),
            learned_ratio_milli: Some(ratio),
            ..first.clone()
        };
        ov.normalize();
        let raw = SubscriptionUserInfo {
            upload: GB,
            download: 21 * GB,
            total: 0,
            expire: None,
        };
        assert_eq!(effective_user_info(Some(&raw), Some(&ov)).unwrap().used_bytes(), 47_120_000_000 + 2_260_000_000);

        // 切回固定倍率会丢弃学到的系数
        ov.auto_ratio = false;
        ov.normalize();
        assert_eq!(ov.learned_ratio_milli, None);
        assert_eq!(ov.scale(GB), 2 * GB);
    }

    #[test]
    fn effective_user_info_synthesizes_when_upstream_missing() {
        let ov = SubscriptionQuotaOverride {
            multiplier: 1,
            total_bytes: Some(500 * GIB),
            expire: Some(1_799_769_599),
            calibrated_used_bytes: Some(12 * GIB),
            calibrated_raw_baseline: Some(0),
            ..Default::default()
        };
        let eff = effective_user_info(None, Some(&ov)).unwrap();
        assert_eq!(eff.used_bytes(), 12 * GIB);
        assert_eq!(eff.total, 500 * GIB);
        assert_eq!(eff.expire, Some(1_799_769_599));
    }

    #[test]
    fn override_normalize_clamps_and_detects_empty() {
        let mut ov = SubscriptionQuotaOverride {
            multiplier: 9,
            total_bytes: Some(0),
            expire: Some(-5),
            calibrated_used_bytes: None,
            calibrated_raw_baseline: Some(999),
            ..Default::default()
        };
        ov.normalize();
        assert_eq!(ov.multiplier, 2);
        assert_eq!(ov.total_bytes, None);
        assert_eq!(ov.expire, None);
        assert_eq!(ov.calibrated_raw_baseline, None);
        assert!(!ov.is_empty());

        ov.multiplier = 0;
        ov.normalize();
        assert_eq!(ov.multiplier, 1);
        assert!(ov.is_empty());
    }
}
