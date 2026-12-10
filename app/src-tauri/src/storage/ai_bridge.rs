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
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取 {} 失败: {e}", path.display())),
    }
}

// 第三方 Agent 配置：首次改写前留一份 .clearpath.bak，之后原子替换，绝不跟随符号链接覆盖目标外文件。
pub fn write_agent_config(path: &Path, content: &str) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if !meta.is_file() {
            return Err(format!("{} 不是普通文件，已跳过", path.display()));
        }
        let backup = path.with_file_name(format!(
            "{}.clearpath.bak",
            path.file_name().map_or_else(|| "config".into(), |n| n.to_string_lossy().to_string())
        ));
        if !backup.exists() {
            fs::copy(path, &backup).map_err(|e| format!("备份 {} 失败: {e}", path.display()))?;
        }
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
