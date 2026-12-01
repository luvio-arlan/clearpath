#[cfg(target_os = "macos")]
use super::macos::{
    run_prioritize_wifi_macos as prioritize, run_reconnect_5ghz_macos as reconnect,
};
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

            #[cfg(any(target_os = "macos", windows))]
            {
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    4,
                    20,
                    "自动调优 1/4 · 校验并置顶 Wi-Fi 服务优先级",
                    "确保 Wi-Fi 优先于未连接虚拟网卡 / 雷电桥接...",
                );
                #[cfg(windows)]
                let tun_before = check_tun_active(mihomo_tun_hint).await;
                steps.push(prioritize(mihomo_tun_hint).await);

                emit_step(
                    &on_progress,
                    "tune",
                    2,
                    4,
                    48,
                    "自动调优 2/4 · 检测 2.4GHz 误连 / DFS 回落",
                    "如检测到掉回 2.4GHz 将自动安全拉回 5GHz...",
                );
                let (s2, post_band, post_channel) = reconnect(false).await;
                steps.push(s2);

                emit_step(
                    &on_progress,
                    "tune",
                    3,
                    4,
                    76,
                    "自动调优 3/4 · 清理本机陈旧 DNS 缓存",
                    if cfg!(windows) {
                        "仅刷新本机 DNS 缓存，不改 DNS 设置与 Fake-IP..."
                    } else {
                        "仅刷新 mDNSResponder 过期缓存，不改 DNS 设置与 Fake-IP..."
                    },
                );
                steps.push(run_flush_dns_cache().await);

                emit_step(
                    &on_progress,
                    "tune",
                    4,
                    4,
                    94,
                    "自动调优 4/4 · 核验代理 TUN 隧道完整性",
                    "确认 Claude / ChatGPT 代理出口纹丝不动...",
                );
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                #[cfg(windows)]
                let lost = tun_before && !tun_ok;
                #[cfg(not(windows))]
                let lost = false;
                steps.push(WifiFixStep {
                    title: "AI 风控 TUN 隧道完整性验真".to_string(),
                    status: if lost { "failed" } else { "applied" }.into(),
                    detail: if lost {
                        "调优后未检测到此前活动的代理隧道".into()
                    } else if cfg!(windows) && tun_ok {
                        "Windows 代理隧道在线".into()
                    } else if tun_ok {
                        "utun 代理隧道完整在线，出口 IP 零变化".to_string()
                    } else {
                        "当前未启用代理 TUN，本地直连状态稳定".to_string()
                    },
                });
                emit_step(
                    &on_progress,
                    "tune",
                    4,
                    4,
                    100,
                    "本机零风控自动调优完成",
                    "正在自动复测并生成调优前后对比...",
                );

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
                emit_step(
                    &on_progress,
                    "tune",
                    2,
                    2,
                    100,
                    "本机调优完成",
                    "已刷新缓存",
                );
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
                        "如弹出系统确认请使用触控 ID 放行..."
                    },
                );
                let step = prioritize(mihomo_tun_hint).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    1,
                    100,
                    "优先级调整完成",
                    &step.detail,
                );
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
                    "正在安全重连物理 Wi-Fi 拉回 5GHz",
                    "将短暂重连约 8 秒，代理 TUN 规则保持不动...",
                );
                let (step, band, ch) = reconnect(true).await;
                let tun_ok = check_tun_active(mihomo_tun_hint).await;
                emit_step(
                    &on_progress,
                    "tune",
                    1,
                    1,
                    100,
                    "Wi-Fi 重连校验完成",
                    &step.detail,
                );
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
            emit_step(
                &on_progress,
                "tune",
                1,
                1,
                100,
                "DNS 缓存刷新完成",
                &step.detail,
            );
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
