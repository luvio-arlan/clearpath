use crate::models::{
    AppSettings, AuditReport, CarrierSample, HandoffPayload, HistoryBucket, IpCareNodeState,
    IpIntelKeys, IpIntelKeysPatch, IpIntelKeysStatus, NodeConfig, NodeSecrets,
};
use crate::validate;
use crate::validate::IntelProvider;
use serde::de::DeserializeOwned;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use uuid::Uuid;

static SECRETS_CACHE: OnceLock<Mutex<HashMap<String, NodeSecrets>>> = OnceLock::new();
static SECRETS_WRITE_LOCK: Mutex<()> = Mutex::new(());
static INTEL_KEYS_CACHE: OnceLock<Mutex<IpIntelKeys>> = OnceLock::new();
static INTEL_KEYS_WRITE_LOCK: Mutex<()> = Mutex::new(());
static NODES_LOCK: Mutex<()> = Mutex::new(());
static FILE_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub struct SaveGate {
    latest: AtomicU64,
    write_lock: Mutex<()>,
}

impl SaveGate {
    pub const fn new() -> Self {
        Self {
            latest: AtomicU64::new(0),
            write_lock: Mutex::new(()),
        }
    }

    pub fn bump(&self) -> u64 {
        self.latest.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn save_if_latest(
        &self,
        gen: u64,
        write: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let _guard = lock_ignoring_poison(&self.write_lock);
        if self.latest.load(Ordering::SeqCst) != gen {
            return Ok(());
        }
        write()
    }
}

impl Default for SaveGate {
    fn default() -> Self {
        Self::new()
    }
}

pub static HISTORY_SAVE: SaveGate = SaveGate::new();
pub static CARRIER_SAVE: SaveGate = SaveGate::new();
pub static AUDIT_SAVE: SaveGate = SaveGate::new();
pub static IP_CARE_SAVE: SaveGate = SaveGate::new();
pub static SETTINGS_SAVE: SaveGate = SaveGate::new();

fn lock_ignoring_poison<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn file_lock(path: &Path) -> Arc<Mutex<()>> {
    let locks = FILE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    Arc::clone(lock_ignoring_poison(locks).entry(path.to_path_buf()).or_default())
}

fn corrupt_backup_path(path: &Path) -> PathBuf {
    let stem = path.file_stem().map_or_else(|| "data".into(), |s| s.to_string_lossy().to_string());
    let ts = time::OffsetDateTime::now_utc()
        .format(time::macros::format_description!("[year][month][day]T[hour][minute][second].[subsecond digits:3]"))
        .unwrap_or_else(|_| crate::clock::now_ms().to_string());
    path.with_file_name(format!("{stem}.corrupt-{ts}.json"))
}

fn load_json_readonly<T: DeserializeOwned + Default>(path: &Path) -> T {
    fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<T>(&raw).ok())
        .unwrap_or_default()
}

fn load_json_for_write<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    if schema::is_read_only() {
        return Err(schema::read_only_error());
    }
    if matches!(path.file_name().and_then(|p| p.to_str()), Some("subscriptions.json" | "nodes.json" | "custom_config.json")) {
        restore::ensure_ready()?;
    }
    let name = path.file_name().map_or_else(String::new, |n| n.to_string_lossy().to_string());
    let raw = match fs::read(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("读取 {name} 失败，已中止写入以免覆盖: {e}")),
    };
    match serde_json::from_slice::<T>(&raw) {
        Ok(value) => Ok(Some(value)),
        // 自动刷新和应用配置都可能重试，移动原文件会让下一次重试误判为首次使用。
        Err(e) if matches!(name.as_str(), "subscriptions.json" | "custom_config.json") => Err(format!(
            "{name} 无效（第 {} 行，第 {} 列），已保留原文件，请修复后重试",
            e.line(), e.column()
        )),
        Err(parse_err) => {
            let backup = corrupt_backup_path(path);
            fs::rename(path, &backup)
                .or_else(|_| fs::copy(path, &backup).map(|_| ()))
                .map_err(|e| format!("{name} 已损坏且备份失败，已中止写入: {e}"))?;
            Err(format!(
                "{name} 已损坏（第 {} 行，第 {} 列），原文件已备份为 {}；本次未写入，请检查后重试",
                parse_err.line(), parse_err.column(),
                backup.display()
            ))
        }
    }
}

