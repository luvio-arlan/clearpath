use super::*;
use crate::models::{CustomConfig, StoredSubscriptionMeta, SubscriptionUserInfo};

pub(super) static SUBSCRIPTIONS_LOCK: Mutex<()> = Mutex::new(());
static SUBSCRIPTIONS_CACHE: Mutex<Option<(PathBuf, Vec<StoredSubscriptionMeta>)>> = Mutex::new(None);
type ConfigStamp = (PathBuf, u64, u64, i64, i64, u64);
static CUSTOM_CONFIG_CACHE: Mutex<Option<(ConfigStamp, CustomConfig)>> = Mutex::new(None);
pub(super) static CUSTOM_CONFIG_LOCK: Mutex<()> = Mutex::new(());

pub fn validate_profile_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    let valid = !trimmed.is_empty()
        && trimmed.len() <= 64
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if valid {
        Ok(trimmed)
    } else {
        Err("订阅配置 ID 格式非法".to_string())
    }
}

pub(super) fn subscriptions_file() -> PathBuf {
    config_dir().join("subscriptions.json")
}

pub(super) fn custom_config_file() -> PathBuf {
    config_dir().join("custom_config.json")
}

pub(super) fn profiles_dir() -> PathBuf {
    config_dir().join("profiles")
}

fn generated_dir() -> PathBuf {
    config_dir().join("generated")
}

pub(super) fn profile_raw_path(id: &str) -> Result<PathBuf, String> {
    let clean = validate_profile_id(id)?;
    Ok(profiles_dir().join(format!("{clean}.raw")))
}

pub(super) fn invalidate_subscriptions() {
    *lock_ignoring_poison(&SUBSCRIPTIONS_CACHE) = None;
    if let Ok(mut cache) = CUSTOM_CONFIG_CACHE.lock() {
        *cache = None;
    }
}

pub fn load_subscriptions_meta() -> Vec<StoredSubscriptionMeta> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let path = subscriptions_file();
    if let Ok(guard) = SUBSCRIPTIONS_CACHE.lock() {
        if let Some((cached_path, cached)) = guard.as_ref() {
            if cached_path == &path {
                return cached.clone();
            }
        }
    }
    let list = if !path.exists() {
        Vec::new()
    } else {
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };
    if let Ok(mut guard) = SUBSCRIPTIONS_CACHE.lock() {
        *guard = Some((path, list.clone()));
    }
    list
}

pub fn upsert_subscription_record(
    meta: StoredSubscriptionMeta,
    raw_content: &str,
) -> Result<Vec<StoredSubscriptionMeta>, String> {
    store_record(meta, raw_content, None).map(|(list, _)| list)
}

fn require_current(
    list: &[StoredSubscriptionMeta],
    expected: &StoredSubscriptionMeta,
) -> Result<usize, String> {
    list.iter()
        .position(|m| m.id == expected.id && m.url == expected.url && m.updated_at == expected.updated_at)
        .ok_or_else(|| "订阅已更改或删除，已忽略旧的刷新结果".to_string())
}

pub fn store_refresh(
    previous: &StoredSubscriptionMeta,
    next: StoredSubscriptionMeta,
    raw_content: &str,
) -> Result<StoredSubscriptionMeta, String> {
    let (list, pos) = store_record(next, raw_content, Some(previous))?;
    Ok(list[pos].clone())
}

fn merge_refresh(stored: &StoredSubscriptionMeta, next: &mut StoredSubscriptionMeta) {
    next.quota_override = stored.quota_override.clone();
    if let Some(fresh) = next.user_info.as_ref() {
        if let Some(quota) = next.quota_override.as_mut() {
            quota.clear_stale_calibration(fresh.used_bytes());
            if quota.is_empty() {
                next.quota_override = None;
            }
        }
    } else {
        next.user_info = stored.user_info.clone();
    }
}

