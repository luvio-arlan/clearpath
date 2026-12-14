//! Reality 抗量子握手（X25519MLKEM768）两端对齐。
//! 订阅里的 `support-x25519mlkem768` 决定客户端是否发送混合密钥，服务端 Xray 版本决定能否接受；
//! 两端不一致时 Reality 鉴权会静默失败（端口有包、流量为 0），只改一端（如单独降级 Xray）正是常见误修。
use super::parser::{parse_subscription_content, InternalProxy};
use crate::storage;
use yaml_serde::Value;

const PQ_KEY: &str = "support-x25519mlkem768";

/// Reality 节点是否开启 MLKEM；非 Reality 节点返回 None。
fn proxy_pq(p: &InternalProxy) -> Option<bool> {
    let root: Value = yaml_serde::from_str(&p.clash_yaml).ok()?;
    let map = root.as_sequence().and_then(|s| s.first()).unwrap_or(&root).as_mapping()?;
    let reality = map.get("reality-opts")?.as_mapping()?;
    let flag = reality.get(PQ_KEY).or_else(|| map.get(PQ_KEY));
    Some(flag.and_then(Value::as_bool) == Some(true))
}

/// 统计指向 `host` 的 Reality 节点：（开启 MLKEM 数，未开启数）。
pub fn count_for_host<'a>(host: &str, proxies: impl IntoIterator<Item = &'a InternalProxy>) -> (usize, usize) {
    proxies
        .into_iter()
        .filter(|p| p.server.eq_ignore_ascii_case(host))
        .filter_map(proxy_pq)
        .fold((0, 0), |(on, off), pq| if pq { (on + 1, off) } else { (on, off + 1) })
}

/// 扫描本机全部订阅；阻塞读盘，须在 spawn_blocking 中调用。
pub fn scan_host(host: &str) -> (usize, usize) {
    storage::load_subscriptions_meta()
        .iter()
        .filter_map(|meta| storage::load_profile_raw(&meta.id).and_then(|raw| parse_subscription_content(&raw)).ok())
        .map(|parsed| count_for_host(host, &parsed.proxies))
        .fold((0, 0), |(a, b), (on, off)| (a + on, b + off))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proxy(server: &str, yaml: &str) -> InternalProxy {
        InternalProxy {
            name: "n".into(),
            protocol: "vless".into(),
            server: server.into(),
            port: 443,
            flag: String::new(),
            city: String::new(),
            isp_tag: String::new(),
            clash_yaml: yaml.into(),
        }
    }

    #[test]
    fn counts_reality_nodes_by_mlkem_flag_for_the_host_only() {
        let list = [
            proxy("1.2.3.4", r#"  - {"type":"vless","reality-opts":{"public-key":"k","support-x25519mlkem768":true}}"#),
            proxy("1.2.3.4", "  - name: b\n    type: vless\n    reality-opts:\n      public-key: k\n"),
            proxy("1.2.3.4", r#"  - {"type":"trojan","tls":true}"#),
            proxy("5.6.7.8", r#"  - {"type":"vless","reality-opts":{"support-x25519mlkem768":true}}"#),
        ];
        assert_eq!(count_for_host("1.2.3.4", &list), (1, 1));
        assert_eq!(count_for_host("9.9.9.9", &list), (0, 0));
    }
}
