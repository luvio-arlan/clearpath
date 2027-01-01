//! Local evidence for the connected assistant. No active probes or external model calls.
use crate::{
    clock,
    engine::models::{EnginePhase, EngineStatus},
    state::CockpitState,
};
use serde_json::{json, Value};

#[derive(Default)]
struct Evidence {
    wifi: Option<u32>,
    dns: Option<bool>,
    ipv6: Option<bool>,
    loss: Option<f64>,
    rtt: Option<f64>,
}

fn fresh(stamp: &str) -> bool {
    clock::parse(stamp).is_some_and(|t| clock::is_fresh(clock::now_ms(), clock::millis(t), 300_000))
}

pub(super) async fn diagnose(state: &CockpitState) -> Value {
    let engine = state.engine.snapshot().await;
    let demo = state.settings.read().await.demo_mode;
    let mut e = Evidence::default();
    if !demo {
        let node = state.active_node_id.read().await.clone();
        if let Some(t) = state.latest_snapshot.read().await.as_ref().filter(|v| {
            node.as_ref() == Some(&v.node_id)
                && clock::is_fresh(clock::now_ms(), v.timestamp, 60_000)
        }) {
            e.loss = Some(t.packet_loss_pct);
            e.rtt = t.rtt_ms;
        }
        if let Some(check) = state
            .latest_leak
            .read()
            .await
            .as_ref()
            .filter(|c| c.node_id == node && fresh(&c.checked_at))
        {
            e.dns = check.dns_leak;
            e.ipv6 = check.ipv6_leak;
        }
        e.wifi = state
            .latest_wifi_report
            .read()
            .await
            .as_ref()
            .filter(|v| fresh(&v.checked_at))
            .and_then(|v| v.score);
    }
    report(&engine, demo, e)
}

fn report(engine: &EngineStatus, demo: bool, e: Evidence) -> Value {
    let mut findings = Vec::new();
    let mut add = |when: bool, code: &str, check: &str, advice: &str| {
        if when {
            findings.push(json!({"code":code,"nextTool":check,"advice":advice}));
        }
    };
    add(
        engine.phase == EnginePhase::Failed,
        "engine_failed",
        "get_kernel_logs",
        "检查最近错误和内核版本",
    );
    add(
        engine.dns_pending,
        "dns_pending",
        "get_status",
        "等待 DNS 接管完成后复查",
    );
    add(
        engine.phase == EnginePhase::Running
            && (engine.tun_requested && !engine.tun_enabled
                || engine.system_proxy_requested && !engine.system_proxy),
        "route_mismatch",
        "get_status",
        "核对实际接管与用户选择",
    );
    add(
        e.dns == Some(true) || e.ipv6 == Some(true),
        "leak_signal",
        "run_leak_check",
        "复测 DNS 和 IPv6 出口，核对分流",
    );
    add(
        e.wifi.is_some_and(|v| v < 70),
        "wifi_quality",
        "run_wifi_diag",
        "先检查无线干扰与网关抖动",
    );
    add(
        e.loss.is_some_and(|v| v >= 2.0),
        "packet_loss",
        "run_wifi_diag",
        "对照网关和远端丢包，区分局域网和远端问题",
    );
    add(
        e.rtt.is_some_and(|v| v >= 250.0),
        "slow_route",
        "test_latency",
        "比较同组线路的延迟",
    );
    json!({
        "phase": engine.phase, "demo": demo, "activeProbes": false,
        "evidence": {"wifiScore": e.wifi, "dnsLeak": e.dns, "ipv6Leak": e.ipv6, "lossPct":e.loss, "rttMs":e.rtt},
        "findings":findings, "missingSamples": e.loss.is_none() || e.wifi.is_none() || e.dns.is_none() || e.ipv6.is_none(),
        "checkpoint": crate::subscription::config_save::checkpoint_id(),
        "writeUntilMs": super::server::write_until()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_evidence_is_never_a_pass_and_faults_are_independent() {
        let mut engine = EngineStatus::default();
        let result = report(&engine, true, Evidence::default());
        assert_eq!(result["missingSamples"], true);
        assert_eq!(result["findings"], json!([]));
        engine.phase = EnginePhase::Failed;
        let v = report(
            &engine,
            false,
            Evidence {
                loss: Some(2.0),
                dns: Some(true),
                ..Evidence::default()
            },
        );
        assert_eq!(v["findings"].as_array().unwrap().len(), 3);
        assert!(!fresh("1970-01-01T00:00:00Z"));
    }
}
