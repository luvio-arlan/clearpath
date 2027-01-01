pub mod bypass;
pub mod chain_pool;
pub mod compose;
pub(crate) mod config_save;
mod fetch;
mod formats;
mod headers;
pub mod live;
pub mod models;
pub mod parser;
mod plain;
mod preview_cache;
pub mod reality_pq;
mod refresh;
pub mod uri;

use fetch::{fetch_subscription_url, fetch_subscription_userinfo};
pub(crate) use fetch::MAX_SUB_BODY_BYTES;
use headers::default_name_from_url;
pub use headers::mask_url;
use models::{
    effective_user_info, learn_ratio_milli, BatchImportNodesRequest, BatchImportNodesResult, ComposedConfigResult,
    CustomConfig, ExportClashConfigRequest, ImportSubscriptionRequest, MihomoApplyResult,
    StoredSubscriptionMeta, SubscriptionProfile, SubscriptionQuotaOverride, SubscriptionUserInfo,
    UpdateSubscriptionQuotaRequest, MAX_QUOTA_BYTES,
};
use parser::parse_saved_profile;
use std::collections::HashSet;
use std::sync::Arc;

fn build_profile_dto(
    meta: StoredSubscriptionMeta,
    existing_hosts: &HashSet<String>,
) -> SubscriptionProfile {
    let preview = crate::storage::load_profile_revision(&meta.id, &meta.updated_at)
        .and_then(|(_, raw)| preview_cache::nodes(&raw, existing_hosts));
    let (nodes, notice) = match preview {
        Ok(value) => value,
        Err(_) => (Vec::new(), Some("无法读取此版本的线路，请刷新订阅或重新导入".into())),
    };
    let last_error = match (notice, meta.last_error) {
        (Some(notice), Some(err)) => Some(format!("{notice}。{err}")),
        (notice, err) => notice.or(err),
    };
    let has_url = meta.url.as_deref().is_some_and(|u| !u.trim().is_empty());
    let url_preview = meta.url.as_deref().map(mask_url);
    let user_info = effective_user_info(meta.user_info.as_ref(), meta.quota_override.as_ref());
    SubscriptionProfile {
        id: meta.id,
        name: meta.name,
        source_type: meta.source_type,
        has_url,
        url_preview,
        format: meta.format,
        node_count: nodes.len(),
        rule_count: meta.rule_count,
        group_count: meta.group_count,
        user_info,
        raw_user_info: meta.user_info,
        quota_override: meta.quota_override,
        updated_at: meta.updated_at,
        update_interval_hours: meta.update_interval_hours,
        last_error,
        nodes,
    }
}

pub mod commands {
    use super::*;
    use crate::local_probe;
    use crate::models::HandoffPayload;
    use crate::panel_tunnel;
    use crate::poller;
    use crate::state::CockpitState;
    use crate::storage;
    use crate::xui;
    use tauri::{AppHandle, Emitter, State};
    use uuid::Uuid;

    async fn fleet_hosts(state: &CockpitState) -> HashSet<String> {
        state
            .nodes
            .read()
            .await
            .iter()
            .map(|n| n.host.clone())
            .collect()
    }

    #[tauri::command]
    pub async fn list_subscriptions(
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<Vec<SubscriptionProfile>, String> {
        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || {
            Ok(storage::try_load_subscriptions_meta()?
                .into_iter()
                .map(|meta| build_profile_dto(meta, &hosts))
                .collect())
        })
        .await
        .map_err(|e| format!("读取订阅列表失败: {e}"))?
    }

