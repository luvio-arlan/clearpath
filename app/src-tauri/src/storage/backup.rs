use super::*;
use crate::models::{CustomConfig, StoredSubscriptionMeta};
use crate::subscription::{compose, parser::{legacy_count_matches, parse_saved_profile}, MAX_SUB_BODY_BYTES};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{self, Read};

pub const MAX_BUNDLE_BYTES: usize = 64 * 1024 * 1024;

const BUNDLE_VERSION: u32 = 1;
static WEBDAV_LOCK: Mutex<()> = Mutex::new(());

/// 包含订阅链接及可能含凭据的原文，上传前必须加密。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupBundle {
    pub version: u32,
    pub app_version: String,
    pub created_at: String,
    pub custom_config: CustomConfig,
    pub subscriptions: Vec<StoredSubscriptionMeta>,
    #[serde(deserialize_with = "unique_profiles")]
    pub profiles: HashMap<String, String>,
    pub nodes: Vec<NodeConfig>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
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
    pub nodes_skipped: usize,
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
    WebDavStatus {
        password_set: !c.password.is_empty(),
        url: c.url,
        username: c.username,
        last_backup_at: c.last_backup_at,
    }
}

pub fn save_webdav(
    url: &str,
    username: &str,
    password: Option<&str>,
) -> Result<WebDavStatus, String> {
    let _guard = lock_ignoring_poison(&WEBDAV_LOCK);
    ensure_dirs()?;
    let mut cfg: WebDavConfig = load_json_for_write(&webdav_file())?.unwrap_or_default();
    let url = url.trim().trim_end_matches('/');
    let username = username.trim();
    if url.is_empty()
        || username.is_empty()
        || username.contains(':')
        || username.chars().any(char::is_control)
    {
        return Err("WebDAV 地址或账号无效".into());
    }
    if cfg.url != url || cfg.username != username {
        cfg.password.clear();
        cfg.last_backup_at = None;
    }
    cfg.url = url.into();
    cfg.username = username.into();
    if let Some(pw) = password.filter(|p| !p.is_empty()) {
        cfg.password = pw.into();
    }
    if cfg.password.is_empty() {
        return Err("首次设置或更换 WebDAV 地址、账号时请重新输入密码".into());
    }
    let json = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic_file(&webdav_file(), &json, true)?;
    Ok(webdav_status())
}

pub fn mark_backup_done(at: &str, expected: &WebDavConfig) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&WEBDAV_LOCK);
    let mut cfg: WebDavConfig = load_json_for_write(&webdav_file())?.unwrap_or_default();
    if &cfg != expected {
        return Err("备份期间 WebDAV 设置已更改，未更新当前目标的备份时间".into());
    }
    cfg.last_backup_at = Some(at.to_string());
    let json = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic_file(&webdav_file(), &json, true)
}

fn unique_profiles<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<HashMap<String, String>, D::Error> {
    struct Profiles;
    impl<'de> serde::de::Visitor<'de> for Profiles {
        type Value = HashMap<String, String>;
        fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            fmt.write_str("订阅原文")
        }
        fn visit_map<M: serde::de::MapAccess<'de>>(
            self,
            mut map: M,
        ) -> Result<Self::Value, M::Error> {
            let mut profiles = HashMap::new();
            while let Some((id, raw)) = map.next_entry()? {
                if profiles.insert(id, raw).is_some() {
                    return Err(serde::de::Error::custom("重复的订阅原文 ID"));
                }
            }
            Ok(profiles)
        }
    }
    d.deserialize_map(Profiles)
}

fn read_file(path: &Path, max: usize) -> Result<Option<Vec<u8>>, String> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() && m.len() <= max as u64 => {}
        _ => return Err(format!("{name} 不是可读的普通文件或已超过大小上限")),
    }
    let mut data = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(max as u64 + 1).read_to_end(&mut data))
        .map_err(|_| format!("读取 {name} 失败"))?;
    if data.len() > max {
        return Err(format!("{name} 超过大小上限"));
    }
    Ok(Some(data))
}

fn read_json<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    let Some(data) = read_file(path, MAX_BUNDLE_BYTES)? else {
        return Ok(T::default());
    };
    serde_json::from_slice(&data).map_err(|_| {
        format!(
            "{} 已损坏",
            path.file_name().unwrap_or_default().to_string_lossy()
        )
    })
}

