pub use crate::ip_care::models::*;
pub use crate::stability::models::*;
pub use crate::subscription::models::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeConfig {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub flag: String,
    #[serde(default)]
    pub city: String,
    #[serde(default)]
    pub isp_tag: String,
    pub host: String,
    #[serde(default = "default_vless_port")]
    pub vless_port: u16,
    #[serde(default)]
    pub panel_url: String,
    #[serde(default)]
    pub panel_username: Option<String>,
    #[serde(default)]
    pub sub_url: Option<String>,
    #[serde(default)]
    pub mihomo_sub_url: Option<String>,
    #[serde(default = "default_ssh_port")]
    pub ssh_port: u16,
    #[serde(default = "default_ssh_user")]
    pub ssh_user: String,
    #[serde(default)]
    pub ssh_key_path: Option<String>,
    #[serde(default)]
    pub reality_target: Option<String>,
    #[serde(default = "default_monthly_gb")]
    pub monthly_total_gb: f64,
    #[serde(default = "default_reset_day")]
    pub reset_day: u32,
    #[serde(default)]
    pub created_at: String,
    #[serde(default = "default_source")]
    pub source: String,
}

fn default_vless_port() -> u16 {
    443
}
fn default_ssh_port() -> u16 {
    22
}
fn default_ssh_user() -> String {
    "root".to_string()
}
fn default_monthly_gb() -> f64 {
    1000.0
}
fn default_reset_day() -> u32 {
    1
}
fn default_source() -> String {
    "manual".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NodeSecrets {
    pub api_token: Option<String>,
    pub panel_password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffPayload {
    pub name: Option<String>,
    pub flag: Option<String>,
    pub city: Option<String>,
    pub isp_tag: Option<String>,
    pub host: String,
    pub vless_port: Option<u16>,
    pub panel_url: String,
    pub panel_username: Option<String>,
    pub panel_password: Option<String>,
    pub api_token: Option<String>,
    pub sub_url: Option<String>,
    pub mihomo_sub_url: Option<String>,
    pub ssh_port: Option<u16>,
    pub ssh_user: Option<String>,
    pub ssh_key_path: Option<String>,
    pub reality_target: Option<String>,
    pub monthly_total_gb: Option<f64>,
    pub reset_day: Option<u32>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedExitNode {
    pub host: String,
    pub vless_port: u16,
    pub flag: String,
    pub city: String,
    pub country_code: Option<String>,
    pub isp_tag: String,
    pub asn: Option<String>,
    pub org: Option<String>,
    pub proxy_name: Option<String>,
    pub mihomo_connected: bool,
    pub mihomo_mode: Option<String>,
    pub already_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XuiStatus {
    pub connected: bool,
    pub error: Option<String>,
    pub cpu_percent: f64,
    pub mem_used: u64,
    pub mem_total: u64,
    pub swap_used: u64,
    pub swap_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
    pub uptime_secs: u64,
    pub loads: [f64; 3],
    pub xray_state: String,
    pub xray_version: String,
    pub net_up_bps: u64,
    pub net_down_bps: u64,
    pub net_sent_total: u64,
    pub net_recv_total: u64,
    pub tcp_count: u64,
    pub udp_count: u64,
    /// How the panel API was reached: `ssh-tunnel` | `tls` | `plaintext` | `paused` (see `panel_tunnel.rs`).
    #[serde(default)]
    pub panel_transport: String,
    /// Optional host-level current-month NIC traffic (`rx + tx` from `vnstat`) for Route B landing nodes
    /// whose proxy traffic bypasses 3x-ui (e.g. `sing-box` Hysteria 2 / SS2022).
    #[serde(default)]
    pub host_monthly_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientQuota {
    pub email: String,
    pub enable: bool,
    pub up_bytes: u64,
    pub down_bytes: u64,
    pub total_bytes: u64,
    pub reset_day: u32,
    pub online: bool,
    pub sub_id: Option<String>,
    pub sub_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryPoint {
    pub ts: i64,
    pub rtt_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_state: Option<NodeState>,
    pub vps_down_bps: u64,
    pub vps_up_bps: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xui_connected: Option<bool>,
    pub local_down_bps: u64,
    pub local_up_bps: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryBucket {
    pub ts: i64,
    pub avg_rtt_ms: Option<f64>,
    pub p95_rtt_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<NodeState>,
    #[serde(default)]
    pub online_samples: u32,
    #[serde(default)]
    pub degraded_samples: u32,
    #[serde(default)]
    pub offline_samples: u32,
    pub loss_pct: f64,
    pub avg_local_down_bps: u64,
    #[serde(default)]
    pub avg_vps_down_bps: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xui_connected: Option<bool>,
    pub samples: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProbeResult {
    pub name: String,
    pub host: String,
    pub ok: bool,
    pub status_code: Option<u16>,
    pub latency_ms: Option<f64>,
    #[serde(default)]
    pub cold_latency_ms: Option<f64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalShieldStatus {
    pub mihomo_connected: bool,
    pub mihomo_source: String,
    pub mode: String,
    pub local_up_bps: u64,
    pub local_down_bps: u64,
    pub local_up_total: u64,
    pub local_down_total: u64,
    pub active_connections: usize,
    pub proxy_connections: usize,
    pub direct_connections: usize,
    pub ipv6_disabled: Option<bool>,
    pub tun_enabled: Option<bool>,
    pub tun_stack: Option<String>,
    pub fake_ip_enabled: Option<bool>,
    pub quic_blocked: Option<bool>,
    pub tcp_concurrent: Option<bool>,
    pub exit_ipv4: Option<String>,
    pub ipv6_leak: Option<bool>,
    pub matches_vps_ip: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditItem {
    pub key: String,
    pub label: String,
    pub passed: Option<bool>,
    pub actual: String,
    pub expected: String,
    pub severity: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditReport {
    pub node_id: String,
    pub checked_at: String,
    pub score: u32,
    pub fail2ban_banned_total: Option<u64>,
    pub fail2ban_banned_current: Option<u64>,
    pub items: Vec<AuditItem>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditStatusEvent {
    pub running: bool,
    pub auto_triggered: bool,
    pub node_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySnapshot {
    pub node_id: String,
    pub timestamp: i64,
    pub health_score: u32,
    pub health_status: String,
    #[serde(default)]
    pub node_state: NodeState,
    pub rtt_ms: Option<f64>,
    /// `uplink-tcp` | `tcp` | `http-head` | `ssh-banner` (see `local_probe::RttMethod`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_method: Option<String>,
    pub jitter_ms: f64,
    pub packet_loss_pct: f64,
    pub xui: XuiStatus,
    pub clients: Vec<ClientQuota>,
    pub local_shield: LocalShieldStatus,
    pub history: Vec<TelemetryPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub frameless_window: bool,
    pub supports_tray_title: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    #[serde(default)]
    pub launch_at_login: bool,
    pub tray_display: String,
    pub poll_active_secs: u64,
    pub poll_idle_secs: u64,
    pub demo_mode: bool,
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub ip_care_daily_check: bool,
    pub inbox_dir: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_glass_transparency")]
    pub glass_transparency: u8,
    /// Last subscription the TUN engine started from; TUN outlives the app unless opted out.
    pub engine_profile_id: Option<String>,
    pub engine_stop_on_quit: bool,
}

fn default_true() -> bool {
    true
}

fn default_theme() -> String {
    "titanium".to_string()
}

pub const DEFAULT_GLASS_TRANSPARENCY: u8 = 52;
pub const MAX_GLASS_TRANSPARENCY: u8 = 85;

fn default_glass_transparency() -> u8 {
    DEFAULT_GLASS_TRANSPARENCY
}

impl Default for AppSettings {
    fn default() -> Self {
        let inbox = crate::storage::inbox_dir().to_string_lossy().to_string();
        Self {
            launch_at_login: false,
            tray_display: "speed-rtt".to_string(),
            poll_active_secs: 2,
            poll_idle_secs: 15,
            demo_mode: false,
            auto_check_updates: true,
            ip_care_daily_check: true,
            inbox_dir: inbox,
            theme: default_theme(),
            glass_transparency: DEFAULT_GLASS_TRANSPARENCY,
            engine_profile_id: None,
            engine_stop_on_quit: false,
        }
    }
}

impl AppSettings {
    pub fn normalize(&mut self) {
        if !TRAY_DISPLAY_MODES.contains(&self.tray_display.as_str()) {
            self.tray_display = "speed-rtt".to_string();
        }
        if !THEMES.contains(&self.theme.as_str()) {
            self.theme = default_theme();
        }
        self.poll_active_secs = self.poll_active_secs.clamp(1, 30);
        self.poll_idle_secs = self.poll_idle_secs.clamp(5, 120);
        self.glass_transparency = self.glass_transparency.min(MAX_GLASS_TRANSPARENCY);
    }
}

/// Allowed `AppSettings.tray_display` values (mirrors `SettingsTab.tsx`).
pub const TRAY_DISPLAY_MODES: [&str; 3] = ["speed-rtt", "rtt-only", "dot-only"];
/// Allowed `AppSettings.theme` values (mirrors `index.css` `[data-theme]` skins).
pub const THEMES: [&str; 2] = ["titanium", "obsidian"];

/// Partial settings update from the WebView: only fields that are `Some` change, so two quick
/// toggles (or a backend-side change in between) can never revert each other.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsPatch {
    pub launch_at_login: Option<bool>,
    pub tray_display: Option<String>,
    pub poll_active_secs: Option<u64>,
    pub poll_idle_secs: Option<u64>,
    pub demo_mode: Option<bool>,
    pub auto_check_updates: Option<bool>,
    pub ip_care_daily_check: Option<bool>,
    pub theme: Option<String>,
    pub glass_transparency: Option<u8>,
    pub engine_stop_on_quit: Option<bool>,
}

impl AppSettingsPatch {
    /// Merges the patch into `settings`, clamping intervals and ignoring unknown enum values.
    pub fn apply_to(&self, settings: &mut AppSettings) {
        if let Some(enabled) = self.launch_at_login {
            settings.launch_at_login = enabled;
        }
        if let Some(mode) = self.tray_display.as_deref() {
            if TRAY_DISPLAY_MODES.contains(&mode) {
                settings.tray_display = mode.to_string();
            }
        }
        if let Some(secs) = self.poll_active_secs {
            settings.poll_active_secs = secs.clamp(1, 30);
        }
        if let Some(secs) = self.poll_idle_secs {
            settings.poll_idle_secs = secs.clamp(5, 120);
        }
        if let Some(demo) = self.demo_mode {
            settings.demo_mode = demo;
        }
        if let Some(auto) = self.auto_check_updates {
            settings.auto_check_updates = auto;
        }
        if let Some(daily) = self.ip_care_daily_check {
            settings.ip_care_daily_check = daily;
        }
        if let Some(theme) = self.theme.as_deref() {
            if THEMES.contains(&theme) {
                settings.theme = theme.to_string();
            }
        }
        if let Some(transparency) = self.glass_transparency {
            settings.glass_transparency = transparency.min(MAX_GLASS_TRANSPARENCY);
        }
        settings.engine_stop_on_quit = self.engine_stop_on_quit.unwrap_or(settings.engine_stop_on_quit);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubReleaseInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_url: String,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub updater_ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeakCheckResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    pub exit_ipv4: Option<String>,
    pub ipv6_leak: Option<bool>,
    pub matches_vps_ip: Option<bool>,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarrierSample {
    pub ts: i64,
    pub rtt_ms: Option<f64>,
    pub loss_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarrierLineMetrics {
    pub key: String,
    pub label: String,
    pub target: String,
    pub latest_rtt_ms: Option<f64>,
    pub loss_pct: f64,
    pub samples: Vec<CarrierSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarrierQualitySnapshot {
    pub node_id: String,
    pub updated_at: i64,
    pub carriers: Vec<CarrierLineMetrics>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WifiRadioInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rx_rate_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signal_quality: Option<u32>,
    pub interface: String,
    pub connected: bool,
    pub phy_mode: Option<String>,
    pub band: String,
    pub channel: Option<u32>,
    pub channel_width_mhz: Option<u32>,
    pub is_dfs: bool,
    pub rssi_dbm: Option<i32>,
    pub noise_dbm: Option<i32>,
    pub snr_db: Option<i32>,
    pub tx_rate_mbps: Option<f64>,
    pub mcs_index: Option<u32>,
    pub security: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelBandCongestion {
    pub band_label: String,
    pub channels: String,
    pub neighbor_count: u32,
    pub co_channel_strong: u32,
    pub is_current: bool,
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingHopStats {
    pub key: String,
    pub label: String,
    pub target: String,
    pub sent: u32,
    pub received: u32,
    pub loss_pct: f64,
    pub min_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub max_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BufferbloatStats {
    pub downlink_mbps: Option<f64>,
    pub uplink_mbps: Option<f64>,
    pub idle_latency_ms: Option<f64>,
    pub loaded_latency_ms: Option<f64>,
    pub rpm: Option<u32>,
    pub responsiveness_grade: Option<String>,
    pub interface_name: Option<String>,
    pub test_endpoint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiFinding {
    pub severity: String,
    pub code: String,
    pub title: String,
    pub evidence: String,
    pub action: String,
    pub ai_risk_safe: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWifiReport {
    pub checked_at: String,
    pub platform: String,
    pub gateway_ip: Option<String>,
    pub router_brand: Option<String>,
    pub router_admin_url: Option<String>,
    pub wifi_service_rank: Option<u32>,
    pub service_order: Vec<String>,
    pub tun_active: bool,
    pub radio: WifiRadioInfo,
    pub congestion_5ghz: Vec<ChannelBandCongestion>,
    pub recommended_channel: Option<String>,
    pub hops: Vec<PingHopStats>,
    pub bufferbloat: Option<BufferbloatStats>,
    pub score: u32,
    pub attribution: String,
    pub attribution_source: String,
    pub findings: Vec<WifiFinding>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiDiagProgress {
    pub running: bool,
    pub mode: String,
    pub step_index: u8,
    pub total_steps: u8,
    pub percent: u8,
    pub stage_label: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiFixStep {
    pub title: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiQuickFixResult {
    pub action: String,
    pub ok: bool,
    pub message: String,
    pub tun_intact: bool,
    pub post_band: Option<String>,
    pub post_channel: Option<u32>,
    pub steps: Vec<WifiFixStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CachedDiagnostics {
    pub ai_probes: Vec<AiProbeResult>,
    pub leak_result: Option<LeakCheckResult>,
    pub audit_report: Option<AuditReport>,
    pub carrier_quality: Option<CarrierQualitySnapshot>,
    pub wifi_report: Option<LocalWifiReport>,
    pub ip_care_state: Option<IpCareNodeState>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_missing_fields_fall_back_to_defaults() {
        let parsed: AppSettings = serde_json::from_str(r#"{"trayDisplay":"rtt-only"}"#).unwrap();
        let defaults = AppSettings::default();
        assert_eq!(parsed.tray_display, "rtt-only");
        assert_eq!(parsed.poll_active_secs, defaults.poll_active_secs);
        assert_eq!(parsed.poll_idle_secs, defaults.poll_idle_secs);
        assert!(parsed.auto_check_updates);
        assert!(parsed.ip_care_daily_check);
        assert_eq!(parsed.theme, "titanium");
        assert_eq!(parsed.glass_transparency, DEFAULT_GLASS_TRANSPARENCY);
        let mut patched = parsed.clone();
        AppSettingsPatch { engine_stop_on_quit: Some(true), ..AppSettingsPatch::default() }.apply_to(&mut patched);
        assert!(!parsed.engine_stop_on_quit && parsed.engine_profile_id.is_none() && patched.engine_stop_on_quit);
        let empty: AppSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty.tray_display, "speed-rtt");
        assert!(empty.ip_care_daily_check);
        assert_eq!(empty.glass_transparency, DEFAULT_GLASS_TRANSPARENCY);
    }

    #[test]
    fn settings_patch_merges_only_present_fields() {
        let mut cfg = AppSettings {
            demo_mode: true,
            ..AppSettings::default()
        };
        let patch: AppSettingsPatch = serde_json::from_str(r#"{"theme":"obsidian"}"#).unwrap();
        patch.apply_to(&mut cfg);
        assert!(!cfg.launch_at_login);
        assert_eq!(cfg.theme, "obsidian");
        assert!(cfg.demo_mode, "absent fields must keep their current value");
        assert!(cfg.ip_care_daily_check);
        assert_eq!(cfg.tray_display, "speed-rtt");
        assert_eq!(cfg.glass_transparency, DEFAULT_GLASS_TRANSPARENCY);

        AppSettingsPatch {
            tray_display: Some("bogus".into()),
            poll_active_secs: Some(0),
            poll_idle_secs: Some(9999),
            theme: Some("neon".into()),
            glass_transparency: Some(99),
            launch_at_login: Some(true),
            demo_mode: Some(false),
            ip_care_daily_check: Some(false),
            ..AppSettingsPatch::default()
        }
        .apply_to(&mut cfg);
        assert_eq!(cfg.tray_display, "speed-rtt");
        assert_eq!(cfg.poll_active_secs, 1);
        assert_eq!(cfg.poll_idle_secs, 120);
        assert_eq!(cfg.theme, "obsidian");
        assert_eq!(cfg.glass_transparency, MAX_GLASS_TRANSPARENCY);
        assert!(cfg.launch_at_login);
        assert!(!cfg.demo_mode);
        assert!(!cfg.ip_care_daily_check);
    }
}
