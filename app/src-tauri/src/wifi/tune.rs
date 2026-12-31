#[cfg(target_os = "macos")]
use super::macos::{run_prioritize_wifi_macos as prioritize, run_reconnect_5ghz_macos as reconnect};
#[cfg(windows)]
use super::windows::{prioritize, reconnect};
use super::{check_tun_active, emit_step};
use crate::models::{WifiDiagProgress, WifiFixStep, WifiQuickFixResult};
use std::time::Duration;
pub(super) async fn run_status(program: &str, args: &[&str], timeout_secs: u64) -> bool {
    let mut cmd = crate::platform::process::silent_command(program);
    cmd.args(args).kill_on_drop(true);
    matches!(
        tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.status()).await,
        Ok(Ok(status)) if status.success()
    )
}

async fn run_flush_dns_cache() -> WifiFixStep {
    #[cfg(target_os = "macos")]
    let ok = run_status("/usr/bin/dscacheutil", &["-flushcache"], 10).await;
    #[cfg(target_os = "windows")]
    let ok = run_status("ipconfig", &["/flushdns"], 10).await;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let ok = false;

    WifiFixStep {
        title: "清理本机 DNS 缓存".to_string(),
        status: if ok { "applied" } else { "failed" }.to_string(),
        detail: if ok {
            "系统已执行缓存刷新，DNS 服务器和 TUN 规则保持原样".to_string()
        } else {
            "未能完成本机 DNS 缓存刷新".to_string()
        },
    }
}

fn can_continue(step: &WifiFixStep, tun_before: bool, tun_now: bool) -> bool {
    matches!(step.status.as_str(), "applied" | "skipped") && (!tun_before || tun_now)
}

fn finish_change(
    action: &str,
    mut steps: Vec<WifiFixStep>,
    tun_before: bool,
    tun_now: bool,
    post_band: Option<String>,
    post_channel: Option<u32>,
) -> WifiQuickFixResult {
    let lost = tun_before && !tun_now;
    let auto = action == "auto_tune_all";
    let stopped = auto && steps.len() < 3;
    if auto || lost {
        steps.push(WifiFixStep {
            title: "TUN 状态复核".into(),
            status: if lost {
                "failed"
            } else if tun_now {
                "applied"
            } else {
                "skipped"
            }
            .into(),
            detail: if lost {
                "未检测到此前活动的代理隧道，请检查连接状态"
            } else if tun_now {
                "检测到活动的代理隧道接口"
            } else {
                "未检测到代理隧道接口"
            }
            .into(),
        });
    }
    let failed = steps.iter().any(|s| s.status == "failed");
    let message = if lost {
        "此前活动的代理隧道未被检测到，请检查连接状态".into()
    } else if stopped {
        "已停止自动调优，未执行后续调整".into()
    } else if !auto {
        steps[0].detail.clone()
    } else if failed {
        "部分调整未完成，请查看明细".into()
    } else {
        "自动调优完成，正在复测".into()
    };
    WifiQuickFixResult {
        action: action.into(),
        ok: !stopped && !failed,
        message,
        tun_intact: tun_now,
        post_band,
        post_channel,
        steps,
    }
}

