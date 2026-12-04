//! Data-dir schema manifest (`schema.json`): ordered forward migrations and downgrade protection.
//! Data files keep their bare JSON shape so older builds can still read them; the manifest
//! only records which format version last touched the directory.
use super::write_atomic_file;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Bump when an on-disk format changes, and append the upgrade step to `MIGRATIONS`.
pub const SCHEMA_VERSION: u32 = 1;
/// `MIGRATIONS[i]` upgrades the data dir from version `i + 1` to `i + 2`.
type Migration = fn(&Path) -> Result<(), String>;
const MIGRATIONS: &[Migration] = &[];
const _: () = assert!(MIGRATIONS.len() + 1 == SCHEMA_VERSION as usize);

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
    /// Written by a newer build: every write is refused so a downgrade cannot clobber it.
    NewerThanApp { found: u32 },
    /// Unparsable manifest: stay read-only rather than guess a version and migrate wrongly.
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

/// A missing manifest means pre-1.0 data (implicitly version 1) or a fresh install.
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
    Ok(if found <= 1 { SchemaStatus::Current } else { SchemaStatus::Migrated { from: found } })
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
}