fn store_record(
    mut meta: StoredSubscriptionMeta,
    raw_content: &str,
    expected: Option<&StoredSubscriptionMeta>,
) -> Result<(Vec<StoredSubscriptionMeta>, usize), String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let raw_path = profile_raw_path(&meta.id)?;
    ensure_dirs()?;
    crate::platform::fs_sec::ensure_dir_restricted(&profiles_dir())?;
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&subscriptions_file())?.unwrap_or_default();
    let pos = match expected {
        Some(prev) if prev.id != meta.id => return Err("刷新目标不匹配".into()),
        Some(prev) => {
            let pos = require_current(&list, prev)?;
            merge_refresh(&list[pos], &mut meta);
            Some(pos)
        }
        None => list.iter().position(|item| item.id == meta.id),
    };
    write_atomic_file(&raw_path, raw_content.as_bytes(), true)?;
    if let Some(pos) = pos {
        list[pos] = meta;
    } else {
        list.insert(0, meta);
    }
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    let path = subscriptions_file();
    write_atomic_file(&path, &json, true)?;
    if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
        *cache = Some((path, list.clone()));
    }
    Ok((list, pos.unwrap_or(0)))
}

pub fn update_subscription_error(previous: &StoredSubscriptionMeta, err_msg: String) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    validate_profile_id(&previous.id)?;
    ensure_dirs()?;
    let path = subscriptions_file();
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&path)?.unwrap_or_default();
    let pos = require_current(&list, previous)?;
    list[pos].last_error = Some(err_msg);
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    write_atomic_file(&path, &json, true)?;
    if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
        *cache = Some((path, list));
    }
    Ok(())
}

/// 只刷新订阅上报用量，不动节点内容与 updated_at，供高频轻量探测使用。
pub fn update_subscription_usage(
    previous: &StoredSubscriptionMeta,
    fresh: SubscriptionUserInfo,
) -> Result<StoredSubscriptionMeta, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    validate_profile_id(&previous.id)?;
    ensure_dirs()?;
    let path = subscriptions_file();
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&path)?.unwrap_or_default();
    let pos = require_current(&list, previous)?;
    let entry = &mut list[pos];
    if let Some(quota) = entry.quota_override.as_mut() {
        quota.clear_stale_calibration(fresh.used_bytes());
        if quota.is_empty() {
            entry.quota_override = None;
        }
    }
    entry.user_info = Some(fresh);
    let updated = entry.clone();
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    write_atomic_file(&path, &json, true)?;
    if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
        *cache = Some((path, list));
    }
    Ok(updated)
}

pub fn update_subscription_quota(
    id: &str,
    mutate: impl FnOnce(&mut StoredSubscriptionMeta),
) -> Result<StoredSubscriptionMeta, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let clean = validate_profile_id(id)?;
    ensure_dirs()?;
    let path = subscriptions_file();
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&path)?.unwrap_or_default();
    let pos = list
        .iter()
        .position(|item| item.id == clean)
        .ok_or_else(|| "未找到目标订阅".to_string())?;
    mutate(&mut list[pos]);
    let updated = list[pos].clone();
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    write_atomic_file(&path, &json, true)?;
    if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
        *cache = Some((path, list));
    }
    Ok(updated)
}

pub fn remove_subscription_record(id: &str) -> Result<Vec<StoredSubscriptionMeta>, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let clean = validate_profile_id(id)?;
    let raw_path = profile_raw_path(clean)?;
    ensure_dirs()?;
    let path = subscriptions_file();
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&path)?.unwrap_or_default();
    list.retain(|item| item.id != clean);
    let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
    write_atomic_file(&path, &json, true)?;
    if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
        *cache = Some((path, list.clone()));
    }
    if raw_path.exists() {
        let _ = fs::remove_file(&raw_path);
    }
    Ok(list)
}

pub fn load_profile_raw(id: &str) -> Result<String, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let path = profile_raw_path(id)?;
    fs::read_to_string(&path).map_err(|e| format!("读取订阅原始内容失败: {e}"))
}

/// 配置只在文件元数据变化时重新读取与解析；轮询、测速与状态刷新每轮都会查它。
pub fn load_custom_config() -> CustomConfig {
    try_load_custom_config().unwrap_or_default()
}

