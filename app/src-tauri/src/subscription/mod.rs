pub mod bypass;
pub mod chain_pool;
pub mod compose;
mod formats;
mod headers;
pub mod live;
pub mod models;
pub mod parser;
mod plain;
pub mod uri;

use chrono::Utc;
use models::{
    BatchImportNodesRequest, BatchImportNodesResult, ComposedConfigResult, CustomConfig,
    ExportClashConfigRequest, ImportSubscriptionRequest, MihomoApplyResult, StoredSubscriptionMeta,
    SubscriptionProfile, SubscriptionUserInfo,
};
use parser::{parse_subscription_content, parse_subscription_userinfo};
use reqwest::Client;
use std::collections::HashSet;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const MAX_SUB_BODY_BYTES: usize = 4 * 1024 * 1024;
static SUB_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn sub_http_client() -> Result<&'static Client, String> {
    if SUB_HTTP_CLIENT.get().is_none() {
        let client = crate::platform::http::client_builder()
            .redirect(reqwest::redirect::Policy::limited(5))
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(8))
            .user_agent("clash-verge/v2.2.3")
            .build()
            .map_err(|_| "初始化订阅 HTTP 客户端失败".to_string())?;
        let _ = SUB_HTTP_CLIENT.set(client);
    }
    SUB_HTTP_CLIENT
        .get()
        .ok_or_else(|| "订阅 HTTP 客户端不可用".to_string())
}

pub use headers::mask_url;
use headers::default_name_from_url;

struct FetchedSubscription {
    raw_text: String,
    user_info: Option<SubscriptionUserInfo>,
    update_interval_hours: Option<u32>,
    remote_title: Option<String>,
}

async fn fetch_subscription_url(url: &str) -> Result<FetchedSubscription, String> {
    let valid_url = crate::validate::http_url(url, "subscriptionUrl")?;
    let client = sub_http_client()?;
    let mut resp = client
        .get(&valid_url)
        .send()
        .await
        .map_err(|e| {
            format!(
                "拉取订阅失败（{}），请检查网络或订阅链接",
                crate::local_probe::describe_http_error(&e)
            )
        })?;
    if !resp.status().is_success() {
        return Err(format!("订阅服务器返回 HTTP {}", resp.status().as_u16()));
    }
    if resp
        .content_length()
        .is_some_and(|len| len > MAX_SUB_BODY_BYTES as u64)
    {
        return Err("订阅内容超过 4 MiB 安全上限".to_string());
    }
    let user_info = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo);
    let update_interval_hours = resp
        .headers()
        .get("profile-update-interval")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .map(|h| h.clamp(1, 720));
    let remote_title = headers::extract_remote_title(resp.headers());

    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取订阅响应体失败（{}）", crate::local_probe::describe_http_error(&e)))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_SUB_BODY_BYTES {
            return Err("订阅内容超过 4 MiB 安全上限".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(buf).map_err(|_| "订阅响应不是有效的 UTF-8 文本".to_string())?;
    Ok(FetchedSubscription {
        raw_text: text,
        user_info,
        update_interval_hours,
        remote_title,
    })
}

fn build_profile_dto(
    meta: StoredSubscriptionMeta,
    existing_hosts: &HashSet<String>,
) -> SubscriptionProfile {
    let nodes = crate::storage::load_profile_raw(&meta.id)
        .ok()
        .and_then(|raw| parse_subscription_content(&raw).ok())
        .map(|parsed| {
            parsed
                .proxies
                .iter()
                .enumerate()
                .map(|(i, p)| p.to_preview(i, existing_hosts))
                .collect()
        })
        .unwrap_or_default();
    let has_url = meta.url.as_deref().is_some_and(|u| !u.trim().is_empty());
    let url_preview = meta.url.as_deref().map(mask_url);
    SubscriptionProfile {
        id: meta.id,
        name: meta.name,
        source_type: meta.source_type,
        has_url,
        url_preview,
        format: meta.format,
        node_count: meta.node_count,
        rule_count: meta.rule_count,
        group_count: meta.group_count,
        user_info: meta.user_info,
        updated_at: meta.updated_at,
        update_interval_hours: meta.update_interval_hours,
        last_error: meta.last_error,
        nodes,
    }
}

