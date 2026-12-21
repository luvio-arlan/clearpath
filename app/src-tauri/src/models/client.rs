use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkChecks {
    pub inbounds: usize,
    pub disabled: usize,
    pub unmatched: usize,
    pub missing: usize,
    pub invalid: usize,
    pub distinct: usize,
    pub base_valid: bool,
    pub stale: bool,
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
    #[serde(default)]
    pub link_checks: LinkChecks,
    pub sub_id: Option<String>,
    pub sub_url: Option<String>,
}