pub(super) fn check_subscription_ids(list: &[StoredSubscriptionMeta]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for meta in list {
        if validate_profile_id(&meta.id)? != meta.id || !ids.insert(meta.id.to_ascii_lowercase()) {
            return Err("订阅 ID 非法或重复".into());
        }
    }
    Ok(())
}

fn check_nodes(nodes: &[NodeConfig]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for node in nodes {
        if validate_profile_id(&node.id).ok() != Some(node.id.as_str())
            || !ids.insert(&node.id)
            || validate::host(&node.host).is_err()
            || validate::ssh_user(&node.ssh_user).as_ref() != Ok(&node.ssh_user)
            || node
                .ssh_key_path
                .as_ref()
                .is_some_and(|p| validate::file_path(p).as_ref() != Ok(p))
            || node.ssh_port == 0
            || node.vless_port == 0
            || !node.monthly_total_gb.is_finite()
            || node.monthly_total_gb <= 0.0
            || !(1..=31).contains(&node.reset_day)
            || [
                &node.name,
                &node.city,
                &node.flag,
                &node.isp_tag,
                &node.source,
            ]
            .into_iter()
            .chain(node.panel_username.iter())
            .chain(node.reality_target.iter())
            .any(|s| s.len() > 1024 || s.chars().any(char::is_control))
            || [
                Some(&node.panel_url),
                node.sub_url.as_ref(),
                node.mihomo_sub_url.as_ref(),
            ]
            .into_iter()
            .flatten()
            .any(|url| !url.is_empty() && validate::http_url(url, "url").is_err())
        {
            return Err("节点字段非法或 ID 重复".into());
        }
    }
    Ok(())
}

struct ByteBudget(usize);

