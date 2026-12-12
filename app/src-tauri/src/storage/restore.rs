use super::*;
use crate::platform::fs_sec::ensure_dir_restricted;
use serde::{Deserialize, Serialize};
use std::io;

const STAGE: &str = ".restore-stage";
const PENDING: &str = ".restore-pending";

#[derive(Serialize, Deserialize)]
pub(super) enum Target {
    Config,
    Nodes,
    Subscriptions,
    Profile(String),
}

impl Target {
    fn path(&self) -> Result<PathBuf, String> {
        match self {
            Self::Config => Ok(custom_config_file()),
            Self::Nodes => Ok(nodes_file()),
            Self::Subscriptions => Ok(subscriptions_file()),
            Self::Profile(id) => profile_raw_path(id),
        }
    }
}

fn io_err(err: io::Error) -> String {
    format!("恢复文件操作失败：{err}")
}

fn sync_dir(_dir: &Path) -> Result<(), String> {
    #[cfg(unix)]
    fs::File::open(_dir)
        .and_then(|f| f.sync_all())
        .map_err(io_err)?;
    Ok(())
}

pub(super) fn ensure_ready() -> Result<(), String> {
    if config_dir().join(PENDING).try_exists().map_err(io_err)? {
        return Err("上次恢复未完成，请重启应用以回滚".into());
    }
    Ok(())
}

fn clean_stage() -> Result<(), String> {
    let stage = config_dir().join(STAGE);
    if stage.try_exists().map_err(io_err)? {
        fs::remove_dir_all(stage).map_err(io_err)?;
    }
    Ok(())
}

// 发布待回滚目录后才替换目标。提交和回滚都用一次目录重命名结束，清理可在下次启动继续。
fn finish() -> Result<(), String> {
    sync_dir(&profiles_dir())?;
    sync_dir(&config_dir())?;
    fs::rename(config_dir().join(PENDING), config_dir().join(STAGE)).map_err(io_err)?;
    invalidate_subscriptions();
    let _ = sync_dir(&config_dir());
    let _ = clean_stage();
    Ok(())
}

pub(super) fn recover() -> Result<(), String> {
    clean_stage()?;
    let pending = config_dir().join(PENDING);
    if !pending.try_exists().map_err(io_err)? {
        return Ok(());
    }
    ensure_dir_restricted(&pending)?;
    ensure_dir_restricted(&profiles_dir())?;
    let raw = fs::read(pending.join("journal")).map_err(io_err)?;
    let entries: Vec<(Target, bool)> =
        serde_json::from_slice(&raw).map_err(|_| "恢复日志损坏，已停止写入")?;
    for (index, (target, existed)) in entries.iter().enumerate().rev() {
        let dest = target.path()?;
        let old = pending.join(format!("{index}.old"));
        if *existed {
            if old.try_exists().map_err(io_err)? {
                fs::rename(old, dest).map_err(io_err)?;
            }
        } else if !pending
            .join(format!("{index}.new"))
            .try_exists()
            .map_err(io_err)?
        {
            match fs::remove_file(dest) {
                Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(io_err(err)),
                _ => {}
            }
        }
    }
    finish()
}

fn prepare(files: &[(Target, Vec<u8>)]) -> Result<(), String> {
    ensure_dir_restricted(&profiles_dir())?;
    let stage = config_dir().join(STAGE);
    ensure_dir_restricted(&stage)?;
    let mut journal = Vec::new();
    for (index, (target, data)) in files.iter().enumerate() {
        let path = target.path()?;
        let existed = match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => {
                let old = stage.join(format!("{index}.old"));
                fs::hard_link(&path, old).map_err(io_err)?;
                true
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            _ => return Err("恢复目标不是可读的普通文件".into()),
        };
        let new = stage.join(format!("{index}.new"));
        write_atomic_file(&new, data, true)?;
        if fs::read(&new).map_err(io_err)? != *data {
            return Err("恢复暂存文件校验失败".into());
        }
        journal.push((target, existed));
    }
    let json = serde_json::to_vec(&journal).map_err(|e| e.to_string())?;
    write_atomic_file(&stage.join("journal"), &json, true)?;
    sync_dir(&stage)?;
    fs::rename(stage, config_dir().join(PENDING)).map_err(io_err)?;
    sync_dir(&config_dir())
}

fn publish(files: &[(Target, Vec<u8>)]) -> Result<(), String> {
    for (index, (target, _)) in files.iter().enumerate() {
        let src = config_dir().join(PENDING).join(format!("{index}.new"));
        fs::rename(src, target.path()?).map_err(io_err)?;
    }
    finish()
}

pub(super) fn commit(files: Vec<(Target, Vec<u8>)>) -> Result<(), String> {
    ensure_ready()?;
    clean_stage()?;
    if let Err(error) = prepare(&files).and_then(|()| publish(&files)) {
        recover()
            .map_err(|_| "恢复中断，回滚未完成，请检查磁盘空间和权限后重启应用".to_string())?;
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_rolls_back_replacements_and_removes_new_files_even_after_interrupted_rollback() {
        isolated_storage(|| {
            ensure_dirs().unwrap();
            fs::write(custom_config_file(), b"original").unwrap();
            let files = vec![
                (Target::Config, b"changed".to_vec()),
                (Target::Profile("new".into()), b"new".to_vec()),
                (Target::Nodes, b"[]".to_vec()),
            ];
            prepare(&files).unwrap();
            assert!(ensure_ready().is_err());
            let pending = config_dir().join(PENDING);
            fs::remove_file(pending.join("2.new")).unwrap();
            assert!(publish(&files).is_err());
            assert_eq!(fs::read(custom_config_file()).unwrap(), b"changed");
            let raw = profile_raw_path("new").unwrap();
            assert!(raw.is_file());
            fs::remove_file(raw.clone()).unwrap();
            recover().unwrap();
            assert_eq!(fs::read(custom_config_file()).unwrap(), b"original");
            assert!(!raw.exists());
            assert!(!nodes_file().exists());
            ensure_ready().unwrap();
            recover().unwrap();
        });
    }

    #[test]
    fn failed_staging_leaves_earlier_files_intact() {
        isolated_storage(|| {
            ensure_dirs().unwrap();
            fs::write(custom_config_file(), b"old").unwrap();
            fs::create_dir(nodes_file()).unwrap();
            assert!(commit(vec![
                (Target::Config, b"new".to_vec()),
                (Target::Nodes, vec![])
            ])
            .is_err());
            assert_eq!(fs::read(custom_config_file()).unwrap(), b"old");
            assert!(!config_dir().join(STAGE).exists());
        });
    }
}
