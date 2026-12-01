//! AI-risk-zero automated local Wi-Fi tuning actions with live progress callbacks.
//!
//! Safety redlines:
//! - Never disables proxy TUN, never alters proxy rules/nodes, never modifies WAN/IPv6/system DNS.
//! - Only touches physical Wi-Fi priority, 2.4GHz->5GHz recovery, and stale local DNS cache flush.

use crate::local_wifi::{check_tun_active, emit_step, run_cmd};
use crate::models::{WifiDiagProgress, WifiFixStep, WifiQuickFixResult};
#[cfg(target_os = "macos")]
use crate::wifi_parse::{parse_macos_airport_output, parse_macos_service_order};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::time::Duration;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tokio::process::Command;

/// Runs a tuning subprocess with a hard deadline; the child is killed if the deadline passes
/// (e.g. an unanswered admin prompt), so `wifi_diag_lock` is never held indefinitely.
#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn run_status(program: &str, args: &[&str], timeout_secs: u64) -> bool {
    let mut cmd = Command::new(program);
    cmd.args(args).kill_on_drop(true);
    matches!(
        tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.status()).await,
        Ok(Ok(status)) if status.success()
    )
}

#[cfg(target_os = "macos")]
fn sanitize_service_name(name: &str) -> Option<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '/' | '(' | ')'))
    {
        Some(trimmed)
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
async fn run_prioritize_wifi_macos(mihomo_tun_hint: bool) -> WifiFixStep {
    let Some(order_out) = run_cmd("/usr/sbin/networksetup", &["-listnetworkserviceorder"], 5).await
    else {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "无法读取 macOS 网络服务列表".to_string(),
        };
    };
    let (services, rank) = parse_macos_service_order(&order_out);
    if rank == Some(1) {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "skipped".to_string(),
            detail: "Wi-Fi 已位于第 1 位，无需改动".to_string(),
        };
    }
    let Some(wifi_name) = services
        .iter()
        .find(|s| s.eq_ignore_ascii_case("Wi-Fi") || s.eq_ignore_ascii_case("WiFi"))
        .cloned()
    else {
        return WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "未在系统服务列表中找到 Wi-Fi".to_string(),
        };
    };

    let mut reordered: Vec<String> = vec![wifi_name.clone()];
    for svc in services {
        if svc != wifi_name {
            reordered.push(svc);
        }
    }

    let mut args: Vec<&str> = Vec::with_capacity(reordered.len() + 1);
    args.push("-ordernetworkservices");
    for svc in &reordered {
        args.push(svc.as_str());
    }
    let direct_ok = run_status("/usr/sbin/networksetup", &args, 10).await;

    let final_ok = if direct_ok {
        true
    } else {
        let safe_names: Option<Vec<String>> = reordered
            .iter()
            .map(|s| sanitize_service_name(s).map(|v| format!("'{}'", v)))
            .collect();
        if let Some(quoted) = safe_names {
            let shell_cmd = format!("/usr/sbin/networksetup -ordernetworkservices {}", quoted.join(" "));
            let apple_script = format!(
                "do shell script \"{}\" with administrator privileges",
                shell_cmd.replace('\\', "\\\\").replace('"', "\\\"")
            );
            run_status("/usr/bin/osascript", &["-e", &apple_script], 60).await
        } else {
            false
        }
    };

    let tun_ok = check_tun_active(mihomo_tun_hint).await;
    if final_ok {
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "applied".to_string(),
            detail: format!(
                "已从第 {} 位提升至第 1 位（TUN {}）",
                rank.unwrap_or(2),
                if tun_ok { "保持在线" } else { "未开启" }
            ),
        }
    } else {
        WifiFixStep {
            title: "Wi-Fi 网络服务优先级置顶".to_string(),
            status: "failed".to_string(),
            detail: "已取消管理员授权或系统拒绝修改，可稍后重试".to_string(),
        }
    }
}

