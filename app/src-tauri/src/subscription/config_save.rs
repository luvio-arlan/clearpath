use super::models::{
    MAX_BYPASS_ENTRIES, MAX_CHAINS, MAX_CUSTOM_RULES, MAX_DNS_SERVERS, MAX_ENTRY_DNS, MAX_EXTRA_YAML_BYTES, MAX_FAKE_IP_FILTERS,
};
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

impl CustomConfig {
    // Check the raw draft before normalization can drop rows or split a YAML document.
    pub(crate) fn check_limits(&self) -> Result<(), String> {
        for (field, count, limit) in [
            ("自定义规则", self.custom_rules.len(), MAX_CUSTOM_RULES),
            ("国内 DNS", self.direct_dns.len(), MAX_DNS_SERVERS),
            ("代理 DNS", self.proxy_dns.len(), MAX_DNS_SERVERS),
            ("直连白名单", self.bypass.len(), MAX_BYPASS_ENTRIES),
            ("Fake-IP 白名单", self.fake_ip_filter.len(), MAX_FAKE_IP_FILTERS),
            ("链式落地", self.chains.len(), MAX_CHAINS),
        ] {
            if count > limit {
                return Err(format!("{field}最多 {limit} 条，当前 {count} 条"));
            }
        }
        if self.extra_yaml.len() > MAX_EXTRA_YAML_BYTES {
            return Err(format!("附加 YAML 最多 {MAX_EXTRA_YAML_BYTES} 字节，当前 {} 字节", self.extra_yaml.len()));
        }
        for entry in &self.bypass {
            if entry.dns.len() > MAX_ENTRY_DNS {
                return Err(format!("每条直连规则最多指定 {MAX_ENTRY_DNS} 个 DNS"));
            }
            if entry.dns.iter().any(|s| !compose::valid_dns_entry(s)) {
                return Err("直连规则中的指定 DNS 格式无效".into());
            }
        }
        Ok(())
    }

    pub(crate) fn normalize_checked(&mut self) -> Result<(), String> {
        self.check_limits()?;
        self.normalize();
        Ok(())
    }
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
        next.normalize_checked()?;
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
    fn size_limits_are_inclusive_and_never_drop_invalid_resolvers() {
        use crate::subscription::models::{BypassEntry, ProxyChain};
        let entry = BypassEntry {
            kind: "domain".into(), value: "test.invalid".into(), enabled: true, note: String::new(),
            dns: vec!["system".into(); MAX_ENTRY_DNS],
        };
        let chain = ProxyChain { relay: "one".into(), landing: "two".into(), enabled: true };
        let at_limit = CustomConfig {
            custom_rules: vec![String::new(); MAX_CUSTOM_RULES],
            direct_dns: vec!["system".into(); MAX_DNS_SERVERS],
            proxy_dns: vec!["system".into(); MAX_DNS_SERVERS],
            bypass: vec![entry.clone(); MAX_BYPASS_ENTRIES],
            fake_ip_filter: vec![String::new(); MAX_FAKE_IP_FILTERS],
            chains: vec![chain.clone(); MAX_CHAINS],
            extra_yaml: format!("{}澄", "#".repeat(MAX_EXTRA_YAML_BYTES - 3)),
            ..CustomConfig::default()
        };
        at_limit.check_limits().unwrap();
        macro_rules! refuse {
            ($field:ident, $item:expr) => {{
                let mut draft = at_limit.clone();
                draft.$field.push($item);
                let before = draft.clone();
                assert!(draft.normalize_checked().is_err());
                assert_eq!(draft, before);
            }};
        }
        refuse!(custom_rules, String::new());
        refuse!(direct_dns, "system".into());
        refuse!(proxy_dns, "system".into());
        refuse!(extra_yaml, '径');
        refuse!(chains, chain);
        refuse!(bypass, entry);
        refuse!(fake_ip_filter, String::new());
        let mut draft = at_limit;
        draft.bypass[0].dns.push("system".into());
        assert!(draft.normalize_checked().is_err());
        draft.bypass[0].dns = vec!["invalid".into()];
        assert!(draft.normalize_checked().is_err());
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
