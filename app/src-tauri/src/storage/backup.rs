use super::*;
use crate::models::{CustomConfig, StoredSubscriptionMeta};
use serde::{Deserialize, Serialize};

const BUNDLE_VERSION: u32 = 1;
static WEBDAV_LOCK: Mutex<()> = Mutex::new(());

/// 云端备份内容：订阅、自定义配置与 VPS 节点清单；SSH 凭据、情报 Key 与 WebDAV 密码一律不打包。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBundle {
    pub version: u32,
    pub app_version: String,
    pub created_at: String,
    pub custom_config: CustomConfig,
    pub subscriptions: Vec<StoredSubscriptionMeta>,
    pub profiles: HashMap<String, String>,
    pub nodes: Vec<NodeConfig>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub url: String,
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebDavStatus {
    pub url: String,
    pub username: String,
    pub password_set: bool,
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSummary {
    pub subscriptions: usize,
    pub nodes_added: usize,
    pub created_at: String,
}

fn webdav_file() -> PathBuf {
    config_dir().join("webdav.json")
}

pub fn load_webdav() -> WebDavConfig {
    load_json_readonly(&webdav_file())
}

pub fn webdav_status() -> WebDavStatus {
    let c = load_webdav();
    WebDavStatus { password_set: !c.password.is_empty(), url: c.url, username: c.username, last_backup_at: c.last_backup_at }
}

/// password 为 None 时沿用已保存的密码，前端永远拿不到明文。
pub fn save_webdav(url: &str, username: &str, password: Option<&str>) -> Result<WebDavStatus, String> {
    let _guard = lock_ignoring_poison(&WEBDAV_LOCK);
    ensure_dirs()?;
    let mut cfg = load_webdav();
    cfg.url = url.trim().trim_end_matches('/').to_string();
    cfg.username = validate::label(username);
    if let Some(pw) = password {
        cfg.password = pw.to_string();
    }
    let json = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic_file(&webdav_file(), &json, true)?;
    Ok(webdav_status())
}

pub fn mark_backup_done(at: &str) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&WEBDAV_LOCK);
    let mut cfg = load_webdav();
    cfg.last_backup_at = Some(at.to_string());
    let json = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic_file(&webdav_file(), &json, true)
}

pub fn build_bundle() -> BackupBundle {
    let subscriptions = load_subscriptions_meta();
    let profiles = subscriptions
        .iter()
        .filter_map(|m| load_profile_raw(&m.id).ok().map(|raw| (m.id.clone(), raw)))
        .collect();
    BackupBundle {
        version: BUNDLE_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at: Utc::now().to_rfc3339(),
        custom_config: load_custom_config(),
        subscriptions,
        profiles,
        nodes: load_nodes(),
    }
}

/// 合并式恢复：订阅按 ID 覆盖、节点只补本机没有的，自定义配置整体替换；重启应用后生效。
pub fn restore_bundle(bundle: BackupBundle) -> Result<RestoreSummary, String> {
    if bundle.version != BUNDLE_VERSION {
        return Err(format!("备份格式版本 {} 不受支持", bundle.version));
    }
    let mut restored = 0;
    for meta in bundle.subscriptions.iter().rev() {
        let Some(raw) = bundle.profiles.get(&meta.id) else { continue };
        validate_profile_id(&meta.id)?;
        upsert_subscription_record(meta.clone(), raw)?;
        restored += 1;
    }
    let mut cfg = bundle.custom_config;
    cfg.normalize();
    save_custom_config(&cfg)?;
    let mut nodes = load_nodes();
    let before = nodes.len();
    for node in bundle.nodes {
        if !nodes.iter().any(|n| n.id == node.id) {
            nodes.push(node);
        }
    }
    let nodes_added = nodes.len() - before;
    if nodes_added > 0 {
        save_nodes(&nodes)?;
    }
    Ok(RestoreSummary { subscriptions: restored, nodes_added, created_at: bundle.created_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundle_round_trips_and_rejects_unknown_versions() {
        let bundle = BackupBundle {
            version: BUNDLE_VERSION,
            app_version: "x".into(),
            created_at: "2026-12-10T00:00:00Z".into(),
            custom_config: CustomConfig::default(),
            subscriptions: Vec::new(),
            profiles: HashMap::new(),
            nodes: Vec::new(),
        };
        let json = serde_json::to_string(&bundle).unwrap();
        assert!(!json.contains("password"));
        let back: BackupBundle = serde_json::from_str(&json).unwrap();
        assert_eq!(back.version, BUNDLE_VERSION);
        let future = BackupBundle { version: 99, ..back };
        assert!(restore_bundle(future).unwrap_err().contains("99"));
    }
}
