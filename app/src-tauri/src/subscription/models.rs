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
pub const MAX_CHAINS: usize = 32;
pub const MIN_TUN_MTU: u16 = 1280;
pub const MAX_TUN_MTU: u16 = 9000;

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

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionUserInfo {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    pub expire: Option<i64>,
}

/// Live line state for hostless (subscription-only) use, carried on the telemetry snapshot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionLive {
    pub profile_id: String,
    pub profile_name: String,
    pub node_count: usize,
    pub user_info: Option<SubscriptionUserInfo>,
    pub mihomo_connected: bool,
    /// The selector's direct choice (an auto group or a node) and the node traffic actually uses.
    pub selected: Option<String>,
    pub proxy_name: Option<String>,
    pub proxy_flag: String,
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
    /// 0 = platform default (see `compose::default_mtu`).
    pub tun_mtu: u16,
    pub tun_strict_route: bool,
    pub sniffer_enable: bool,
    pub dns_enable: bool,
    pub dns_enhanced_mode: String,
    pub block_quic: bool,
    pub cn_direct: bool,
    pub direct_dns: Vec<String>,
    pub proxy_dns: Vec<String>,
    pub custom_rules: Vec<String>,
    pub extra_yaml: String,
    pub bypass_lan: bool,
    pub bypass_captive: bool,
    pub bypass: Vec<BypassEntry>,
    pub chains: Vec<ProxyChain>,
    /// Independent OS HTTP/HTTPS/SOCKS system proxy switch (usable with or without TUN).
    pub system_proxy: bool,
    /// `merge` keeps original Clash proxy-groups & rules and overlays Clearpath settings;
    /// `managed` generates Clearpath's streamlined groups & rules.
    pub compose_mode: String,
    /// `strict` enables process attribution in live connections; `off` disables process lookup.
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
                "https://dns.alidns.com/dns-query".to_string(),
                "https://doh.pub/dns-query".to_string(),
            ],
            proxy_dns: vec![
                "https://cloudflare-dns.com/dns-query".to_string(),
                "https://dns.google/dns-query".to_string(),
            ],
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
        if self.direct_dns.is_empty() {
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
pub struct MihomoApplyResult {
    pub ok: bool,
    pub saved_path: String,
    pub reloaded_mihomo: bool,
    pub message: String,
}