    #[tauri::command]
    pub async fn import_subscription(
        request: ImportSubscriptionRequest,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<SubscriptionProfile, String> {
        let url_opt = request
            .url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let raw_opt = request
            .raw_content
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);

        let (source_type, stored_url, raw_text, user_info, update_interval_hours, remote_title) =
            if let Some(url) = url_opt {
                let valid_url = crate::validate::http_url(&url, "subscriptionUrl")?;
                let fetched = fetch_subscription_url(&valid_url).await?;
                (
                    "url".to_string(),
                    Some(valid_url),
                    fetched.raw_text,
                    fetched.user_info,
                    fetched.update_interval_hours,
                    fetched.remote_title,
                )
            } else if let Some(raw) = raw_opt {
                if raw.len() > MAX_SUB_BODY_BYTES {
                    return Err("配置内容超过 4 MiB 安全上限".to_string());
                }
                ("manual".to_string(), None, raw, None, None, None)
            } else {
                return Err("请填写订阅链接，或粘贴/选择本地配置文件".to_string());
            };

        let (raw_text, parsed) = preview_cache::parse_input(raw_text).await?;
        let id = match request.profile_id.as_deref() {
            Some(pid) if !pid.trim().is_empty() => storage::validate_profile_id(pid)?.to_string(),
            _ => Uuid::new_v4().to_string(),
        };
        let clean_name = request
            .name
            .as_deref()
            .map(crate::validate::label)
            .filter(|s| !s.is_empty())
            .or(remote_title)
            .unwrap_or_else(|| {
                stored_url
                    .as_deref()
                    .map(default_name_from_url)
                    .unwrap_or_else(|| format!("{} 配置", parsed.format.to_uppercase()))
            });

        let meta = StoredSubscriptionMeta {
            id: id.clone(),
            name: clean_name,
            source_type,
            url: stored_url,
            format: parsed.format,
            node_count: parsed.proxies.len(),
            rule_count: parsed.rule_count,
            group_count: parsed.group_count,
            user_info,
            quota_override: None,
            updated_at: crate::clock::now_rfc3339(),
            update_interval_hours,
            last_error: None,
        };
        let meta_clone = meta.clone();
        tokio::task::spawn_blocking(move || storage::upsert_subscription_record(meta_clone, &raw_text))
            .await
            .map_err(|e| format!("保存订阅失败: {e}"))??;

        state.poll_wake.notify_one();
        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || build_profile_dto(meta, &hosts))
            .await
            .map_err(|e| format!("构建订阅预览失败: {e}"))
    }

    async fn record_error(prev: StoredSubscriptionMeta, err: &str) {
        let err = err.to_string();
        let _ = tokio::task::spawn_blocking(move || storage::update_subscription_error(&prev, err)).await;
    }

    async fn refresh_profile(
        app: &AppHandle,
        state: &Arc<CockpitState>,
        pid: &str,
    ) -> Result<StoredSubscriptionMeta, String> {
        let existing = tokio::task::spawn_blocking({
            let pid = pid.to_string();
            move || storage::try_load_subscriptions_meta().map(|list| list.into_iter().find(|m| m.id == pid))
        })
        .await
        .map_err(|e| format!("读取订阅失败: {e}"))??
        .ok_or_else(|| "未找到目标订阅".to_string())?;
        let Some(url) = existing.url.clone().filter(|u| !u.trim().is_empty()) else {
            return Err("本地导入的配置不包含远程订阅链接，请重新粘贴或导入文件更新".to_string());
        };
        let fetched = async {
            let mut f = fetch_subscription_url(&url).await?;
            let (raw, parsed) = preview_cache::parse_input(f.raw_text).await?;
            f.raw_text = raw;
            Ok::<_, String>((f, parsed))
        }.await;
        let (fetched, parsed) = match fetched {
            Ok(ok) => ok,
            Err(err) => {
                record_error(existing, &err).await;
                return Err(err);
            }
        };
        let upgraded_name = if existing.name == default_name_from_url(&url) {
            fetched.remote_title.unwrap_or_else(|| existing.name.clone())
        } else {
            existing.name.clone()
        };
        let to_store = StoredSubscriptionMeta {
            name: upgraded_name,
            format: parsed.format,
            node_count: parsed.proxies.len(),
            rule_count: parsed.rule_count,
            group_count: parsed.group_count,
            user_info: fetched.user_info,
            updated_at: crate::clock::now_rfc3339(),
            update_interval_hours: fetched.update_interval_hours.or(existing.update_interval_hours),
            last_error: None,
            ..existing.clone()
        };
        let raw_text = fetched.raw_text;
        let mut meta = tokio::task::spawn_blocking(move || storage::store_refresh(&existing, to_store, &raw_text))
            .await
            .map_err(|e| format!("更新订阅失败: {e}"))??;
        if state.engine.snapshot().await.profile_id.as_deref() == Some(pid) {
            let result = crate::engine::commands::reload_if_running(app, state).await;
            if let Some(warning) = refresh::record_activation_result(&mut meta, &result) {
                record_error(meta.clone(), &warning).await;
                match &result {
                    Err(detail) => storage::log::record("warn", &format!("{warning} ({detail})")),
                    Ok(_) => storage::log::record("warn", &warning),
                }
            }
        }
        state.poll_wake.notify_one();
        Ok(meta)
    }

    /// 正在使用且上报用量的订阅每轮只探测响应头，让侧栏用量跟上面板，而不必整份重拉。
    async fn probe_usage(meta: StoredSubscriptionMeta) -> bool {
        let Some(url) = meta.url.clone() else { return false };
        let fresh = match fetch_subscription_userinfo(&url).await {
            Ok(Some(info)) => info,
            Ok(None) => return false,
            Err(err) => {
                storage::log::record("warn", &format!("subscription usage probe failed: {err}"));
                return false;
            }
        };
        if meta.user_info.as_ref() == Some(&fresh) {
            return false;
        }
        tokio::task::spawn_blocking(move || storage::update_subscription_usage(&meta, fresh))
            .await
            .is_ok_and(|r| r.is_ok())
    }

    pub async fn refresh_due_subscriptions(app: &AppHandle, state: &Arc<CockpitState>) {
        let metas = tokio::task::spawn_blocking(storage::load_subscriptions_meta)
            .await
            .unwrap_or_default();
        let now = time::OffsetDateTime::now_utc();
        let active = state.engine.snapshot().await.profile_id;
        let mut attempted = false;
        for meta in metas {
            if refresh::is_refresh_due(&meta, now) {
                attempted = true;
                if let Err(err) = refresh_profile(app, state, &meta.id).await {
                    storage::log::record("warn", &format!("subscription auto-refresh failed: {err}"));
                }
            } else if refresh::wants_usage_probe(&meta, active.as_deref()) {
                attempted |= probe_usage(meta).await;
            }
        }
        if attempted {
            let _ = app.emit("cockpit://subscriptions-changed", ());
        }
    }

    #[tauri::command]
    pub async fn refresh_subscription(
        profile_id: String,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<SubscriptionProfile, String> {
        let pid = storage::validate_profile_id(&profile_id)?.to_string();
        let meta = refresh_profile(&app, state.inner(), &pid).await?;
        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || build_profile_dto(meta, &hosts))
            .await
            .map_err(|e| format!("构建订阅预览失败: {e}"))
    }

    #[tauri::command]
    pub async fn update_subscription_quota(
        request: UpdateSubscriptionQuotaRequest,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<SubscriptionProfile, String> {
        let pid = storage::validate_profile_id(&request.profile_id)?.to_string();
        if request.multiplier != 1 && request.multiplier != 2 {
            return Err("流量倍率仅支持 1×（单向）或 2×（双向）".to_string());
        }
        if request.total_bytes.is_some_and(|v| v > MAX_QUOTA_BYTES)
            || request.calibrated_used_bytes.is_some_and(|v| v > MAX_QUOTA_BYTES)
        {
            return Err("流量数值超出有效范围".to_string());
        }
        if request.expire.is_some_and(|v| v <= 0) {
            return Err("到期时间格式无效".to_string());
        }

        let updated = tokio::task::spawn_blocking(move || {
            storage::update_subscription_quota(&pid, |meta| {
                let prev = meta.quota_override.clone().unwrap_or_default();
                let raw_used = meta.user_info.as_ref().map_or(0, SubscriptionUserInfo::used_bytes);
                let (calibrated_used_bytes, calibrated_raw_baseline) = if request.recalibrate {
                    match request.calibrated_used_bytes {
                        Some(used) => (Some(used), Some(raw_used)),
                        None => (None, None),
                    }
                } else {
                    (prev.calibrated_used_bytes, prev.calibrated_raw_baseline)
                };
                let learned_ratio_milli = match (request.recalibrate, request.calibrated_used_bytes) {
                    (true, Some(used)) if request.auto_ratio => {
                        learn_ratio_milli(&prev, raw_used, used).or(prev.learned_ratio_milli)
                    }
                    _ => prev.learned_ratio_milli,
                };
                let mut next = SubscriptionQuotaOverride {
                    multiplier: request.multiplier,
                    total_bytes: request.total_bytes,
                    expire: request.expire,
                    calibrated_used_bytes,
                    calibrated_raw_baseline,
                    auto_ratio: request.auto_ratio,
                    learned_ratio_milli,
                };
                next.normalize();
                meta.quota_override = if next.is_empty() { None } else { Some(next) };
            })
        })
        .await
        .map_err(|e| format!("保存流量校准失败: {e}"))??;

        let _ = app.emit("cockpit://subscriptions-changed", ());
        state.poll_wake.notify_one();
        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || build_profile_dto(updated, &hosts))
            .await
            .map_err(|e| format!("构建订阅预览失败: {e}"))
    }

    #[tauri::command]
    pub async fn delete_subscription(
        profile_id: String,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<Vec<SubscriptionProfile>, String> {
        let pid = storage::validate_profile_id(&profile_id)?.to_string();
        let _op = state.engine.op_lock.try_lock().map_err(|_| "引擎忙，请稍后重试")?;
        let active = state.engine.refresh(&app).await;
        if active.phase.has_core() && active.profile_id.as_deref() == Some(pid.as_str()) {
            return Err("该订阅正在使用，请先切换订阅或停用代理".into());
        }
        let remaining = tokio::task::spawn_blocking({
            let pid = pid.clone();
            move || storage::remove_subscription_record(&pid)
        })
        .await
        .map_err(|e| format!("删除订阅失败: {e}"))??;

        if state.engine.snapshot().await.profile_id.as_deref() == Some(pid.as_str()) {
            state.engine.set_profile(&app, None, None).await;
            let mut settings = state.settings.write().await;
            if settings.engine_profile_id.as_deref() == Some(pid.as_str()) {
                settings.engine_profile_id = None;
                let snap = settings.clone();
                drop(settings);
                let gen = storage::SETTINGS_SAVE.bump();
                let _ = tokio::task::spawn_blocking(move || {
                    storage::SETTINGS_SAVE.save_if_latest(gen, || storage::save_settings(&snap))
                })
                .await;
            }
        }

        drop(_op);
        state.poll_wake.notify_one();
        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || {
            remaining
                .into_iter()
                .map(|meta| build_profile_dto(meta, &hosts))
                .collect()
        })
        .await
        .map_err(|e| format!("构建订阅列表失败: {e}"))
    }

    #[tauri::command]
    pub async fn import_subscription_nodes(
        request: BatchImportNodesRequest,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<BatchImportNodesResult, String> {
        let _change = state.node_change_lock.lock().await;
        let pid = storage::validate_profile_id(&request.profile_id)?.to_string();
        let indices = request.node_indices;
        if indices.is_empty() {
            return Err("请至少选择一个节点".to_string());
        }

        let outcome = tokio::task::spawn_blocking(move || {
            let (meta, raw) = storage::load_profile_revision(&pid, &request.updated_at)?;
            let parsed = parse_saved_profile(&raw)?;
            if indices.iter().any(|&i| i >= parsed.proxies.len()) {
                return Err("选择的节点已失效，请刷新后重新选择".into());
            }
            let selected: HashSet<usize> = indices.into_iter().collect();
            let payloads: Vec<HandoffPayload> = parsed
                .proxies
                .into_iter()
                .enumerate()
                .filter(|(idx, _)| selected.contains(idx))
                .map(|(_, proxy)| {
                    let is_clash = meta.format == "clash";
                    HandoffPayload {
                        name: Some(format!("{} {}", proxy.flag, proxy.city)),
                        flag: Some(proxy.flag),
                        city: Some(proxy.city),
                        isp_tag: Some(proxy.isp_tag),
                        host: proxy.server,
                        vless_port: Some(proxy.port),
                        panel_url: String::new(),
                        panel_username: None,
                        panel_password: None,
                        api_token: None,
                        sub_url: if !is_clash { meta.url.clone() } else { None },
                        mihomo_sub_url: if is_clash { meta.url.clone() } else { None },
                        ssh_port: None,
                        ssh_user: None,
                        ssh_key_path: None,
                        reality_target: None,
                        monthly_total_gb: None,
                        reset_day: None,
                        source: Some("subscription".to_string()),
                    }
                })
                .collect();
            storage::upsert_batch_from_handoffs(payloads)
        })
        .await
        .map_err(|e| format!("批量导入节点失败: {e}"))??;

        let storage::BatchUpsertOutcome {
            imported,
            updated,
            skipped,
            touched,
            nodes,
        } = outcome;

        for node in &touched {
            xui::evict_client(&node.id);
            local_probe::evict_node(&node.id, &node.host);
            panel_tunnel::forget(&node.id).await;
        }
        let had_active = state.active_node_id.read().await.is_some();
        let was_demo = state.settings.read().await.demo_mode;
        {
            let mut guard = state.nodes.write().await;
            *guard = nodes.clone();
        }
        let _ = app.emit("cockpit://nodes-updated", &nodes);
        if let Some(first) = touched.first() {
            if !had_active || was_demo {
                let st = Arc::clone(&state);
                poller::set_demo_mode(&app, &st, false).await;
                poller::activate_node_state(&app, &st, Some(first.id.clone())).await;
                poller::spawn_forced_poll(&app, &st);
            }
        }
        Ok(BatchImportNodesResult {
            imported,
            updated,
            skipped,
            nodes,
        })
    }

    #[tauri::command]
    pub async fn get_custom_config() -> Result<CustomConfig, String> {
        tokio::task::spawn_blocking(storage::try_load_custom_config)
            .await
            .map_err(|e| format!("读取自定义配置失败: {e}"))?
    }

    #[tauri::command]
    pub async fn save_custom_config(
        config: CustomConfig,
        expected: CustomConfig,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<CustomConfig, String> {
        // An IPC cancellation must not interrupt the apply/rollback sequence.
        tokio::spawn(config_save::commit(app, Arc::clone(state.inner()), expected, config, false))
            .await.map_err(|_| "配置保存任务异常".to_string())?
    }

    #[tauri::command]
    pub async fn compose_clash_config(
        profile_id: Option<String>,
        config: Option<CustomConfig>,
    ) -> Result<ComposedConfigResult, String> {
        let pid_opt = match profile_id.as_deref() {
            Some(pid) if !pid.trim().is_empty() => Some(storage::validate_profile_id(pid)?.to_string()),
            _ => None,
        };
        tokio::task::spawn_blocking(move || {
            let cfg = config.map_or_else(storage::try_load_custom_config, Ok)?;
            cfg.check_limits()?;
            match pid_opt {
                Some(pid) => {
                    let raw = storage::load_profile_raw(&pid)?;
                    let parsed = parse_saved_profile(&raw)?;
                    let pool = chain_pool::load_chain_pool(&cfg, Some(&pid), &parsed.proxies);
                    Ok(compose::compose_for_profile(&cfg, Some(&raw), Some(&parsed.format), &parsed.proxies, &pool))
                }
                None => Ok(compose::compose_clash_yaml(&cfg, &[], &[])),
            }
        })
        .await
        .map_err(|e| format!("合成 Clash 配置失败: {e}"))?
    }

    #[tauri::command]
    pub async fn export_clash_config(
        request: ExportClashConfigRequest,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<MihomoApplyResult, String> {
        let pid_opt = match request.profile_id.as_deref() {
            Some(pid) if !pid.trim().is_empty() => Some(storage::validate_profile_id(pid)?.to_string()),
            _ => None,
        };
        let cfg_override = request.config;
        let (composed, saved_path) = tokio::task::spawn_blocking(move || -> Result<_, String> {
            let cfg = cfg_override.map_or_else(storage::try_load_custom_config, Ok)?;
            cfg.check_limits()?;
            let (slug, composed) = match pid_opt {
                Some(pid) => {
                    let raw = storage::load_profile_raw(&pid)?;
                    let parsed = parse_saved_profile(&raw)?;
                    let pool = chain_pool::load_chain_pool(&cfg, Some(&pid), &parsed.proxies);
                    let c = compose::compose_for_profile(&cfg, Some(&raw), Some(&parsed.format), &parsed.proxies, &pool);
                    (format!("clearpath-{pid}"), c)
                }
                None => ("clearpath-custom".to_string(), compose::compose_clash_yaml(&cfg, &[], &[])),
            };
            if composed.issues.iter().any(|i| i.severity == "error") {
                return Err("自定义配置存在错误项，请先修正校验报错后再导出".to_string());
            }
            let path = storage::write_generated_clash_yaml(&slug, &composed.yaml)?;
            Ok((composed, path))
        })
        .await
        .map_err(|e| format!("导出配置文件失败: {e}"))??;

        let path_str = saved_path.to_string_lossy().to_string();
        if !request.apply_to_mihomo {
            return Ok(MihomoApplyResult {
                ok: true,
                saved_path: path_str,
                reloaded_mihomo: false,
                message: format!("已保存 Clash/Mihomo 配置（{} 个节点）", composed.proxy_count),
            });
        }

        if crate::mihomo::is_managed_active() {
            return match crate::engine::commands::reload_if_running(&app, state.inner()).await {
                Ok(true) => Ok(MihomoApplyResult {
                    ok: true,
                    saved_path: path_str,
                    reloaded_mihomo: true,
                    message: format!(
                        "已保存并通过澄径内置内核安全热重载（{} 个节点）",
                        composed.proxy_count
                    ),
                }),
                Ok(false) => Ok(MihomoApplyResult {
                    ok: true,
                    saved_path: path_str,
                    reloaded_mihomo: false,
                    message: format!(
                        "配置已保存（{} 个节点），开启澄径内核接管后将自动应用",
                        composed.proxy_count
                    ),
                }),
                Err(err) => Ok(MihomoApplyResult {
                    ok: false,
                    saved_path: path_str,
                    reloaded_mihomo: false,
                    message: format!("配置已保存到本地，但内置内核热重载失败：{err}"),
                }),
            };
        }

        match crate::mihomo::reload_config_path(&saved_path).await {
            Ok(src) => Ok(MihomoApplyResult {
                ok: true,
                saved_path: path_str,
                reloaded_mihomo: true,
                message: format!(
                    "已保存并热加载到本机 Mihomo（{src} · {} 个节点）",
                    composed.proxy_count
                ),
            }),
            Err(err) => Ok(MihomoApplyResult {
                ok: false,
                saved_path: path_str,
                reloaded_mihomo: false,
                message: format!("配置已保存到本地，但本机 Mihomo 热加载失败：{err}"),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_url_redacts_secret_path_and_query() {
        assert_eq!(
            mask_url("https://sub.example.com:8443/api/v1/client/subscribe?token=secret123"),
            "https://sub.example.com:8443/•••"
        );
        assert_eq!(
            mask_url("http://203.0.113.88:2096/sub/abc"),
            "http://203.0.113.88:2096/•••"
        );
    }
}
