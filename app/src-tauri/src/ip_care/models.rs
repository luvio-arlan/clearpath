use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpIntelKeys {
    pub abuseipdb_key: Option<String>,
    pub ipqs_key: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct IpIntelKeysStatus {
    pub abuseipdb_configured: bool,
    pub ipqs_configured: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpIntelKeysPatch {
    pub abuseipdb_key: Option<String>,
    pub ipqs_key: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareGeoCrossCheck {
    pub provider: String,
    pub country_code: Option<String>,
    pub city: Option<String>,
    pub asn: Option<String>,
    pub org: Option<String>,
    pub ok: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareDnsblItem {
    pub zone: String,
    pub label: String,
    pub listed: bool,
    pub return_code: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareGoogleRadar {
    pub source: String,
    pub google_jump_gl: Option<String>,
    pub youtube_premium_gl: Option<String>,
    pub youtube_music_gl: Option<String>,
    pub status: String,
    pub summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareAiRiskItem {
    pub key: String,
    pub name: String,
    pub status: String,
    pub http_code: Option<u16>,
    pub region: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareFinding {
    pub severity: String,
    pub code: String,
    pub title: String,
    pub evidence: String,
    pub action: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareReport {
    pub node_id: String,
    pub ip: String,
    pub checked_at: String,
    pub checked_at_ms: i64,
    pub score: u32,
    pub risk_level: String,
    pub expected_country: Option<String>,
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
    pub ipapi_abuser_score: Option<f64>,
    pub abuseipdb_score: Option<u32>,
    pub abuseipdb_reports: Option<u32>,
    pub ipqs_score: Option<u32>,
    pub geo_consistent: bool,
    pub geo_checks: Vec<IpCareGeoCrossCheck>,
    pub dnsbl_checked: u32,
    pub dnsbl_listed: u32,
    pub dnsbl_items: Vec<IpCareDnsblItem>,
    pub google_radar: IpCareGoogleRadar,
    pub ai_risks: Vec<IpCareAiRiskItem>,
    pub port25_outbound: String,
    pub findings: Vec<IpCareFinding>,
    pub drift_alerts: Vec<String>,
    pub probe_mode: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareHistoryPoint {
    pub checked_at_ms: i64,
    pub checked_at: String,
    pub score: u32,
    pub risk_level: String,
    pub google_status: String,
    pub dnsbl_listed: u32,
    pub abuseipdb_score: Option<u32>,
    pub ipqs_score: Option<u32>,
    pub ai_clean_count: u32,
    pub ai_total_count: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareNodeState {
    pub latest: Option<IpCareReport>,
    pub history: Vec<IpCareHistoryPoint>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IpCareStatusEvent {
    pub running: bool,
    pub auto_triggered: bool,
    pub node_id: Option<String>,
}