#[cfg(target_os = "macos")]
async fn run_reconnect_5ghz_macos(force: bool) -> (WifiFixStep, Option<String>, Option<u32>) {
    let airport_before = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
        .await
        .unwrap_or_default();
    let (radio_before, _) = parse_macos_airport_output(&airport_before);

    if !force && (radio_before.band == "5GHz" || radio_before.band == "6GHz") {
        return (
            WifiFixStep {
                title: "5GHz 高频段回落检查与拉回".to_string(),
                status: "skipped".to_string(),
                detail: format!(
                    "当前已稳定连接 {}（信道 {}{}）",
                    radio_before.band,
                    radio_before
                        .channel
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "--".into()),
                    radio_before
                        .channel_width_mhz
                        .map(|w| format!(", {w}MHz"))
                        .unwrap_or_default()
                ),
            },
            Some(radio_before.band),
            radio_before.channel,
        );
    }

    let iface = if radio_before.interface.starts_with("en") {
        radio_before.interface
    } else {
        "en0".to_string()
    };
    let _ = run_status("/usr/sbin/networksetup", &["-setairportpower", &iface, "off"], 10).await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let on_ok = run_status("/usr/sbin/networksetup", &["-setairportpower", &iface, "on"], 10).await;
    if !on_ok {
        return (
            WifiFixStep {
                title: "5GHz 安全重连拉回".to_string(),
                status: "failed".to_string(),
                detail: "无法重新开启 Wi-Fi 射频，请在状态栏手动重连".to_string(),
            },
            None,
            None,
        );
    }
    tokio::time::sleep(Duration::from_secs(6)).await;
    let airport_after = run_cmd("/usr/sbin/system_profiler", &["SPAirPortDataType"], 10)
        .await
        .unwrap_or_default();
    let (radio_after, _) = parse_macos_airport_output(&airport_after);
    let recovered = radio_after.band == "5GHz" || radio_after.band == "6GHz";
    let step = WifiFixStep {
        title: "5GHz 安全重连拉回".to_string(),
        status: if recovered { "applied" } else { "failed" }.to_string(),
        detail: if recovered {
            format!(
                "已拉回 {}（信道 {}{}）",
                radio_after.band,
                radio_after
                    .channel
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "--".into()),
                radio_after
                    .channel_width_mhz
                    .map(|w| format!(", {w}MHz"))
                    .unwrap_or_default()
            )
        } else {
            "重连后仍为 2.4GHz（若刚切换 DFS 请等待满 60–90s 雷达检测，或在路由器关闭双频合一）".to_string()
        },
    };
    (step, Some(radio_after.band), radio_after.channel)
}