const LEGACY_DATA_FILES: [(&str, bool); 6] = [
    ("nodes.json", true),
    ("settings.json", false),
    ("secrets.json", true),
    ("history.json", true),
    ("carrier_history.json", true),
    ("audit_reports.json", true),
];

#[cfg(test)]
thread_local! {
    static TEST_HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn isolated_storage(test: impl FnOnce()) {
    let dir = std::env::temp_dir().join(format!("clearpath-{}", Uuid::new_v4()));
    TEST_HOME.with(|home| *home.borrow_mut() = Some(dir.clone()));
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(test));
    TEST_HOME.with(|home| *home.borrow_mut() = None);
    let _ = fs::remove_dir_all(&dir);
    if let Err(err) = result {
        std::panic::resume_unwind(err);
    }
}

static HOME_OVERRIDE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// 冒烟实例独占目录的生命周期。只允许删除本进程成功新建的目录。
pub struct SmokeHome(PathBuf);

impl SmokeHome {
    fn new() -> std::io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("clearpath-smoke-{}", Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let home = Self(dir);
        crate::platform::fs_sec::ensure_dir_restricted(&home.0).map_err(std::io::Error::other)?;
        Ok(home)
    }
}

impl Drop for SmokeHome {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_dir_all(&self.0) {
            eprintln!("smoke: cannot remove temporary home: {err}");
        }
    }
}

pub fn isolate_home_in_temp() -> std::io::Result<SmokeHome> {
    let home = SmokeHome::new()?;
    HOME_OVERRIDE
        .set(home.0.clone())
        .map_err(|_| std::io::Error::other("smoke home already set"))?;
    Ok(home)
}

/// 写出不属于用户数据的结果文件（冒烟报告），路径由调用方给定。
pub fn write_report(path: &Path, text: &str) -> std::io::Result<()> {
    fs::write(path, text)
}

fn home_dir() -> PathBuf {
    if let Some(dir) = HOME_OVERRIDE.get() {
        return dir.clone();
    }
    #[cfg(test)]
    {
        // Threads other than the test's own (the log writer, spawned workers) do not see TEST_HOME,
        // so they get a shared scratch home instead of the developer's real data.
        TEST_HOME
            .with(|home| home.borrow().clone())
            .unwrap_or_else(|| std::env::temp_dir().join("clearpath-test-home"))
    }
    #[cfg(not(test))]
    {
        dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
    }
}

pub fn config_dir() -> PathBuf {
    home_dir().join(".config").join("clearpath")
}

pub fn legacy_config_dir() -> PathBuf {
    home_dir().join(".config").join("native-isp-vps")
}

pub fn inbox_dir() -> PathBuf {
    home_dir().join(".local")
        .join("share")
        .join("clearpath")
        .join("inbox")
}

pub fn legacy_inbox_dir() -> PathBuf {
    home_dir().join(".local")
        .join("share")
        .join("native-isp-vps")
        .join("inbox")
}

// 仅从阻塞线程读取目录元数据。缺失的旧目录是正常情况，其他错误交给调用方重试。
pub(crate) fn inbox_mtimes() -> std::io::Result<[Option<std::time::SystemTime>; 2]> {
    let modified = |dir| match fs::metadata(dir) {
        Ok(meta) => meta.modified().map(Some),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    };
    Ok([modified(inbox_dir())?, modified(legacy_inbox_dir())?])
}