pub async fn run_safe_fix<F>(
    action: &str,
    mihomo_tun_hint: bool,
    on_progress: F,
) -> Result<WifiQuickFixResult, String>
where
    F: Fn(WifiDiagProgress),
{
    match action {
        "auto_tune_all" => {
            let mut steps: Vec<WifiFixStep> = Vec::new();

            #[cfg(any(target_os = "macos", windows))]
            {
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    4,
                    20,
                    "自动调优 1/4 · 校验并置顶 Wi-Fi 服务优先级",
                    "正在读取网络服务顺序…",
                );
                let tun_before = check_tun_active(mihomo_tun_hint).await;
                let priority = prioritize(mihomo_tun_hint).await;
                let tun_now = check_tun_active(mihomo_tun_hint).await;
                // 取消授权、写后未确认或检测到隧道中断时不再切换网卡。
                if !can_continue(&priority, tun_before, tun_now) {
                    let result = finish_change(action, vec![priority], tun_before, tun_now, None, None);
                    emit_step(&on_progress, "tune", 4, 4, 100, "自动调优已停止", &result.message);
                    return Ok(result);
                }
                steps.push(priority);

                emit_step(
                    &on_progress,
                    "tune",
                    2,
                    4,
                    48,
                    "自动调优 2/4 · 检查当前频段",
                    "若仍连接 2.4 GHz，将短暂断开并重新连接 Wi-Fi。",
                );
                let (s2, post_band, post_channel) = reconnect(false).await;
                let tun_now = check_tun_active(mihomo_tun_hint).await;
                if !can_continue(&s2, tun_before, tun_now) {
                    steps.push(s2);
                    let result = finish_change(action, steps, tun_before, tun_now, post_band, post_channel);
                    emit_step(&on_progress, "tune", 4, 4, 100, "自动调优已停止", &result.message);
                    return Ok(result);
                }
                steps.push(s2);

                emit_step(
                    &on_progress,
                    "tune",
                    3,
                    4,
                    76,
                    "自动调优 3/4 · 清理本机陈旧 DNS 缓存",
                    "只刷新本机 DNS 缓存，保留服务器设置…",
                );
                steps.push(run_flush_dns_cache().await);

                emit_step(
                    &on_progress,
                    "tune",
                    4,
                    4,
                    94,
                    "自动调优 4/4 · 复核 TUN 状态",
                    "正在检查活动隧道接口...",
                );
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                let result = finish_change(action, steps, tun_before, tun_ok, post_band, post_channel);
                emit_step(&on_progress, "tune", 4, 4, 100, "自动调优已结束", &result.message);
                Ok(result)
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            {
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    2,
                    50,
                    "自动调优 · 清理本机 DNS 缓存",
                    "正在刷新本地缓存（不改代理与 DNS 设置）...",
                );
                steps.push(run_flush_dns_cache().await);
                emit_step(&on_progress, "tune", 2, 2, 100, "本机调优完成", "已刷新缓存");
                Ok(WifiQuickFixResult {
                    action: action.to_string(),
                    ok: true,
                    message: "已安全刷新本机 DNS 缓存（如需置顶网卡优先级，请在管理员 PowerShell 运行 Set-NetIPInterface）".to_string(),
                    tun_intact: mihomo_tun_hint,
                    post_band: None,
                    post_channel: None,
                    steps,
                })
            }
        }
        "prioritize_wifi" => {
            #[cfg(any(target_os = "macos", windows))]
            {
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    1,
                    50,
                    "正在置顶 Wi-Fi 网络服务优先级",
                    if cfg!(windows) {
                        "请确认 Windows 管理员授权提示"
                    } else {
                        "如有系统授权提示，请核对变更内容。取消后将停止调整。"
                    },
                );
                let tun_before = check_tun_active(mihomo_tun_hint).await;
                let step = prioritize(mihomo_tun_hint).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                let result = finish_change(action, vec![step], tun_before, tun_ok, None, None);
                emit_step(&on_progress, "tune", 1, 1, 100, "服务顺序已复核", &result.message);
                Ok(result)
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            {
                let _ = (mihomo_tun_hint, on_progress);
                Err("一键置顶 Wi-Fi 优先级仅支持 macOS；Windows 请用管理员 PowerShell 执行 Set-NetIPInterface -InterfaceAlias \"WLAN\" -InterfaceMetric 5".to_string())
            }
        }
        "reconnect_5ghz" => {
            #[cfg(any(target_os = "macos", windows))]
            {
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    1,
                    45,
                    "正在重新连接 Wi-Fi",
                    "连接可能暂时中断，系统会重新选择频段。",
                );
                let tun_before = check_tun_active(mihomo_tun_hint).await;
                let (step, band, ch) = reconnect(true).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                let result = finish_change(action, vec![step], tun_before, tun_ok, band, ch);
                emit_step(&on_progress, "tune", 1, 1, 100, "Wi-Fi 重连已复核", &result.message);
                Ok(result)
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            {
                let _ = (mihomo_tun_hint, on_progress);
                Err("安全重连 5GHz 一键按钮目前仅支持 macOS，Windows 请在任务栏断开并重新连接 Wi-Fi。".to_string())
            }
        }
        "flush_dns_cache" => {
            emit_step(
                &on_progress,
                "tune",
                1,
                1,
                60,
                "正在刷新陈旧本机 DNS 缓存",
                "不改动系统 DNS 配置与 Fake-IP...",
            );
            let step = run_flush_dns_cache().await;
            let tun_ok = check_tun_active(mihomo_tun_hint).await;
            emit_step(&on_progress, "tune", 1, 1, 100, "DNS 缓存刷新完成", &step.detail);
            Ok(WifiQuickFixResult {
                action: action.to_string(),
                ok: step.status == "applied",
                message: step.detail.clone(),
                tun_intact: tun_ok,
                post_band: None,
                post_channel: None,
                steps: vec![step],
            })
        }
        _ => Err(format!("不支持的 Wi-Fi 快捷修复动作: {action}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(status: &str) -> WifiFixStep {
        WifiFixStep {
            title: "服务顺序".into(),
            status: status.into(),
            detail: "已核对".into(),
        }
    }

    #[test]
    fn rejected_or_incomplete_changes_stop_the_remaining_steps() {
        assert!(can_continue(&step("skipped"), false, false));
        assert!(can_continue(&step("applied"), true, true));
        assert!(!can_continue(&step("failed"), true, true));
        assert!(!can_continue(&step("applied"), true, false));
        let result = finish_change("auto_tune_all", vec![step("failed")], true, true, None, None);
        assert!(!result.ok && result.message.contains("停止"));
        assert!(result.post_band.is_none());
    }

    #[test]
    fn losing_a_previously_detected_tunnel_prevents_a_success_report() {
        for action in ["prioritize_wifi", "reconnect_5ghz"] {
            let result = finish_change(action, vec![step("applied")], true, false, None, None);
            assert!(!result.ok && result.message.contains("隧道"));
            assert_eq!(result.steps.last().unwrap().status, "failed");
            assert!(finish_change(action, vec![step("applied")], false, false, None, None).ok);
        }
    }
}
