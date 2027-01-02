use crate::models::{HandoffPayload, NodeConfig};
use crate::platform::inbox_events::InboxEvents;
use crate::storage;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};
use tokio::io::AsyncReadExt;

static LEGACY_DIR_READY: AtomicBool = AtomicBool::new(false);

const MAX_HANDOFF_BYTES: u64 = 64 * 1024;
const PARSE_GRACE: Duration = Duration::from_secs(20);
const MAX_DRAIN_PER_TICK: usize = 16;

#[derive(Default)]
pub struct InboxDrain {
    pub imported: Vec<NodeConfig>,
    pub rejected: Vec<String>,
    retry: bool,
}

const RESCAN_INTERVAL: Duration = Duration::from_secs(30);
type InboxTimes = [Option<SystemTime>; 2];

#[derive(Default)]
pub(crate) struct InboxWatch {
    last_scan: Option<(InboxTimes, Instant)>,
    events: Option<InboxEvents>,
}

impl InboxWatch {
    fn due(&mut self, times: Option<InboxTimes>, now: Instant) -> bool {
        if self.last_scan.is_some_and(|(old, at)| {
            Some(old) == times && now.duration_since(at) < RESCAN_INTERVAL
        }) {
            return false;
        }
        self.last_scan = times.map(|t| (t, now));
        true
    }

    pub(crate) async fn changed(&mut self) -> bool {
        let (events, times) = tokio::task::spawn_blocking(|| {
            // 先注册再取目录时间，避免新文件在检查与订阅的间隙被漏掉。
            let events = InboxEvents::arm(&storage::inbox_dir(), &storage::legacy_inbox_dir());
            (events.ok(), storage::inbox_mtimes().ok())
        }).await.unwrap_or_default();
        self.events = events;
        self.due(times, Instant::now())
    }

    pub(crate) async fn wait_for_change(&mut self) {
        // 仅在没有待重试文件且监听可用时休眠，否则保留原有的一秒检查。
        if let (Some((_, at)), Some(events)) = (self.last_scan, self.events.take()) {
            let _ = tokio::time::timeout(RESCAN_INTERVAL.saturating_sub(at.elapsed()), events.wait()).await;
        }
    }
}

async fn shred_file_async(path: &Path) {
    if let Ok(meta) = tokio::fs::symlink_metadata(path).await {
        if meta.file_type().is_file() {
            let len = meta.len() as usize;
            if len > 0 && len as u64 <= MAX_HANDOFF_BYTES {
                let _ = tokio::fs::write(path, vec![0u8; len]).await;
            }
        }
    }
    let _ = tokio::fs::remove_file(path).await;
}

/// 还没读完的投递文件放回原名，下一轮再试；放不回时留在 `.claiming-*`，由启动清理兜底，但要留下记录。
async fn release_claim(claimed: &Path, original: &Path) {
    if let Err(e) = tokio::fs::rename(claimed, original).await {
        crate::storage::log::record("warn", &format!("inbox release {}: {e}", claimed.display()));
    }
}

async fn quarantine(claimed: &Path, original: &Path, reason: &str, out: &mut InboxDrain) {
    let mut target = original.with_extension("json.invalid");
    if tokio::fs::try_exists(&target).await.unwrap_or(false) {
        target = original.with_extension(format!("{}.json.invalid", uuid::Uuid::new_v4()));
    }
    if tokio::fs::rename(claimed, &target).await.is_ok() {
        let name = target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        out.rejected.push(format!("{name}（{reason}）"));
    }
}

async fn drain_dir(dir: &Path, out: &mut InboxDrain) {
    let mut entries = match tokio::fs::read_dir(dir).await {
        Ok(entries) => entries,
        Err(err) => {
            out.retry |= err.kind() != std::io::ErrorKind::NotFound;
            return;
        }
    };

    let mut processed = 0usize;
    while processed < MAX_DRAIN_PER_TICK {
        let entry = match entries.next_entry().await {
            Ok(Some(entry)) => entry,
            Ok(None) => break,
            Err(_) => {
                out.retry = true;
                break;
            }
        };
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if let Some(stem) = name.split_once(".json.claiming-").map(|(s, _)| s) {
                out.retry = true;
                let stale = tokio::fs::symlink_metadata(&path)
                    .await
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age >= PARSE_GRACE * 3);
                if stale {
                    let restored = path.with_file_name(format!("{stem}.json"));
                    if tokio::fs::rename(&path, &restored).await.is_err() {
                        shred_file_async(&path).await;
                    }
                }
                continue;
            }
        }
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = tokio::fs::symlink_metadata(&path).await else {
            out.retry = true;
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        // 文件内容的继续写入未必会更新目录时间。候选项清空前保持原有每秒重试。
        out.retry = true;
        processed += 1;
        let settled = meta
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|age| age >= PARSE_GRACE);

        let claimed = path.with_extension(format!("json.claiming-{}", uuid::Uuid::new_v4()));
        if tokio::fs::rename(&path, &claimed).await.is_err() {
            continue;
        }
        let Ok(claimed_meta) = tokio::fs::symlink_metadata(&claimed).await else {
            continue;
        };
        if !claimed_meta.file_type().is_file() {
            let _ = tokio::fs::remove_file(&claimed).await;
            continue;
        }
        if claimed_meta.len() > MAX_HANDOFF_BYTES {
            quarantine(&claimed, &path, "文件过大", out).await;
            continue;
        }
        let mut raw = Vec::new();
        let read = async {
            let file = tokio::fs::File::open(&claimed).await?;
            file.take(MAX_HANDOFF_BYTES + 1).read_to_end(&mut raw).await
        }
        .await;
        match read {
            Ok(n) if n as u64 > MAX_HANDOFF_BYTES => {
                quarantine(&claimed, &path, "文件过大", out).await;
                continue;
            }
            Ok(_) => (),
            Err(_) if settled => {
                quarantine(&claimed, &path, "文件无法读取", out).await;
                continue;
            }
            Err(_) => {
                release_claim(&claimed, &path).await;
                continue;
            }
        };
        let payload = match serde_json::from_slice::<HandoffPayload>(&raw) {
            Ok(p) => p,
            Err(_) if settled => {
                quarantine(&claimed, &path, "JSON 格式错误", out).await;
                continue;
            }
            Err(_) => {
                release_claim(&claimed, &path).await;
                continue;
            }
        };
        match tokio::task::spawn_blocking(move || storage::upsert_from_handoff(payload)).await {
            Ok(Ok((node, _))) => {
                shred_file_async(&claimed).await;
                out.imported.push(node);
            }
            Ok(Err(_)) => quarantine(&claimed, &path, "导入失败，请检查字段及存储状态", out).await,
            Err(_) if settled => quarantine(&claimed, &path, "导入任务异常中止", out).await,
            Err(_) => {
                release_claim(&claimed, &path).await;
            }
        }
    }
}