fn migrate_legacy_dir_inner(legacy: &Path, target: &Path) -> Result<(), String> {
    let marker = target.join(".legacy-migrated");
    if marker.try_exists().map_err(|e| format!("检查迁移记录失败: {e}"))?
        || !legacy.try_exists().map_err(|e| format!("读取旧配置目录失败: {e}"))? {
        return Ok(());
    }
    for (name, restricted) in LEGACY_DATA_FILES {
        let src = legacy.join(name);
        let dst = target.join(name);
        match fs::symlink_metadata(&dst) {
            Ok(meta) if meta.is_file() => continue,
            Ok(_) => return Err(format!("迁移 {name} 失败：目标不是普通文件")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(format!("检查 {name} 失败: {e}")),
        }
        match fs::symlink_metadata(&src) {
            Ok(meta) if meta.is_file() => (),
            Ok(_) => return Err(format!("迁移 {name} 失败：来源不是普通文件")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("迁移 {name} 失败: {e}")),
        }
        let bytes = fs::read(src).map_err(|e| format!("迁移 {name} 失败: {e}"))?;
        write_atomic_file(&dst, &bytes, restricted)?;
    }
    write_atomic_file(&marker, b"", true)
}

fn nodes_file() -> PathBuf {
    config_dir().join("nodes.json")
}

fn settings_file() -> PathBuf {
    config_dir().join("settings.json")
}

fn secrets_file() -> PathBuf {
    config_dir().join("secrets.json")
}

fn history_file() -> PathBuf {
    config_dir().join("history.json")
}

fn carrier_history_file() -> PathBuf {
    config_dir().join("carrier_history.json")
}

fn audit_reports_file() -> PathBuf {
    config_dir().join("audit_reports.json")
}

fn ip_care_history_file() -> PathBuf {
    config_dir().join("ip_care_history.json")
}

fn intel_keys_file() -> PathBuf {
    config_dir().join("intel_keys.json")
}

pub fn load_ip_care_store() -> HashMap<String, IpCareNodeState> {
    let path = ip_care_history_file();
    if !path.exists() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

pub fn save_ip_care_store(map: &HashMap<String, IpCareNodeState>) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    write_atomic_file(&ip_care_history_file(), json.as_bytes(), true)
}

pub fn load_audit_reports() -> HashMap<String, AuditReport> {
    let path = audit_reports_file();
    if !path.exists() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

pub fn save_audit_reports(map: &HashMap<String, AuditReport>) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    write_atomic_file(&audit_reports_file(), json.as_bytes(), true)
}

pub fn load_history_buckets() -> HashMap<String, VecDeque<HistoryBucket>> {
    let path = history_file();
    if !path.exists() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

pub fn save_history_buckets(map: &HashMap<String, VecDeque<HistoryBucket>>) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
    write_atomic_file(&history_file(), json.as_bytes(), true)
}

pub type PersistedCarrierMap = HashMap<String, HashMap<String, VecDeque<CarrierSample>>>;

pub fn load_carrier_history() -> PersistedCarrierMap {
    let path = carrier_history_file();
    if !path.exists() {
        return HashMap::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

pub fn save_carrier_history(map: &PersistedCarrierMap) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
    write_atomic_file(&carrier_history_file(), json.as_bytes(), true)
}

pub fn ensure_dirs() -> Result<(), String> {
    crate::platform::fs_sec::ensure_dir_restricted(&config_dir())?;
    crate::platform::fs_sec::ensure_dir_restricted(&inbox_dir())
}

pub fn initialize() -> Result<(), String> {
    ensure_dirs()?;
    let status = schema::reconcile(&config_dir())?;
    schema::apply(&status);
    log::record("info", &format!("storage schema v{}: {status:?}", schema::SCHEMA_VERSION));
    let (secrets, keys) = if schema::is_read_only() {
        (load_json_readonly(&secrets_file()), load_json_readonly(&intel_keys_file()))
    } else {
        restore::recover()?;
        migrate_legacy_dir_inner(&legacy_config_dir(), &config_dir())?;
        (
            load_json_for_write(&secrets_file())?.unwrap_or_default(),
            load_json_for_write(&intel_keys_file())?.unwrap_or_default(),
        )
    };
    *lock_ignoring_poison(secrets_cache()) = secrets;
    *lock_ignoring_poison(intel_keys_cache()) = keys;
    Ok(())
}

pub fn load_nodes() -> Vec<NodeConfig> {
    let _guard = lock_ignoring_poison(&NODES_LOCK);
    let path = nodes_file();
    if !path.exists() {
        return Vec::new();
    }
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn write_atomic_file(path: &Path, content: &[u8], restricted_0600: bool) -> Result<(), String> {
    if schema::is_read_only() {
        return Err(schema::read_only_error());
    }
    let lock = file_lock(path);
    let _guard = lock_ignoring_poison(&lock);
    let stem = path.file_stem().map_or_else(|| "data".into(), |s| s.to_string_lossy().to_string());
    let tmp_path = path.with_file_name(format!(
        ".{stem}.{}.{}.tmp",
        std::process::id(),
        TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    crate::platform::fs_sec::write_atomic_restricted(path, &tmp_path, content, restricted_0600)
}

pub fn save_nodes(nodes: &[NodeConfig]) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string_pretty(nodes).map_err(|e| e.to_string())?;
    write_atomic_file(&nodes_file(), json.as_bytes(), true)
}

pub fn load_settings() -> AppSettings {
    let path = settings_file();
    let mut settings = if path.exists() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
            .unwrap_or_default()
    } else {
        AppSettings::default()
    };
    settings.inbox_dir = inbox_dir().to_string_lossy().to_string();
    settings.normalize();
    settings
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    ensure_dirs()?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic_file(&settings_file(), json.as_bytes(), false)
}

fn persist_cached<T: serde::Serialize>(path: &Path, cache: &Mutex<T>, snapshot: T) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(&snapshot).map_err(|e| e.to_string())?;
    write_atomic_file(path, &json, true)?;
    *lock_ignoring_poison(cache) = snapshot;
    Ok(())
}

pub mod ai_bridge;
mod backup;
pub mod log;
mod nodes;
mod restore;
mod schema;
mod secrets;
mod stability;
mod subscriptions;
pub use backup::*;
pub use nodes::*;
pub use secrets::*;
pub use stability::*;
pub use subscriptions::*;
use secrets::{intel_keys_cache, secrets_cache, update_secrets};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke_homes_are_fresh_and_cleanup_only_their_own_files() {
        let first = SmokeHome::new().unwrap();
        let second = SmokeHome::new().unwrap();
        let dir = first.0.clone();
        fs::write(dir.join("test"), b"data").unwrap();
        assert_ne!(first.0, second.0);
        assert!(!second.0.join("test").exists());
        drop(first);
        assert!(!dir.exists());
        assert!(second.0.is_dir());
    }

    #[test]
    fn tests_never_resolve_the_real_home_even_off_the_test_thread() {
        let real = dirs::home_dir().expect("home dir");
        let from_other_thread = std::thread::spawn(config_dir).join().unwrap();
        assert!(!from_other_thread.starts_with(&real), "{from_other_thread:?} is under the real home");
        assert!(!config_dir().starts_with(&real));
    }

    fn scratch_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "native-isp-storage-{tag}-{}-{}",
            std::process::id(),
            TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn corrupt_json_is_backed_up_and_never_overwritten() {
        let dir = scratch_dir("corrupt");
        let path = dir.join("nodes.json");
        let garbage = "[{\"id\": \"a\", \"host\": ";
        fs::write(&path, garbage).unwrap();

        let err = load_json_for_write::<Vec<NodeConfig>>(&path).unwrap_err();
        assert!(err.contains("nodes.json"));
        assert!(!path.exists(), "corrupt original must be moved aside, not reused");
        let backups: Vec<PathBuf> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.to_string_lossy().contains("nodes.corrupt-"))
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read_to_string(&backups[0]).unwrap(), garbage);

        assert!(load_json_for_write::<Vec<NodeConfig>>(&path).unwrap().is_none());
        write_atomic_file(&path, b"[]", true).unwrap();
        assert_eq!(fs::read_to_string(&backups[0]).unwrap(), garbage);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_persist_does_not_update_cache() {
        let cache = Mutex::new(HashMap::<String, NodeSecrets>::new());
        let mut snapshot = HashMap::new();
        snapshot.insert(
            "node".to_string(),
            NodeSecrets {
                api_token: Some("must-not-be-cached".to_string()),
                panel_password: None,
            },
        );
        let dir = scratch_dir("persist-failure");
        let path = dir.join("missing-parent").join("secrets.json");
        assert!(persist_cached(&path, &cache, snapshot).is_err());
        assert!(lock_ignoring_poison(&cache).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn corrupt_error_does_not_echo_file_contents() {
        let dir = scratch_dir("redacted-error");
        let path = dir.join("secrets.json");
        let secret = "super-secret-token";
        fs::write(&path, format!(r#"{{"token":"{secret}"}}"#)).unwrap();
        let err = load_json_for_write::<HashMap<String, NodeSecrets>>(&path).unwrap_err();
        assert!(!err.contains(secret));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_node_records_still_load() {
        let dir = scratch_dir("partial");
        let path = dir.join("nodes.json");
        fs::write(&path, r#"[{"id":"n1","host":"1.2.3.4"},{"id":"n2","host":"5.6.7.8","name":"x"}]"#).unwrap();
        let nodes: Vec<NodeConfig> = load_json_for_write(&path).unwrap().unwrap();
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0].ssh_port, 22);
        assert_eq!(nodes[1].name, "x");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_atomic_writes_never_collide() {
        let dir = scratch_dir("atomic");
        let path = dir.join("settings.json");
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let p = path.clone();
                std::thread::spawn(move || write_atomic_file(&p, format!("{{\"v\":{i}}}").as_bytes(), false))
            })
            .collect();
        for h in handles {
            h.join().unwrap().unwrap();
        }
        let parsed: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert!(parsed.get("v").is_some());
        let leftovers = fs::read_dir(&dir).unwrap().count();
        assert_eq!(leftovers, 1, "no temp files may be left behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_legacy_dir_copies_missing_without_overwriting_or_deleting_source() {
        let legacy = scratch_dir("migrate-legacy");
        let target = scratch_dir("migrate-target");

        fs::write(legacy.join("nodes.json"), r#"[{"id":"n1","host":"1.2.3.4"}]"#).unwrap();
        fs::write(legacy.join("secrets.json"), r#"{"n1":{"apiToken":"tok"}}"#).unwrap();
        fs::write(legacy.join("settings.json"), r#"{"theme":"obsidian"}"#).unwrap();
        fs::write(target.join("settings.json"), r#"{"theme":"titanium"}"#).unwrap();

        migrate_legacy_dir_inner(&legacy, &target).unwrap();

        assert_eq!(
            fs::read_to_string(target.join("nodes.json")).unwrap(),
            r#"[{"id":"n1","host":"1.2.3.4"}]"#
        );
        assert_eq!(
            fs::read_to_string(target.join("secrets.json")).unwrap(),
            r#"{"n1":{"apiToken":"tok"}}"#
        );
        assert_eq!(
            fs::read_to_string(target.join("settings.json")).unwrap(),
            r#"{"theme":"titanium"}"#
        );
        assert!(legacy.join("nodes.json").is_file());
        assert!(legacy.join("secrets.json").is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(target.join("secrets.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        let _ = fs::remove_dir_all(&legacy);
        let _ = fs::remove_dir_all(&target);
    }

    #[test]
    fn migration_failure_can_be_retried_and_completed_migration_never_replays() {
        let legacy = scratch_dir("retry-legacy");
        let target = scratch_dir("retry-target");
        fs::create_dir(legacy.join("secrets.json")).unwrap();
        assert!(migrate_legacy_dir_inner(&legacy, &target).unwrap_err().contains("secrets.json"));
        fs::remove_dir(legacy.join("secrets.json")).unwrap();
        fs::write(legacy.join("secrets.json"), "{}").unwrap();
        migrate_legacy_dir_inner(&legacy, &target).unwrap();
        fs::remove_file(target.join("secrets.json")).unwrap();
        migrate_legacy_dir_inner(&legacy, &target).unwrap();
        assert!(!target.join("secrets.json").exists());
        fs::remove_dir_all(legacy).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn save_gate_skips_stale_generations_and_keeps_latest() {
        let gate = SaveGate::new();
        let g1 = gate.bump();
        let g2 = gate.bump();
        let mut applied = Vec::new();
        gate.save_if_latest(g1, || {
            applied.push(g1);
            Ok(())
        })
        .unwrap();
        gate.save_if_latest(g2, || {
            applied.push(g2);
            Ok(())
        })
        .unwrap();
        assert_eq!(applied, vec![g2]);
    }
}
