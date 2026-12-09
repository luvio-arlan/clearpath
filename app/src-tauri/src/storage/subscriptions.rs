use super::*;
use crate::models::{CustomConfig, StoredSubscriptionMeta};

static SUBSCRIPTIONS_LOCK: Mutex<()> = Mutex::new(());
static SUBSCRIPTIONS_CACHE: Mutex<Option<(PathBuf, Vec<StoredSubscriptionMeta>)>> = Mutex::new(None);
pub static CUSTOM_CONFIG_SAVE: SaveGate = SaveGate::new();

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

fn subscriptions_file() -> PathBuf {
    config_dir().join("subscriptions.json")
}

fn custom_config_file() -> PathBuf {
    config_dir().join("custom_config.json")
}

fn profiles_dir() -> PathBuf {
    config_dir().join("profiles")
}

fn generated_dir() -> PathBuf {
    config_dir().join("generated")
}

fn profile_raw_path(id: &str) -> Result<PathBuf, String> {
    let clean = validate_profile_id(id)?;
    Ok(profiles_dir().join(format!("{clean}.raw")))
}

pub fn load_subscriptions_meta() -> Vec<StoredSubscriptionMeta> {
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
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let raw_path = profile_raw_path(&meta.id)?;
    ensure_dirs()?;
    crate::platform::fs_sec::ensure_dir_restricted(&profiles_dir())?;
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&subscriptions_file())?.unwrap_or_default();
    write_atomic_file(&raw_path, raw_content.as_bytes(), true)?;
    if let Some(pos) = list.iter().position(|item| item.id == meta.id) {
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
    Ok(list)
}

pub fn update_subscription_error(id: &str, err_msg: String) -> Result<(), String> {
    let _guard = lock_ignoring_poison(&SUBSCRIPTIONS_LOCK);
    let clean = validate_profile_id(id)?;
    ensure_dirs()?;
    let path = subscriptions_file();
    let mut list: Vec<StoredSubscriptionMeta> =
        load_json_for_write(&path)?.unwrap_or_default();
    if let Some(item) = list.iter_mut().find(|item| item.id == clean) {
        item.last_error = Some(err_msg);
        let json = serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?;
        write_atomic_file(&path, &json, true)?;
        if let Ok(mut cache) = SUBSCRIPTIONS_CACHE.lock() {
            *cache = Some((path, list));
        }
    }
    Ok(())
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
    let path = profile_raw_path(id)?;
    fs::read_to_string(&path).map_err(|e| format!("读取订阅原始内容失败: {e}"))
}

pub fn load_custom_config() -> CustomConfig {
    let path = custom_config_file();
    let mut cfg = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<CustomConfig>(&raw).ok())
            .unwrap_or_default()
    } else {
        CustomConfig::default()
    };
    cfg.normalize();
    cfg
}

pub fn save_custom_config(cfg: &CustomConfig) -> Result<(), String> {
    ensure_dirs()?;
    let mut normalized = cfg.clone();
    normalized.normalize();
    let json = serde_json::to_vec_pretty(&normalized).map_err(|e| e.to_string())?;
    write_atomic_file(&custom_config_file(), &json, true)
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
    fn profile_id_validator_rejects_traversal_and_special_chars() {
        assert_eq!(validate_profile_id("sub_01-abc").as_deref(), Ok("sub_01-abc"));
        for bad in ["", "../etc/passwd", "a/b", "a\\b", "foo.yaml", "id with space"] {
            assert!(validate_profile_id(bad).is_err(), "should reject {bad:?}");
        }
    }
}