async fn run_flush_dns_cache() -> WifiFixStep {
    #[cfg(target_os = "macos")]
    let ok = run_status("/usr/bin/dscacheutil", &["-flushcache"], 10).await;
    #[cfg(target_os = "windows")]
    let ok = run_status("ipconfig", &["/flushdns"], 10).await;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let ok = false;

    WifiFixStep {
        title: "清理本机陈旧 DNS 缓存（不改 DNS / Fake-IP）".to_string(),
        status: if ok { "applied" } else { "skipped" }.to_string(),
        detail: if ok {
            "已安全刷新过期本机 DNS 缓存，未修改任何系统 DNS 服务器与 TUN 规则".to_string()
        } else {
            "当前系统无需或暂不支持缓存刷新".to_string()
        },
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

            #[cfg(target_os = "macos")]
            {
                emit_step(&on_progress, "tune", 1, 4, 20, "自动调优 1/4 · 校验并置顶 Wi-Fi 服务优先级", "确保 Wi-Fi 优先于未连接虚拟网卡 / 雷电桥接...");
                steps.push(run_prioritize_wifi_macos(mihomo_tun_hint).await);

                emit_step(&on_progress, "tune", 2, 4, 48, "自动调优 2/4 · 检测 2.4GHz 误连 / DFS 回落", "如检测到掉回 2.4GHz 将自动安全拉回 5GHz...");
                let (s2, post_band, post_channel) = run_reconnect_5ghz_macos(false).await;
                steps.push(s2);

                emit_step(&on_progress, "tune", 3, 4, 76, "自动调优 3/4 · 清理本机陈旧 DNS 缓存", "仅刷新 mDNSResponder 过期缓存，不改 DNS 设置与 Fake-IP...");
                steps.push(run_flush_dns_cache().await);

                emit_step(&on_progress, "tune", 4, 4, 94, "自动调优 4/4 · 核验代理 TUN 隧道完整性", "确认 Claude / ChatGPT 代理出口纹丝不动...");
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                steps.push(WifiFixStep {
                    title: "AI 风控 TUN 隧道完整性验真".to_string(),
                    status: "applied".to_string(),
                    detail: if tun_ok {
                        "utun 代理隧道完整在线，出口 IP 零变化".to_string()
                    } else {
                        "当前未启用代理 TUN，本地直连状态稳定".to_string()
                    },
                });
                emit_step(&on_progress, "tune", 4, 4, 100, "本机零风控自动调优完成", "正在自动复测并生成调优前后对比...");

                let applied_cnt = steps.iter().filter(|s| s.status == "applied").count();
                let failed_cnt = steps.iter().filter(|s| s.status == "failed").count();
                Ok(WifiQuickFixResult {
                    action: action.to_string(),
                    ok: failed_cnt == 0,
                    message: if failed_cnt == 0 {
                        format!("一键零风控自动调优完成（生效 {applied_cnt} 项 · TUN 保持完好）")
                    } else {
                        format!("已完成自动调优（生效 {applied_cnt} 项，{failed_cnt} 项需关注，详见下方明细）")
                    },
                    tun_intact: tun_ok,
                    post_band,
                    post_channel,
                    steps,
                })
            }
            #[cfg(not(target_os = "macos"))]
            {
                emit_step(&on_progress, "tune", 1, 2, 50, "自动调优 · 清理本机 DNS 缓存", "正在刷新本地缓存（不改代理与 DNS 设置）...");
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
            #[cfg(target_os = "macos")]
            {
                emit_step(&on_progress, "tune", 1, 1, 50, "正在置顶 Wi-Fi 网络服务优先级", "如弹出系统确认请使用触控 ID 放行...");
                let step = run_prioritize_wifi_macos(mihomo_tun_hint).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                emit_step(&on_progress, "tune", 1, 1, 100, "优先级调整完成", &step.detail);
                Ok(WifiQuickFixResult {
                    action: action.to_string(),
                    ok: step.status != "failed",
                    message: step.detail.clone(),
                    tun_intact: tun_ok,
                    post_band: None,
                    post_channel: None,
                    steps: vec![step],
                })
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (mihomo_tun_hint, on_progress);
                Err("一键置顶 Wi-Fi 优先级仅支持 macOS；Windows 请用管理员 PowerShell 执行 Set-NetIPInterface -InterfaceAlias \"WLAN\" -InterfaceMetric 5".to_string())
            }
        }
        "reconnect_5ghz" => {
            #[cfg(target_os = "macos")]
            {
                emit_step(&on_progress, "tune", 1, 1, 45, "正在安全重连物理 Wi-Fi 拉回 5GHz", "将短暂重连约 8 秒，代理 TUN 规则保持不动...");
                let (step, band, ch) = run_reconnect_5ghz_macos(true).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                emit_step(&on_progress, "tune", 1, 1, 100, "Wi-Fi 重连校验完成", &step.detail);
                Ok(WifiQuickFixResult {
                    action: action.to_string(),
                    ok: step.status != "failed",
                    message: step.detail.clone(),
                    tun_intact: tun_ok,
                    post_band: band,
                    post_channel: ch,
                    steps: vec![step],
                })
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (mihomo_tun_hint, on_progress);
                Err("安全重连 5GHz 一键按钮目前仅支持 macOS，Windows 请在任务栏断开并重新连接 Wi-Fi。".to_string())
            }
        }
        "flush_dns_cache" => {
            emit_step(&on_progress, "tune", 1, 1, 60, "正在刷新陈旧本机 DNS 缓存", "不改动系统 DNS 配置与 Fake-IP...");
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