/// 写入和启动路径必须区分首次使用与读取失败，避免将默认值应用到正在运行的内核。
pub fn try_load_custom_config() -> Result<CustomConfig, String> {
    use std::os::unix::fs::MetadataExt;
    let _guard = lock_ignoring_poison(&CUSTOM_CONFIG_LOCK);
    let path = custom_config_file();
    let meta = match fs::metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            *lock_ignoring_poison(&CUSTOM_CONFIG_CACHE) = None;
            return Ok(CustomConfig::default());
        }
        Err(e) => return Err(format!("无法检查自定义配置：{e}")),
    };
    let stamp: ConfigStamp = (path.clone(), meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec(), meta.len());
    if let Some((cached_stamp, cached)) = lock_ignoring_poison(&CUSTOM_CONFIG_CACHE).as_ref() {
        if cached_stamp == &stamp {
            return Ok(cached.clone());
        }
    }
    let raw = fs::read(&path).map_err(|e| format!("读取自定义配置失败：{e}"))?;
    let mut cfg: CustomConfig = serde_json::from_slice(&raw)
        .map_err(|e| format!("自定义配置无效，请检查第 {} 行第 {} 列", e.line(), e.column()))?;
    cfg.normalize();
    *lock_ignoring_poison(&CUSTOM_CONFIG_CACHE) = Some((stamp, cfg.clone()));
    Ok(cfg)
}

#[cfg(test)]
pub fn save_custom_config(cfg: &CustomConfig) -> Result<(), String> {
    save_custom_config_checked(cfg, &try_load_custom_config()?)
}

pub fn save_custom_config_checked(cfg: &CustomConfig, expected: &CustomConfig) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&CUSTOM_CONFIG_LOCK);
    ensure_dirs()?;
    let mut current: CustomConfig = load_json_for_write(&custom_config_file())?.unwrap_or_default();
    current.normalize();
    if &current != expected {
        return Err("自定义配置已更改，请核对最新配置后重试".into());
    }
    let mut normalized = cfg.clone();
    normalized.normalize();
    let json = serde_json::to_vec_pretty(&normalized).map_err(|e| e.to_string())?;
    write_atomic_file(&custom_config_file(), &json, true)?;
    if let Ok(mut cache) = CUSTOM_CONFIG_CACHE.lock() {
        *cache = None;
    }
    Ok(())
}

pub fn write_generated_clash_yaml(slug: &str, yaml: &str) -> Result<PathBuf, String> {
    let safe_slug: String = slug
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    let filename = if safe_slug.is_empty() {
        "clearpath-active.yaml".to_string()
    } else {
        format!("{safe_slug}.yaml")
    };
    ensure_dirs()?;
    let dir = generated_dir();
    crate::platform::fs_sec::ensure_dir_restricted(&dir)?;
    let path = dir.join(filename);
    write_atomic_file(&path, yaml.as_bytes(), true)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_may_only_update_the_revision_it_fetched() {
        let prev: StoredSubscriptionMeta = serde_json::from_value(serde_json::json!({
            "id": "a", "name": "demo", "sourceType": "url", "url": "https://demo.example/a",
            "format": "clash", "nodeCount": 1, "updatedAt": "first"
        })).unwrap();
        assert_eq!(require_current(std::slice::from_ref(&prev), &prev), Ok(0));
        assert!(require_current(&[], &prev).is_err());
        let mut next = prev.clone();
        next.updated_at = "second".into();
        assert!(require_current(&[next], &prev).is_err());
        let mut replaced = prev.clone();
        replaced.url = None;
        assert!(require_current(&[replaced], &prev).is_err());
    }

    #[test]
    fn profile_id_validator_rejects_traversal_and_special_chars() {
        assert_eq!(validate_profile_id("sub_01-abc").as_deref(), Ok("sub_01-abc"));
        for bad in ["", "../etc/passwd", "a/b", "a\\b", "foo.yaml", "id with space"] {
            assert!(validate_profile_id(bad).is_err(), "should reject {bad:?}");
        }
    }
}
