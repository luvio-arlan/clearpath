use super::*;

pub(super) enum Change {
    Mode(String),
    Tun(bool),
    Proxy(bool),
}

impl Change {
    fn patch(&self, cfg: &mut CustomConfig) {
        match self {
            Self::Mode(mode) => cfg.mode.clone_from(mode),
            Self::Tun(enabled) => cfg.tun_enable = *enabled,
            Self::Proxy(enabled) => cfg.system_proxy = *enabled,
        }
    }

    async fn apply(
        &self, app: &AppHandle, state: &Arc<CockpitState>, cfg: &CustomConfig, prev: &EngineStatus,
    ) -> Result<(), String> {
        match self {
            Self::Mode(mode) if prev.mode != "direct" && mode != "direct" => {
                crate::mihomo::set_mode(&cfg.mode).await?;
                state.engine.set_mode(app, &cfg.mode).await;
                crate::panel_tunnel::reset_all().await;
            }
            Self::Proxy(_) => {
                sys_proxy::set(cfg.system_proxy, cfg.mixed_port, &sys_proxy_bypass(&cfg.bypass)).await?;
                state.engine.sync_config(app, cfg).await;
            }
            _ => {
                let keep_tun = prev.temporary_tun() && !matches!(self, Self::Tun(_));
                return reload_running_locked(app, state, cfg.clone(), keep_tun).await;
            }
        }
        clear_cached_leak(app, state, cfg.mode != "direct").await;
        state.poll_wake.notify_one();
        Ok(())
    }
}

async fn save(next: CustomConfig, old: CustomConfig) -> Result<(), String> {
    tokio::task::spawn_blocking(move || storage::save_custom_config_checked(&next, &old))
        .await.map_err(|e| e.to_string())?
}

pub(super) async fn change(
    app: &AppHandle, state: &Arc<CockpitState>, change: Change,
) -> Result<EngineStatus, String> {
    let _op = state.engine.op_lock.try_lock().map_err(|_| BUSY)?;
    let prev = state.engine.snapshot().await;
    if prev.phase.is_transient() {
        return Err(BUSY.into());
    }
    if matches!(change, Change::Tun(true)) && !prev.tun_enabled {
        if let Some(iface) = tun_guard::detect_foreign_tunnel().await {
            return Err(tun_guard::conflict_message(&iface));
        }
    }
    let old = tokio::task::spawn_blocking(storage::try_load_custom_config).await.map_err(|e| e.to_string())??;
    let mut next = old.clone();
    change.patch(&mut next);
    if prev.phase != EnginePhase::Running {
        save(next.clone(), old).await?;
        state.engine.sync_config(app, &next).await;
        return Ok(state.engine.refresh(app).await);
    }

    let result = match change.apply(app, state, &next, &prev).await {
        Ok(()) => save(next, old.clone()).await,
        Err(err) => Err(err),
    };
    if let Err(err) = result {
        let restored = match change {
            Change::Proxy(_) => {
                let result = sys_proxy::set(prev.system_proxy, prev.mixed_port, &sys_proxy_bypass(&old.bypass)).await;
                state.engine.sync_config(app, &old).await;
                result
            }
            _ => reload_running_locked(app, state, old, prev.temporary_tun()).await,
        };
        state.engine.refresh(app).await;
        return Err(match restored {
            Ok(()) => err,
            Err(restore) => format!("{err}；恢复原运行配置失败：{restore}"),
        });
    }
    Ok(state.engine.refresh(app).await)
}
