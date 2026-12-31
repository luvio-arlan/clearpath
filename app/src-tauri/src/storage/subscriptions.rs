use super::*;
use crate::models::{CustomConfig, StoredSubscriptionMeta, SubscriptionUserInfo};

pub(super) static SUBSCRIPTIONS_LOCK: Mutex<()> = Mutex::new(());
type ConfigStamp = (PathBuf, u64, u64, i64, i64, u64);
type ConfigCache<T> = Mutex<Option<(ConfigStamp, T)>>;
static SUBSCRIPTIONS_CACHE: ConfigCache<Vec<StoredSubscriptionMeta>> = Mutex::new(None);
static CUSTOM_CONFIG_CACHE: ConfigCache<CustomConfig> = Mutex::new(None);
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
    *lock_ignoring_poison(&CUSTOM_CONFIG_CACHE) = None;
}

// 调用方持有对应文件的读写锁。只缓存校验成功的结果，外部替换、删除、修复都能立即识别。
fn read_cached<T: DeserializeOwned + Default + Clone>(
    path: PathBuf,
    cache: &ConfigCache<T>,
    label: &str,
    validate: impl FnOnce(&mut T) -> Result<(), String>,
) -> Result<T, String> {
    use std::os::unix::fs::MetadataExt;
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Err(format!("{label}不是普通文件")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            *lock_ignoring_poison(cache) = None;
            return Ok(T::default());
        }
        Err(e) => return Err(format!("无法检查{label}：{e}")),
    };
    let stamp = (path.clone(), meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec(), meta.len());
    if let Some((cached_stamp, cached)) = lock_ignoring_poison(cache).as_ref() {
        if cached_stamp == &stamp {
            return Ok(cached.clone());
        }
    }
    let raw = fs::read(&path).map_err(|e| format!("读取{label}失败：{e}"))?;
    let mut value: T = serde_json::from_slice(&raw)
        .map_err(|e| format!("{label}无效，请检查第 {} 行第 {} 列", e.line(), e.column()))?;
    validate(&mut value)?;
    *lock_ignoring_poison(cache) = Some((stamp, value.clone()));
    Ok(value)
}

pub fn load_subscriptions_meta() -> Vec<StoredSubscriptionMeta> {
    try_load_subscriptions_meta().unwrap_or_default()
}

pub fn try_load_subscriptions_meta() -> Result<Vec<StoredSubscriptionMeta>, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    read_index()
}

fn read_index() -> Result<Vec<StoredSubscriptionMeta>, String> {
    restore::ensure_ready()?;
    read_cached(subscriptions_file(), &SUBSCRIPTIONS_CACHE, "订阅列表", |list| {
        backup::check_subscription_ids(list)
    })
}

fn read_index_for_write() -> Result<Vec<StoredSubscriptionMeta>, String> {
    ensure_dirs()?;
    let list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&subscriptions_file())?.unwrap_or_default();
    backup::check_subscription_ids(&list)?;
    Ok(list)
}

fn save_index(list: &[StoredSubscriptionMeta]) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    write_atomic_file(&subscriptions_file(), &json, true)?;
    *lock_ignoring_poison(&SUBSCRIPTIONS_CACHE) = None;
    Ok(())
}

// 导入、刷新和删除都复用备份恢复的事务日志，避免原文与索引只写成功一个。
fn commit_profile(id: String, raw: Option<&str>, list: &[StoredSubscriptionMeta]) -> Result<(), String> {
    use restore::Target;
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    restore::commit(vec![
        (Target::Profile(id), raw.map(|text| text.as_bytes().to_vec())),
        (Target::Subscriptions, Some(json)),
    ])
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
    let _guards = backup::lock_bundle();
    let mut list = read_index_for_write()?;
    let pos = match expected {
        Some(prev) if prev.id != meta.id => return Err("刷新目标不匹配".into()),
        Some(prev) => {
            let pos = require_current(&list, prev)?;
            merge_refresh(&list[pos], &mut meta);
            Some(pos)
        }
        None => list.iter().position(|item| item.id == meta.id),
    };
    let id = meta.id.clone();
    if let Some(pos) = pos {
        list[pos] = meta;
    } else {
        list.insert(0, meta);
    }
    backup::check_subscription_ids(&list)?;
    commit_profile(id, Some(raw_content), &list)?;
    Ok((list, pos.unwrap_or(0)))
}

