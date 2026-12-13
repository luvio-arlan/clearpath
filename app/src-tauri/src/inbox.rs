use crate::models::{HandoffPayload, NodeConfig};
use crate::storage;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::AsyncReadExt;

static LEGACY_DIR_READY: AtomicBool = AtomicBool::new(false);

const MAX_HANDOFF_BYTES: u64 = 64 * 1024;
const PARSE_GRACE: Duration = Duration::from_secs(20);
const MAX_DRAIN_PER_TICK: usize = 16;

#[derive(Default)]
pub struct InboxDrain {
    pub imported: Vec<NodeConfig>,
    pub rejected: Vec<String>,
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
    let Ok(mut entries) = tokio::fs::read_dir(dir).await else {
        return;
    };

    let mut processed = 0usize;
    while processed < MAX_DRAIN_PER_TICK {
        let Ok(Some(entry)) = entries.next_entry().await else {
            break;
        };
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if let Some(stem) = name.split_once(".json.claiming-").map(|(s, _)| s) {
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
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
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

pub async fn drain_inbox_async() -> InboxDrain {
    let mut out = InboxDrain::default();
    let primary = storage::inbox_dir();
    drain_dir(&primary, &mut out).await;

    let legacy = storage::legacy_inbox_dir();
    if !tokio::fs::try_exists(&legacy).await.unwrap_or(false) {
        LEGACY_DIR_READY.store(false, Ordering::Relaxed);
        return out;
    }
    if !LEGACY_DIR_READY.load(Ordering::Relaxed) {
        let dir = legacy.clone();
        let secured = tokio::task::spawn_blocking(move || {
            crate::platform::fs_sec::ensure_dir_restricted(&dir)
        })
        .await;
        if !matches!(secured, Ok(Ok(()))) {
            return out;
        }
        LEGACY_DIR_READY.store(true, Ordering::Relaxed);
    }
    drain_dir(&legacy, &mut out).await;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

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