pub(crate) async fn drain_inbox_async(watch: &mut InboxWatch) -> InboxDrain {
    let mut out = InboxDrain::default();
    let primary = storage::inbox_dir();
    drain_dir(&primary, &mut out).await;
    drain_legacy(&mut out).await;
    if out.retry {
        watch.last_scan = None;
    }
    out
}

async fn drain_legacy(out: &mut InboxDrain) {
    let legacy = storage::legacy_inbox_dir();
    let exists = tokio::fs::try_exists(&legacy).await;
    if !matches!(exists, Ok(true)) {
        out.retry |= exists.is_err();
        LEGACY_DIR_READY.store(false, Ordering::Relaxed);
        return;
    }
    if !LEGACY_DIR_READY.load(Ordering::Relaxed) {
        let dir = legacy.clone();
        let secured = tokio::task::spawn_blocking(move || {
            crate::platform::fs_sec::ensure_dir_restricted(&dir)
        })
        .await;
        if !matches!(secured, Ok(Ok(()))) {
            out.retry = true;
            return;
        }
        LEGACY_DIR_READY.store(true, Ordering::Relaxed);
    }
    drain_dir(&legacy, out).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_inbox_skips_enumeration_but_rescans_on_change_error_and_timeout() {
        let now = Instant::now();
        let mut watch = InboxWatch::default();
        let primary = Some(SystemTime::UNIX_EPOCH);
        assert!(watch.due(Some([primary, None]), now));
        for i in 1..30 {
            assert!(!watch.due(Some([primary, None]), now + Duration::from_secs(i)));
        }
        let later = now + RESCAN_INTERVAL;
        assert!(watch.due(Some([primary, None]), later));
        assert!(watch.due(Some([primary, primary]), later));
        assert!(watch.due(Some([None, primary]), later));
        assert!(watch.due(None, later));
        assert!(watch.due(None, later));
        assert!(watch.due(Some([None, primary]), later));
    }

    #[tokio::test]
    #[cfg(target_os = "macos")]
    async fn incomplete_or_unwatched_inbox_never_waits_for_a_directory_event() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        tokio::fs::create_dir(&dir).await.unwrap();
        let mut watch = InboxWatch {
            last_scan: None,
            events: Some(InboxEvents::arm(&dir, &dir).unwrap()),
        };
        let quick = Duration::from_millis(100);
        tokio::time::timeout(quick, watch.wait_for_change()).await.unwrap();
        assert!(watch.due(Some([None, None]), Instant::now()));
        tokio::time::timeout(quick, watch.wait_for_change()).await.unwrap();
        watch.events = Some(InboxEvents::arm(&dir, &dir).unwrap());
        assert!(tokio::time::timeout(quick, watch.wait_for_change()).await.is_err());
        tokio::fs::remove_dir(&dir).await.unwrap();
    }

    #[tokio::test]
    async fn incomplete_handoff_and_orphan_claim_keep_one_second_retries() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        tokio::fs::create_dir(&dir).await.unwrap();
        for file in ["node.json", "node.json.claiming-test"] {
            let path = dir.join(file);
            tokio::fs::write(&path, b"{").await.unwrap();
            let mut batch = InboxDrain::default();
            drain_dir(&dir, &mut batch).await;
            assert!(batch.retry);
            assert!(batch.imported.is_empty() && batch.rejected.is_empty());
            tokio::fs::remove_file(&path).await.unwrap();
        }
        let mut empty = InboxDrain::default();
        drain_dir(&dir, &mut empty).await;
        assert!(!empty.retry);
        tokio::fs::remove_dir(&dir).await.unwrap();
    }

    #[tokio::test]
    async fn oversized_repeat_handoff_preserves_previous_quarantine() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        tokio::fs::create_dir(&dir).await.unwrap();
        let previous = dir.join("node.json.invalid");
        tokio::fs::write(&previous, b"previous").await.unwrap();
        tokio::fs::write(
            dir.join("node.json"),
            vec![0; MAX_HANDOFF_BYTES as usize + 1],
        )
        .await
        .unwrap();
        let mut out = InboxDrain::default();
        drain_dir(&dir, &mut out).await;
        assert_eq!(out.rejected.len(), 1);
        assert_eq!(tokio::fs::read(previous).await.unwrap(), b"previous");
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }
}