const DEFAULT_REFRESH_HOURS: i64 = 24;

fn is_refresh_due(meta: &StoredSubscriptionMeta, now: chrono::DateTime<Utc>) -> bool {
    if meta.url.as_deref().is_none_or(|u| u.trim().is_empty()) {
        return false;
    }
    let hours = meta.update_interval_hours.map_or(DEFAULT_REFRESH_HOURS, i64::from);
    chrono::DateTime::parse_from_rfc3339(&meta.updated_at)
        .map_or(true, |t| now.signed_duration_since(t) >= chrono::Duration::hours(hours))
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
            storage::load_subscriptions_meta()
                .into_iter()
                .map(|meta| build_profile_dto(meta, &hosts))
                .collect()
        })
        .await
        .map_err(|e| format!("读取订阅列表失败: {e}"))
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

        let parsed = parse_subscription_content(&raw_text)?;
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
            updated_at: Utc::now().to_rfc3339(),
            update_interval_hours,
            last_error: None,
        };
        let meta_clone = meta.clone();
        tokio::task::spawn_blocking(move || storage::upsert_subscription_record(meta_clone, &raw_text))
            .await
            .map_err(|e| format!("保存订阅失败: {e}"))??;

        let hosts = fleet_hosts(&state).await;
        tokio::task::spawn_blocking(move || build_profile_dto(meta, &hosts))
            .await
            .map_err(|e| format!("构建订阅预览失败: {e}"))
    }

    async fn record_error(pid: &str, err: &str) {
        let (pid, err) = (pid.to_string(), err.to_string());
        let _ = tokio::task::spawn_blocking(move || storage::update_subscription_error(&pid, err)).await;
    }

    async fn refresh_profile(
        app: &AppHandle,
        state: &Arc<CockpitState>,
        pid: &str,
    ) -> Result<StoredSubscriptionMeta, String> {
        let existing = tokio::task::spawn_blocking({
            let pid = pid.to_string();
            move || storage::load_subscriptions_meta().into_iter().find(|m| m.id == pid)
        })
        .await
        .map_err(|e| format!("读取订阅失败: {e}"))?
        .ok_or_else(|| "未找到目标订阅".to_string())?;
        let Some(url) = existing.url.clone().filter(|u| !u.trim().is_empty()) else {
            return Err("本地导入的配置不包含远程订阅链接，请重新粘贴或导入文件更新".to_string());
        };
        let fetched = fetch_subscription_url(&url)
            .await
            .and_then(|f| parse_subscription_content(&f.raw_text).map(|p| (f, p)));
        let (fetched, parsed) = match fetched {
            Ok(ok) => ok,
            Err(err) => {
                record_error(pid, &err).await;
                return Err(err);
            }
        };
        let upgraded_name = if existing.name == default_name_from_url(&url) {
            fetched.remote_title.unwrap_or_else(|| existing.name.clone())
        } else {
            existing.name.clone()
        };
        let meta = StoredSubscriptionMeta {
            name: upgraded_name,
            format: parsed.format,
            node_count: parsed.proxies.len(),
            rule_count: parsed.rule_count,
            group_count: parsed.group_count,
            user_info: fetched.user_info.or(existing.user_info.clone()),
            updated_at: Utc::now().to_rfc3339(),
            update_interval_hours: fetched.update_interval_hours.or(existing.update_interval_hours),
            last_error: None,
            ..existing
        };
        let raw_text = fetched.raw_text;
        let to_store = meta.clone();
        tokio::task::spawn_blocking(move || storage::upsert_subscription_record(to_store, &raw_text))
            .await
            .map_err(|e| format!("更新订阅失败: {e}"))??;
        if state.engine.snapshot().await.profile_id.as_deref() == Some(pid) {
            if let Err(err) = crate::engine::commands::reload_if_running(app, state).await {
                storage::log::record("warn", &format!("hot-reload after subscription refresh failed: {err}"));
            }
        }
        Ok(meta)
    }

    pub async fn refresh_due_subscriptions(app: &AppHandle, state: &Arc<CockpitState>) {
        let metas = tokio::task::spawn_blocking(storage::load_subscriptions_meta)
            .await
            .unwrap_or_default();
        let now = Utc::now();
        for meta in metas.into_iter().filter(|m| is_refresh_due(m, now)) {
            if let Err(err) = refresh_profile(app, state, &meta.id).await {
                storage::log::record("warn", &format!("subscription auto-refresh failed: {err}"));
            }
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
    pub async fn delete_subscription(
        profile_id: String,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<Vec<SubscriptionProfile>, String> {
        let pid = storage::validate_profile_id(&profile_id)?.to_string();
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
            let meta = storage::load_subscriptions_meta()
                .into_iter()
                .find(|m| m.id == pid)
                .ok_or_else(|| "未找到目标订阅".to_string())?;
            let raw = storage::load_profile_raw(&meta.id)?;
            let parsed = parse_subscription_content(&raw)?;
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
        tokio::task::spawn_blocking(storage::load_custom_config)
            .await
            .map_err(|e| format!("读取自定义配置失败: {e}"))
    }

    #[tauri::command]
    pub async fn save_custom_config(
        mut config: CustomConfig,
        app: AppHandle,
        state: State<'_, Arc<CockpitState>>,
    ) -> Result<CustomConfig, String> {
        config.normalize();
        let to_save = config.clone();
        let gen = storage::CUSTOM_CONFIG_SAVE.bump();
        tokio::task::spawn_blocking(move || {
            storage::CUSTOM_CONFIG_SAVE
                .save_if_latest(gen, || storage::save_custom_config(&to_save))
        })
        .await
        .map_err(|e| format!("保存自定义配置失败: {e}"))??;
        crate::engine::commands::reload_if_running(&app, state.inner()).await?;
        Ok(config)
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
            let cfg = config.unwrap_or_else(storage::load_custom_config);
            match pid_opt {
                Some(pid) => {
                    let raw = storage::load_profile_raw(&pid)?;
                    let parsed = parse_subscription_content(&raw)?;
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
            let cfg = cfg_override.unwrap_or_else(storage::load_custom_config);
            let (slug, composed) = match pid_opt {
                Some(pid) => {
                    let raw = storage::load_profile_raw(&pid)?;
                    let parsed = parse_subscription_content(&raw)?;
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

    fn meta(url: Option<&str>, updated_at: &str, hours: Option<u32>) -> StoredSubscriptionMeta {
        StoredSubscriptionMeta {
            id: "p".into(),
            name: "p".into(),
            source_type: "url".into(),
            url: url.map(str::to_string),
            format: "clash".into(),
            node_count: 0,
            rule_count: 0,
            group_count: 0,
            user_info: None,
            updated_at: updated_at.into(),
            update_interval_hours: hours,
            last_error: None,
        }
    }

    #[test]
    fn refresh_due_follows_interval_and_skips_local_profiles() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-09T12:00:00Z").unwrap().with_timezone(&Utc);
        let url = Some("https://sub.example.com/s");
        assert!(!is_refresh_due(&meta(None, "2020-01-01T00:00:00Z", None), now));
        assert!(!is_refresh_due(&meta(url, "2026-12-09T00:00:00Z", None), now));
        assert!(is_refresh_due(&meta(url, "2026-12-08T11:00:00Z", None), now));
        assert!(is_refresh_due(&meta(url, "2026-12-09T05:00:00Z", Some(6)), now));
        assert!(is_refresh_due(&meta(url, "garbage", None), now));
    }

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
