use super::{config_dir, ensure_dirs, write_atomic_file, SaveGate};
use crate::models::PersistedStabilityMap;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

pub static STABILITY_SAVE: SaveGate = SaveGate::new();

pub(super) fn stability_file() -> PathBuf {
    config_dir().join("stability.json")
}

pub fn load_stability_store() -> PersistedStabilityMap {
    let path = stability_file();
    if !path.exists() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

pub fn save_stability_store(map: &PersistedStabilityMap) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
    write_atomic_file(&stability_file(), json.as_bytes(), true)
}
