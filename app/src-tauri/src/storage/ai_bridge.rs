use super::*;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeFile {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub token: String,
}

fn bridge_file() -> PathBuf {
    config_dir().join("ai_bridge.json")
}

pub fn load_bridge_file() -> BridgeFile {
    fs::read_to_string(bridge_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_bridge_file(file: &BridgeFile) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_vec_pretty(file).map_err(|e| e.to_string())?;
    write_atomic_file(&bridge_file(), &json, true)
}

pub fn read_agent_config(path: &Path) -> Result<Option<String>, String> {
    use std::io::Read;
    const LIMIT: u64 = 8 * 1024 * 1024;
    let file = match crate::platform::fs_sec::open_no_follow(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("助手配置不可读，请检查文件类型或权限".into()),
    };
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= LIMIT)
    {
        return Err("助手配置不是普通文件或超过 8 MiB".into());
    }
    let mut text = String::new();
    file.take(LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| "读取助手配置失败")?;
    if text.len() as u64 > LIMIT {
        return Err("助手配置超过 8 MiB".into());
    }
    Ok(Some(text))
}

// Use a fresh private backup. Never copy through a pre-existing symlink.
fn backup_once(path: &Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    let mut file = match crate::platform::fs_sec::create_private(path) {
        Ok(f) => f,
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) =>
        {
            return Ok(())
        }
        Err(_) => return Err("无法安全创建助手配置备份".into()),
    };
    if file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .is_err()
    {
        drop(file);
        let _ = fs::remove_file(path);
        return Err("助手配置备份写入失败".into());
    }
    Ok(())
}

pub fn write_agent_config(
    path: &Path,
    content: &str,
    expected: Option<&str>,
) -> Result<(), String> {
    static AGENT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = AGENT_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if read_agent_config(path)?.as_deref() != expected {
        return Err("助手配置已变动，请重新扫描".into());
    }
    if let Some(text) = expected {
        let backup = path.with_file_name(format!(
            "{}.clearpath.bak",
            path.file_name()
                .map_or_else(|| "config".into(), |n| n.to_string_lossy().to_string())
        ));
        backup_once(&backup, text)?;
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败: {e}", parent.display()))?;
    }
    let tmp = path.with_file_name(format!(
        ".clearpath.{}.{}.tmp",
        std::process::id(),
        TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    crate::platform::fs_sec::write_atomic_restricted(path, &tmp, content.as_bytes(), true)
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    mod unix {
        use super::super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        #[test]
        fn agent_files_refuse_links_and_drift_and_preserve_private_first_backup() {
            let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            let file = dir.join("test.json");
            let other = dir.join("other");
            let backup = dir.join("test.json.clearpath.bak");
            write_agent_config(&file, "a", None).unwrap();
            assert!(write_agent_config(&file, "b", Some("stale")).is_err());
            symlink(&other, &backup).unwrap();
            assert!(write_agent_config(&file, "b", Some("a")).is_err());
            assert!(!other.exists());
            fs::remove_file(&backup).unwrap();
            write_agent_config(&file, "b", Some("a")).unwrap();
            write_agent_config(&file, "c", Some("b")).unwrap();
            assert_eq!(fs::read_to_string(&backup).unwrap(), "a");
            assert_eq!(
                fs::metadata(&backup).unwrap().permissions().mode() & 0o077,
                0
            );
            symlink(&file, &other).unwrap();
            assert!(read_agent_config(&other).is_err());
            fs::remove_dir_all(&dir).unwrap();
        }
    }
}
