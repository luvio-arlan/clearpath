use super::{compose, CustomConfig};
use crate::engine::commands::{apply_candidate_locked, reload_if_running_locked};
use crate::{state::CockpitState, storage};
use std::sync::Arc;
use tauri::AppHandle;

// Arrays are edited as one field. Never silently combine competing edits to ordered rules.
fn merge_changes(base: &CustomConfig, draft: &CustomConfig, current: &CustomConfig) -> Result<CustomConfig, String> {
    let as_object = |cfg: &CustomConfig| {
        serde_json::to_value(cfg).ok().and_then(|v| v.as_object().cloned()).ok_or("无法读取配置字段")
    };
    let base = as_object(base)?;
    let mut merged = as_object(current)?;
    let mut conflicts = Vec::new();
    for (key, value) in as_object(draft)? {
        if base.get(&key) == Some(&value) || merged.get(&key) == Some(&value) {
            continue;
        }
        if merged.get(&key) != base.get(&key) {
            conflicts.push(key);
        } else {
            merged.insert(key, value);
        }
    }
    if !conflicts.is_empty() {
        return Err(format!("配置已被其他操作修改（{}），已保留草稿，请核对后重新编辑", conflicts.join("、")));
    }
    serde_json::from_value(merged.into()).map_err(|_| "配置合并失败".into())
}

fn check_config(cfg: &CustomConfig) -> Result<(), String> {
    let mut issues = compose::validate_custom_config(cfg, 1);
    compose::merge::apply_extra_yaml("{}", &cfg.extra_yaml, &mut issues);
    if let Some(issue) = issues.into_iter().find(|i| i.severity == "error") {
        return Err(issue.message);
    }
    Ok(())
}

pub(super) async fn commit(
    app: AppHandle,
    state: Arc<CockpitState>,
    base: CustomConfig,
    draft: CustomConfig,
) -> Result<CustomConfig, String> {
    let _op = state.engine.op_lock.lock().await;
    let (before, saved) = tokio::task::spawn_blocking(move || {
        let current = storage::try_load_custom_config()?;
        let mut next = merge_changes(&base, &draft, &current)?;
        next.normalize();
        check_config(&next)?;
        Ok::<_, String>((current, next))
    }).await.map_err(|_| "配置写入任务异常")??;
    let result = match apply_candidate_locked(&app, &state, saved.clone()).await {
        Ok(()) => {
            let next = saved.clone();
            tokio::task::spawn_blocking(move || storage::save_custom_config_checked(&next, &before))
                .await.map_err(|_| "保存配置任务异常".to_string()).and_then(|r| r)
        }
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        if reload_if_running_locked(&app, &state).await.is_err() {
            return Err(format!("已恢复配置文件，内核运行状态需检查。{error}"));
        }
        return Err(format!("配置未生效，已恢复上次配置。{error}"));
    }
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_updates_merge_disjoint_fields_and_reject_divergence() {
        let base = CustomConfig::default();
        let mut agent = base.clone();
        agent.mixed_port += 1;
        let mut editor = base.clone();
        editor.block_quic = !base.block_quic;
        let merged = merge_changes(&base, &editor, &agent).unwrap();
        assert_eq!(merged.mixed_port, agent.mixed_port);
        assert_eq!(merged.block_quic, editor.block_quic);
        editor.mixed_port += 2;
        assert!(merge_changes(&base, &editor, &agent).unwrap_err().contains("mixedPort"));
        assert_eq!(merge_changes(&base, &agent, &agent).unwrap(), agent);
    }

    #[test]
    fn invalid_config_rejected_before_writing_even_when_stopped() {
        let mut cfg = CustomConfig::default();
        assert!(check_config(&cfg).is_ok());
        cfg.custom_rules.push("incomplete".into());
        assert!(check_config(&cfg).is_err());
        cfg.custom_rules.clear();
        cfg.extra_yaml = "[".into();
        assert!(check_config(&cfg).is_err());
    }
}