impl io::Write for ByteBudget {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(bytes.len())
            .ok_or(io::ErrorKind::FileTooLarge)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn validate_bundle(bundle: &BackupBundle) -> Result<(), String> {
    if bundle.version != BUNDLE_VERSION {
        return Err(format!("备份格式版本 {} 不受支持", bundle.version));
    }
    if crate::clock::parse(&bundle.created_at).is_none()
        || bundle.app_version.is_empty()
    {
        return Err("备份时间或应用版本无效".into());
    }
    serde_json::to_writer(ByteBudget(MAX_BUNDLE_BYTES), bundle)
        .map_err(|_| "备份超过 64 MiB 上限")?;
    check_subscription_ids(&bundle.subscriptions)?;
    check_nodes(&bundle.nodes)?;
    let mut cfg = bundle.custom_config.clone();
    cfg.normalize();
    if cfg != bundle.custom_config
        || compose::compose_clash_yaml(&cfg, &[], &[])
            .issues
            .iter()
            .any(|i| i.severity == "error")
    {
        return Err("自定义配置或规则无效".into());
    }
    if bundle.subscriptions.len() != bundle.profiles.len() {
        return Err("订阅与原文数量不一致".into());
    }
    for meta in &bundle.subscriptions {
        let raw = bundle.profiles.get(&meta.id).ok_or("订阅缺失原文")?;
        if raw.len() > MAX_SUB_BODY_BYTES {
            return Err("订阅原文超过 4 MiB 上限".into());
        }
        let parsed = parse_saved_profile(raw).map_err(|_| "无法解析订阅原文")?;
        let valid_source = match (meta.source_type.as_str(), meta.url.as_deref()) {
            ("url", Some(url)) => validate::http_url(url, "subscriptionUrl").is_ok(),
            ("manual" | "local", None) => true,
            _ => false,
        };
        if !valid_source
            || meta.name.trim().is_empty()
            || meta.name.chars().any(char::is_control)
            || meta.format != parsed.format
            || (meta.node_count != parsed.proxies.len()
                && !legacy_count_matches(raw, &meta.format, meta.node_count))
            || meta
                .update_interval_hours
                .is_some_and(|n| !(1..=720).contains(&n))
            || meta.quota_override.as_ref().is_some_and(|quota| {
                let mut normalized = quota.clone();
                normalized.normalize();
                &normalized != quota
            })
        {
            return Err("订阅元数据无效或与原文不匹配".into());
        }
    }
    Ok(())
}

pub(super) fn lock_bundle() -> [MutexGuard<'static, ()>; 3] {
    [&SUBSCRIPTIONS_LOCK, &CUSTOM_CONFIG_LOCK, &NODES_LOCK].map(lock_ignoring_poison)
}

pub fn build_bundle() -> Result<BackupBundle, String> {
    let guards = lock_bundle();
    restore::ensure_ready()?;
    if schema::is_read_only() {
        return Err(schema::read_only_error());
    }
    let subscriptions: Vec<StoredSubscriptionMeta> = read_json(&subscriptions_file())?;
    check_subscription_ids(&subscriptions)?;
    let mut profiles = HashMap::new();
    let mut remaining = MAX_BUNDLE_BYTES;
    match fs::symlink_metadata(profiles_dir()) {
        Ok(dir) if dir.is_dir() => {
            for entry in fs::read_dir(profiles_dir()).map_err(|_| "无法读取订阅目录")? {
                let path = entry.map_err(|_| "读取订阅目录失败")?.path();
                if path.extension().is_some_and(|ext| ext == "raw") {
                    let id = path
                        .file_stem()
                        .and_then(|id| id.to_str())
                        .ok_or("原文文件名无效")?;
                    let raw = read_file(&path, remaining.min(MAX_SUB_BODY_BYTES))?
                        .ok_or("订阅原文缺失")?;
                    remaining -= raw.len();
                    profiles.insert(
                        id.to_string(),
                        String::from_utf8(raw).map_err(|_| "订阅原文编码无效")?,
                    );
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        _ => return Err("无法读取订阅目录".into()),
    }
    let bundle = BackupBundle {
        version: BUNDLE_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        created_at: crate::clock::now_rfc3339(),
        custom_config: read_json(&custom_config_file())?,
        subscriptions,
        profiles,
        nodes: read_json(&nodes_file())?,
    };
    drop(guards);
    validate_bundle(&bundle)?;
    Ok(bundle)
}

pub fn restore_bundle(bundle: BackupBundle) -> Result<RestoreSummary, String> {
    use restore::Target;
    validate_bundle(&bundle)?;
    let _guards = lock_bundle();
    restore::ensure_ready()?;
    ensure_dirs()?;
    let local: Vec<StoredSubscriptionMeta> = read_json(&subscriptions_file())?;
    let mut nodes: Vec<NodeConfig> = read_json(&nodes_file())?;
    check_subscription_ids(&local)?;
    check_nodes(&nodes)?;
    let restored = bundle.subscriptions.len();
    let mut subscriptions = bundle.subscriptions;
    subscriptions.extend(
        local
            .into_iter()
            .filter(|m| !bundle.profiles.contains_key(&m.id)),
    );
    check_subscription_ids(&subscriptions)?;
    let before = nodes.len();
    let node_count = bundle.nodes.len();
    let ids: HashSet<String> = nodes.iter().map(|node| node.id.clone()).collect();
    nodes.extend(bundle.nodes.into_iter().filter(|n| !ids.contains(&n.id)));
    let nodes_added = nodes.len() - before;
    let mut files: Vec<_> = bundle
        .profiles
        .into_iter()
        .map(|(id, raw)| (Target::Profile(id), Some(raw.into_bytes())))
        .collect();
    files.push((
        Target::Subscriptions,
        Some(serde_json::to_vec_pretty(&subscriptions).map_err(|e| e.to_string())?),
    ));
    files.push((
        Target::Config,
        Some(serde_json::to_vec_pretty(&bundle.custom_config).map_err(|e| e.to_string())?),
    ));
    if nodes_added > 0 {
        files.push((
            Target::Nodes,
            Some(serde_json::to_vec_pretty(&nodes).map_err(|e| e.to_string())?),
        ));
    }
    restore::commit(files)?;
    Ok(RestoreSummary {
        subscriptions: restored,
        nodes_added,
        nodes_skipped: node_count - nodes_added,
        created_at: bundle.created_at,
    })
}

#[cfg(test)]
#[path = "backup_tests.rs"]
mod tests;
