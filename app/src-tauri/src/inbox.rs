use crate::models::{HandoffPayload, NodeConfig};
use crate::storage;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::AsyncReadExt;

static LEGACY_DIR_READY: AtomicBool = AtomicBool::new(false);

const MAX_HANDOFF_BYTES: u64 = 64 * 1024;
/// Grace period for writers that do not stage atomically before an unparsable file is quarantined.
const PARSE_GRACE: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct InboxDrain {
    pub imported: Vec<NodeConfig>,
    pub rejected: Vec<String>,
}

/// Overwrites file bytes with zeros before deleting so credentials do not linger in the inbox.
/// (Best effort: copy-on-write filesystems such as APFS may retain old blocks until reuse.)
async fn shred_file_async(path: &Path) {
    if let Ok(meta) = tokio::fs::metadata(path).await {
        let len = meta.len() as usize;
        if len > 0 && len as u64 <= MAX_HANDOFF_BYTES {
            let _ = tokio::fs::write(path, vec![0u8; len]).await;
        }
    }
    let _ = tokio::fs::remove_file(path).await;
}

async fn quarantine(path: &Path, reason: &str, out: &mut InboxDrain) {
    let mut target = path.with_extension("json.invalid");
    if tokio::fs::try_exists(&target).await.unwrap_or(false) {
        target = path.with_extension(format!("{}.json.invalid", uuid::Uuid::new_v4()));
    }
    if tokio::fs::rename(path, &target).await.is_ok() {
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

    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = tokio::fs::symlink_metadata(&path).await else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_HANDOFF_BYTES {
            quarantine(&path, "文件过大", out).await;
            continue;
        }
        let settled = meta
            .modified()
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|age| age >= PARSE_GRACE);
        let mut raw = Vec::new();
        let read = async {
            let file = tokio::fs::File::open(&path).await?;
            file.take(MAX_HANDOFF_BYTES + 1).read_to_end(&mut raw).await
        }
        .await;
        match read {
            Ok(n) if n as u64 > MAX_HANDOFF_BYTES => {
                quarantine(&path, "文件过大", out).await;
                continue;
            }
            Ok(_) => (),
            Err(_) if settled => {
                quarantine(&path, "文件无法读取", out).await;
                continue;
            }
            Err(_) => continue,
        };
        let payload = match serde_json::from_slice::<HandoffPayload>(&raw) {
            Ok(p) => p,
            Err(_) if settled => {
                quarantine(&path, "JSON 格式错误", out).await;
                continue;
            }
            Err(_) => continue, // possibly still being written by a non-atomic writer
        };
        match tokio::task::spawn_blocking(move || storage::upsert_from_handoff(payload)).await {
            Ok(Ok((node, _))) => {
                shred_file_async(&path).await;
                out.imported.push(node);
            }
            Ok(Err(_)) => quarantine(&path, "导入失败，请检查字段及存储状态", out).await,
            Err(_) if settled => quarantine(&path, "导入任务异常中止", out).await,
            Err(_) => {}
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
