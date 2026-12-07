use super::write_atomic_file;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const SCHEMA_VERSION: u32 = 2;
type Migration = fn(&Path) -> Result<(), String>;
const MIGRATIONS: &[Migration] = &[migrate_v1_to_v2];
const _: () = assert!(MIGRATIONS.len() + 1 == SCHEMA_VERSION as usize);

fn migrate_v1_to_v2(dir: &Path) -> Result<(), String> {
    let dst = dir.join("stability.json");
    if dst.exists() {
        return Ok(());
    }
    let src = dir.join("history.json");
    if !src.exists() {
        return Ok(());
    }
    let Ok(raw) = fs::read(&src) else {
        return Ok(());
    };
    let Ok(history) = serde_json::from_slice::<
        std::collections::HashMap<String, std::collections::VecDeque<crate::models::HistoryBucket>>,
    >(&raw) else {
        super::log::record("warn", "migrate v1->v2: history.json unreadable, skipped backfill");
        return Ok(());
    };
    let rolled = crate::stability::report::rollup_from_history_buckets(&history);
    if rolled.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_vec(&rolled).map_err(|e| e.to_string())?;
    write_atomic_file(&dst, &json, true)
}

static READ_ONLY: AtomicBool = AtomicBool::new(false);
const MANIFEST: &str = "schema.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    #[serde(default)]
    written_by: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum SchemaStatus {
    Current,
    Migrated { from: u32 },
    NewerThanApp { found: u32 },
    Unreadable,
}

pub fn is_read_only() -> bool {
    READ_ONLY.load(Ordering::Relaxed)
}

pub(super) fn read_only_error() -> String {
    "配置目录由更新版本的澄径写入（或 schema.json 损坏），为防覆盖数据已切换为只读；请升级到最新版本".into()
}

pub(super) fn apply(status: &SchemaStatus) {
    let read_only = matches!(status, SchemaStatus::NewerThanApp { .. } | SchemaStatus::Unreadable);
    READ_ONLY.store(read_only, Ordering::Relaxed);
}

fn classify_post_upgrade(found: u32, target: u32) -> SchemaStatus {
    if found >= 1 && found < target {
        SchemaStatus::Migrated { from: found }
    } else {
        SchemaStatus::Current
    }
}

pub(super) fn reconcile(dir: &Path) -> Result<SchemaStatus, String> {
    let path = dir.join(MANIFEST);
    let found = match fs::read(&path) {
        Ok(raw) => match serde_json::from_slice::<Manifest>(&raw) {
            Ok(manifest) => manifest.schema_version,
            Err(_) => return Ok(SchemaStatus::Unreadable),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
        Err(e) => return Err(format!("读取 {MANIFEST} 失败: {e}")),
    };
    if found > SCHEMA_VERSION {
        return Ok(SchemaStatus::NewerThanApp { found });
    }
    let mut version = found.max(1);
    for step in &MIGRATIONS[(version - 1) as usize..] {
        step(dir)?;
        version += 1;
        write_manifest(&path, version)?;
    }
    if found == SCHEMA_VERSION {
        return Ok(SchemaStatus::Current);
    }
    write_manifest(&path, SCHEMA_VERSION)?;
    Ok(classify_post_upgrade(found, SCHEMA_VERSION))
}

fn write_manifest(path: &Path, version: u32) -> Result<(), String> {
    let manifest = Manifest { schema_version: version, written_by: env!("CARGO_PKG_VERSION").into() };
    let json = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;
    write_atomic_file(path, &json, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("clearpath-schema-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fresh_or_legacy_dir_is_stamped_current() {
        let dir = scratch("fresh");
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::Current);
        let m: Manifest = serde_json::from_slice(&fs::read(dir.join(MANIFEST)).unwrap()).unwrap();
        assert_eq!(m.schema_version, SCHEMA_VERSION);
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::Current);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn newer_manifest_is_left_untouched_and_reported() {
        let dir = scratch("newer");
        let raw = br#"{"schemaVersion": 99, "writtenBy": "9.0.0"}"#;
        fs::write(dir.join(MANIFEST), raw).unwrap();
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::NewerThanApp { found: 99 });
        assert_eq!(fs::read(dir.join(MANIFEST)).unwrap(), raw);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn corrupt_manifest_goes_read_only_instead_of_guessing() {
        let dir = scratch("corrupt");
        fs::write(dir.join(MANIFEST), b"{oops").unwrap();
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::Unreadable);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn migration_from_v1_backfills_stability_and_reports_migrated() {
        assert_eq!(classify_post_upgrade(0, 2), SchemaStatus::Current);
        assert_eq!(classify_post_upgrade(1, 2), SchemaStatus::Migrated { from: 1 });
        assert_eq!(classify_post_upgrade(2, 2), SchemaStatus::Current);

        let dir = scratch("v1-to-v2");
        fs::write(dir.join(MANIFEST), br#"{"schemaVersion":1,"writtenBy":"1.2.0"}"#).unwrap();
        fs::write(
            dir.join("history.json"),
            br#"{"n1":[{"ts":3600000,"avgRttMs":118.5,"p95RttMs":130.0,"lossPct":0.0,"avgLocalDownBps":100,"avgVpsDownBps":200,"xuiConnected":true,"samples":12}]}"#,
        )
        .unwrap();
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::Migrated { from: 1 });
        let manifest: Manifest = serde_json::from_slice(&fs::read(dir.join(MANIFEST)).unwrap()).unwrap();
        assert_eq!(manifest.schema_version, 2);
        let stability: crate::models::PersistedStabilityMap =
            serde_json::from_slice(&fs::read(dir.join("stability.json")).unwrap()).unwrap();
        assert_eq!(stability["n1"].hourly.len(), 1);
        assert_eq!(stability["n1"].hourly[0].online_secs, 60);
        assert_eq!(reconcile(&dir).unwrap(), SchemaStatus::Current);
        let _ = fs::remove_dir_all(dir);
    }
}