pub fn update_subscription_error(previous: &StoredSubscriptionMeta, err_msg: String) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    validate_profile_id(&previous.id)?;
    let mut list = read_index_for_write()?;
    let pos = require_current(&list, previous)?;
    list[pos].last_error = Some(err_msg);
    save_index(&list)
}

/// 只刷新订阅上报用量，不动节点内容与 updated_at，供高频轻量探测使用。
pub fn update_subscription_usage(
    previous: &StoredSubscriptionMeta,
    fresh: SubscriptionUserInfo,
) -> Result<StoredSubscriptionMeta, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    validate_profile_id(&previous.id)?;
    let mut list = read_index_for_write()?;
    let pos = require_current(&list, previous)?;
    let entry = &mut list[pos];
    if let Some(quota) = entry.quota_override.as_mut() {
        quota.clear_stale_calibration(fresh.used_bytes());
        if quota.is_empty() {
            entry.quota_override = None;
        }
    }
    entry.user_info = Some(fresh);
    save_index(&list)?;
    Ok(list.swap_remove(pos))
}

pub fn update_subscription_quota(
    id: &str,
    mutate: impl FnOnce(&mut StoredSubscriptionMeta),
) -> Result<StoredSubscriptionMeta, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let clean = validate_profile_id(id)?;
    let mut list = read_index_for_write()?;
    let pos = list
        .iter()
        .position(|item| item.id == clean)
        .ok_or_else(|| "未找到目标订阅".to_string())?;
    mutate(&mut list[pos]);
    save_index(&list)?;
    Ok(list.swap_remove(pos))
}

pub fn remove_subscription_record(id: &str) -> Result<Vec<StoredSubscriptionMeta>, String> {
    let _guards = backup::lock_bundle();
    let clean = validate_profile_id(id)?;
    let mut list = read_index_for_write()?;
    let pos = list.iter().position(|item| item.id == clean).ok_or("未找到目标订阅")?;
    let removed = list.remove(pos);
    commit_profile(removed.id, None, &list)?;
    Ok(list)
}

pub fn load_profile_raw(id: &str) -> Result<String, String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    restore::ensure_ready()?;
    read_profile(id)
}

/// 下标只对用户看到的那一版订阅有效。索引和原文在同一把锁下读取。
pub fn load_profile_revision(id: &str, updated_at: &str) -> Result<(StoredSubscriptionMeta, String), String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let meta = read_index()?.into_iter()
        .find(|m| m.id == id && m.updated_at == updated_at)
        .ok_or("订阅已更新或移除，请刷新后重新选择")?;
    Ok((meta, read_profile(id)?))
}

fn read_profile(id: &str) -> Result<String, String> {
    let path = profile_raw_path(id)?;
    fs::read_to_string(&path).map_err(|e| format!("读取订阅原始内容失败: {e}"))
}

/// 配置只在文件元数据变化时重新读取与解析；轮询、测速与状态刷新每轮都会查它。
pub fn load_custom_config() -> CustomConfig {
    try_load_custom_config().unwrap_or_default()
}

/// 写入和启动路径必须区分首次使用与读取失败，避免将默认值应用到正在运行的内核。
pub fn try_load_custom_config() -> Result<CustomConfig, String> {
    let _guard = lock_ignoring_poison(&CUSTOM_CONFIG_LOCK);
    restore::ensure_ready()?;
    read_cached(custom_config_file(), &CUSTOM_CONFIG_CACHE, "自定义配置", |cfg| {
        cfg.normalize_checked()
    })
}

#[cfg(test)]
pub fn save_custom_config(cfg: &CustomConfig) -> Result<(), String> {
    save_custom_config_checked(cfg, &try_load_custom_config()?)
}

pub fn save_custom_config_checked(cfg: &CustomConfig, expected: &CustomConfig) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&CUSTOM_CONFIG_LOCK);
    ensure_dirs()?;
    let mut current: CustomConfig = load_json_for_write(&custom_config_file())?.unwrap_or_default();
    current.normalize_checked()?;
    if &current != expected {
        return Err("自定义配置已更改，请核对最新配置后重试".into());
    }
    let mut normalized = cfg.clone();
    normalized.normalize_checked()?;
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
