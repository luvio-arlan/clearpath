use crate::models::{AuditItem, AuditReport, NodeConfig};
use crate::ssh::{self, SshMode};
use std::collections::HashMap;
use std::time::Duration;

const AUDIT_SCRIPT: &str = r#"
export LC_ALL=C
set -f
dev=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
echo "QDISC=$(tc qdisc show dev "$dev" 2>/dev/null | awk '/ root( |$)/ {print; exit}')"
echo "QDISC_SVC=$(systemctl is-enabled vps-fq-qdisc.service 2>/dev/null)"
echo "CC=$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null)"
echo "TFO=$(sysctl -n net.ipv4.tcp_fastopen 2>/dev/null)"
echo "ECN=$(sysctl -n net.ipv4.tcp_ecn 2>/dev/null)"
echo "KEEPALIVE=$(sysctl -n net.ipv4.tcp_keepalive_time 2>/dev/null)"
echo "INITCWND=$(ip -o route show default | awk '{for (i = 1; i < NF; i++) if ($i == "initcwnd") { print $(i + 1); exit }}')"
echo "CT_LOOSE=$(sysctl -n net.netfilter.nf_conntrack_tcp_loose 2>/dev/null)"
echo "REORDER=$(sysctl -n net.ipv4.tcp_reordering 2>/dev/null)"
echo "MEM_KB=$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo 2>/dev/null)"
echo "RMEM_MAX=$(sysctl -n net.core.rmem_max 2>/dev/null)"
echo "WMEM_MAX=$(sysctl -n net.core.wmem_max 2>/dev/null)"
echo "XUI=$(systemctl is-active x-ui 2>/dev/null)"
echo "SINGBOX=$(systemctl is-active sing-box 2>/dev/null)"
echo "UFW=$(ufw status 2>/dev/null | head -n 1)"
# Inspect effective root policy for this connection, including Match rules.
set -- $SSH_CONNECTION
auth=
if [ "$#" -eq 4 ]; then
  auth=$(sshd -T -C "user=root,host=$1,addr=$1,laddr=$3,lport=$4" 2>/dev/null) || auth=
fi
printf '%s\n' "$auth" | awk '
  $1=="passwordauthentication" {p=$2}
  $1=="kbdinteractiveauthentication" || $1=="challengeresponseauthentication" {k=$2}
  $1=="permitrootlogin" {r=$2}
  END {print "SSH_AUTH=" p "," k "," r}'
echo "SWAP=$(swapon --show --noheadings 2>/dev/null | wc -l)"
F2B=$(fail2ban-client status sshd 2>/dev/null)
echo "F2B_CUR=$(printf '%s\n' "$F2B" | awk -F: '/Currently banned/ {gsub(/ /,"",$2); print $2}')"
echo "F2B_TOT=$(printf '%s\n' "$F2B" | awk -F: '/Total banned/ {gsub(/ /,"",$2); print $2}')"
DNS_BAD=""; DNS_TOTAL=0
for ns in $(awk '/^nameserver/ {print $2}' /etc/resolv.conf 2>/dev/null); do
  DNS_TOTAL=$((DNS_TOTAL + 1))
  if command -v python3 >/dev/null 2>&1; then
    python3 -I -c '
import socket, struct, sys
ns = sys.argv[1]
q = struct.pack(">HHHHHH", 0x4E49, 0x0100, 1, 0, 0, 0) + b"\x03www\x06google\x03com\x00" + struct.pack(">HH", 1, 1)
for _ in range(2):
    s = socket.socket(socket.AF_INET6 if ":" in ns else socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(1)
    try:
        s.connect((ns, 53)); s.send(q); reply = s.recv(512)
        if len(reply) >= 12 and reply[:2] == q[:2] and reply[2] & 128 and not reply[3] & 15:
            sys.exit(0)
    except OSError:
        pass
    finally:
        s.close()
sys.exit(1)
' "$ns" >/dev/null 2>&1 || DNS_BAD="$DNS_BAD $ns"
  elif command -v dig >/dev/null 2>&1; then
    dig +time=1 +tries=2 @"$ns" www.google.com A 2>/dev/null | grep -q 'status: NOERROR,' || DNS_BAD="$DNS_BAD $ns"
  else
    DNS_BAD="unknown"; break
  fi
done
echo "DNS_TOTAL=$DNS_TOTAL"
echo "DNS_BAD=$DNS_BAD"
echo "DNS_ROTATE=$(grep -c '^options.*rotate' /etc/resolv.conf 2>/dev/null)"
BT_BLOCK=unknown
if command -v python3 >/dev/null 2>&1; then
  BT_BLOCK=$(python3 -I -c '
import json, sqlite3, subprocess
has_bt = lambda v: v == "bittorrent" or (isinstance(v, list) and "bittorrent" in v)
def check_xray():
    try: cfg = json.load(open("/usr/local/x-ui/bin/config.json"))
    except FileNotFoundError:
        with sqlite3.connect("file:/etc/x-ui/x-ui.db?mode=ro", uri=True) as con:
            row = con.execute("SELECT value FROM settings WHERE key=? LIMIT 1", ("xrayTemplateConfig",)).fetchone()
            cfg = json.loads(row[0])
    blocked = {o["tag"] for o in cfg.get("outbounds", []) if o.get("protocol") == "blackhole" and o.get("tag")}
    return int(any(has_bt(r.get("protocol")) and r.get("outboundTag") in blocked for r in cfg.get("routing", {}).get("rules", []) if isinstance(r, dict)))
def check_singbox():
    cfg = json.load(open("/etc/sing-box/config.json"))
    blocked = {o["tag"] for o in cfg.get("outbounds", []) if o.get("type") == "block" and o.get("tag")}
    return int(any(has_bt(r.get("protocol")) and (r.get("action") == "reject" or r.get("outbound") in blocked) for r in cfg.get("route", {}).get("rules", []) if isinstance(r, dict)))
xui_up = subprocess.run(["systemctl", "is-active", "--quiet", "x-ui"]).returncode == 0
for fn in ((check_xray, check_singbox) if xui_up else (check_singbox, check_xray)):
    try: print(fn()); break
    except Exception: pass
' 2>/dev/null)
fi
echo "BT_BLOCK=${BT_BLOCK:-unknown}"
XRAY_BIN=$(find /usr/local/x-ui/bin -maxdepth 1 -type f -name 'xray-linux-*' 2>/dev/null | head -n 1)
echo "XRAY_VER=$([ -n "$XRAY_BIN" ] && "$XRAY_BIN" version 2>/dev/null | awk 'NR == 1 {print $2}')"
"#;

/// Xray 自该版本起 Reality 要求客户端启用 X25519MLKEM768；低于它的服务端又无法接受 MLKEM 握手。
/// 两端必须一致：服务端 >= 该版本 ⇔ 订阅节点开启 `support-x25519mlkem768`。
const XRAY_MLKEM_MIN: (u32, u32, u32) = (26, 9, 8);

fn failed_report(node: &NodeConfig, error: String) -> AuditReport {
    AuditReport {
        node_id: node.id.clone(),
        checked_at: crate::clock::now_rfc3339(),
        score: 0,
        fail2ban_banned_total: None,
        fail2ban_banned_current: None,
        items: Vec::new(),
        error: Some(error),
    }
}

fn item(
    key: &str,
    label: &str,
    passed: impl Into<Option<bool>>,
    actual: String,
    expected: &str,
    severity: &str,
) -> AuditItem {
    AuditItem {
        key: key.into(),
        label: label.into(),
        passed: passed.into(),
        actual,
        expected: expected.into(),
        severity: severity.into(),
    }
}

fn dns_health(kv: &HashMap<String, String>) -> (Option<bool>, String) {
    let total: u32 = kv.get("DNS_TOTAL").and_then(|s| s.parse().ok()).unwrap_or(0);
    let bad = kv.get("DNS_BAD").map(|s| s.trim()).unwrap_or_default();
    let rotate = kv
        .get("DNS_ROTATE")
        .is_some_and(|s| s.trim() != "0" && !s.trim().is_empty());
    if bad == "unknown" {
        return (None, "未探测（VPS 缺少 python3 / dig）".into());
    }
    if total == 0 {
        return (Some(false), "resolv.conf 未配置 nameserver".into());
    }
    if bad.is_empty() {
        return (Some(true), format!("{total} 个上游均可达"));
    }
    let rotate_note = if rotate {
        " · rotate 放大为约 1/3 解析卡顿"
    } else {
        ""
    };
    (Some(false), format!("不可达：{bad}{rotate_note}"))
}

fn initcwnd_health(raw: &str) -> (Option<bool>, String) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (Some(true), "默认 (10)".into());
    }
    match trimmed.parse::<u32>() {
        Ok(n) if n <= 64 => (Some(true), format!("{n}")),
        Ok(n) => (Some(false), format!("{n} (首 RTT 突发易丢包)")),
        Err(_) => (None, trimmed.into()),
    }
}

fn conntrack_loose_health(raw: &str) -> (Option<bool>, String) {
    match raw.trim() {
        "1" => (Some(true), "1 (放行乱序重连)".into()),
        "0" => (Some(false), "0 (UFW 易误丢正常包)".into()),
        _ => (None, "未加载 conntrack".into()),
    }
}

fn reordering_health(raw: &str) -> (Option<bool>, String) {
    match raw.trim().parse::<u32>() {
        Ok(n) if n <= 16 => (Some(true), format!("{n}")),
        Ok(n) => (Some(false), format!("{n} (拖慢丢包恢复)")),
        Err(_) => (None, "未探测".into()),
    }
}

fn socket_buf_health(kv: &HashMap<String, String>) -> (Option<bool>, String) {
    let (Ok(rmem), Ok(wmem)) = (
        kv.get("RMEM_MAX").map(|s| s.trim()).unwrap_or_default().parse::<u64>(),
        kv.get("WMEM_MAX").map(|s| s.trim()).unwrap_or_default().parse::<u64>(),
    ) else {
        return (None, "未探测".into());
    };
    let max_bytes = rmem.max(wmem);
    let max_mb = max_bytes / (1024 * 1024);
    let mem_kb = kv.get("MEM_KB").and_then(|s| s.trim().parse::<u64>().ok());
    let small_mem = mem_kb.is_some_and(|kb| kb <= 1_572_864);
    if small_mem && max_bytes > 33_554_432 {
        (Some(false), format!("{max_mb} MB (1GB 内存过高易坍塌)"))
    } else {
        (Some(true), format!("{max_mb} MB"))
    }
}

fn parse_xray_version(raw: &str) -> Option<(u32, u32, u32)> {
    let mut parts = raw.trim().trim_start_matches('v').split('.').map(|p| p.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??, parts.next().flatten().unwrap_or(0)))
}

fn daemon_health(kv: &HashMap<String, String>) -> (bool, &'static str, Option<bool>, String) {
    let xui = kv.get("XUI").map(|s| s.trim()).unwrap_or_default();
    let sb = kv.get("SINGBOX").map(|s| s.trim()).unwrap_or_default();
    match (xui == "active", sb == "active") {
        (true, true) => (false, "3x-ui / Xray 守护进程", Some(true), "3x-ui + sing-box (active)".into()),
        (true, false) => (false, "3x-ui / Xray 守护进程", Some(true), "active".into()),
        (false, true) => (true, "sing-box 守护进程", Some(true), "sing-box (active)".into()),
        (false, false) => (false, "3x-ui / Xray 守护进程", Some(false), [xui, sb, "inactive"].into_iter().find(|s| !s.is_empty()).unwrap_or("inactive").into()),
    }
}

/// 服务端 Xray 版本与本机订阅 `support-x25519mlkem768` 是否对齐；只改一端（如单独降级 Xray）即握手静默失败。
fn reality_pq_health(kv: &HashMap<String, String>) -> (Option<bool>, String) {
    let raw = kv.get("XRAY_VER").map(|s| s.trim()).unwrap_or_default();
    let Some(ver) = parse_xray_version(raw) else {
        let msg = if kv.get("XUI").map(|s| s.trim()) != Some("active") && kv.get("SINGBOX").map(|s| s.trim()) == Some("active") {
            "纯 sing-box 落地，不适用 Reality MLKEM"
        } else {
            "未识别 Xray 版本"
        };
        return (None, msg.into());
    };
    let count = |k: &str| kv.get(k).and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
    let (on, off) = (count("CLIENT_PQ_ON"), count("CLIENT_PQ_OFF"));
    if on + off == 0 {
        return (None, format!("Xray {raw} · 本机无该主机 Reality 节点，未比对"));
    }
    if ver >= XRAY_MLKEM_MIN {
        if off > 0 {
            return (Some(false), format!("Xray {raw} 要求 MLKEM，但 {off} 个节点未开启 support-x25519mlkem768"));
        }
        return (Some(true), format!("Xray {raw} · 订阅已开启 MLKEM"));
    }
    if on > 0 {
        return (
            Some(false),
            format!("Xray {raw} 不支持 MLKEM，但 {on} 个节点开启了 support-x25519mlkem768；升级 Xray，勿只降级服务端"),
        );
    }
    (Some(true), format!("Xray {raw} · 订阅未开启 MLKEM"))
}

fn ssh_auth_health(raw: &str) -> (Option<bool>, String) {
    let mut risks = Vec::new();
    let mut complete = true;
    for (i, value) in raw.split(',').enumerate() {
        match (i, value) {
            (0, "yes") => risks.push("允许密码认证"),
            (1, "yes") => risks.push("允许键盘交互认证"),
            (2, "yes") => risks.push("未限制 root 登录方式"),
            (0..=2, "no") | (2, "without-password" | "prohibit-password" | "forced-commands-only") => {}
            _ => complete = false,
        }
    }
    if !risks.is_empty() {
        (Some(false), risks.join(" · "))
    } else if complete && raw.split(',').count() == 3 {
        (Some(true), "已限制 root 登录并关闭密码与键盘交互认证".into())
    } else {
        (None, "无法核验 sshd 生效配置".into())
    }
}

fn build_items(kv: &HashMap<String, String>) -> Vec<AuditItem> {
    let get = |k: &str| kv.get(k).cloned().unwrap_or_default();
    let qdisc = get("QDISC");
    let has_fq = qdisc.contains("qdisc fq ");
    let keepalive: u64 = get("KEEPALIVE").parse().unwrap_or(7200);
    let ufw = get("UFW").to_lowercase();
    let swap_cnt: u32 = get("SWAP").parse().unwrap_or(0);
    let f2b_cur = get("F2B_CUR").parse::<u64>().ok();
    let f2b_tot = get("F2B_TOT").parse::<u64>().ok();
    let (bt_block, bt_actual) = match get("BT_BLOCK").as_str() {
        "1" => (Some(true), "已拦截"),
        "0" => (Some(false), "未配置"),
        _ => (None, "无法核验"),
    };
    let (pure_singbox, daemon_label, daemon_ok, daemon_actual) = daemon_health(kv);
    let (auth_ok, auth_actual) = ssh_auth_health(&get("SSH_AUTH"));
    let (dns_ok, dns_actual) = dns_health(kv);
    let (initcwnd_ok, initcwnd_actual) = initcwnd_health(&get("INITCWND"));
    let (ct_loose_ok, ct_loose_actual) = conntrack_loose_health(&get("CT_LOOSE"));
    let (reorder_ok, reorder_actual) = reordering_health(&get("REORDER"));
    let (buf_ok, buf_actual) = socket_buf_health(kv);
    let (pq_ok, pq_actual) = reality_pq_health(kv);

    vec![
        item(
            "qdisc",
            "网卡队列 FQ (Fair Queue)",
            has_fq,
            match (has_fq, get("QDISC_SVC") == "enabled") {
                (true, true) => "fq (已持久化)".into(),
                (true, false) => "fq".into(),
                _ => qdisc,
            },
            "fq",
            "critical",
        ),
        item(
            "bbr",
            "TCP 拥塞控制算法",
            get("CC") == "bbr",
            get("CC"),
            "bbr",
            "critical",
        ),
        item(
            "tfo",
            "TCP Fast Open (防 SYN 黑洞)",
            get("TFO") == "0",
            get("TFO"),
            "0 (禁用)",
            "warn",
        ),
        item(
            "ecn",
            "TCP ECN (防运营商丢包)",
            get("ECN") == "0",
            get("ECN"),
            "0 (禁用)",
            "warn",
        ),
        item(
            "keepalive",
            "TCP Keepalive 保活周期",
            keepalive <= 180,
            format!("{keepalive}s"),
            "120s",
            "warn",
        ),
        item(
            "initcwnd",
            "默认路由初始拥塞窗口 (防首 RTT 爆丢)",
            initcwnd_ok,
            initcwnd_actual,
            "默认或 <= 64",
            "critical",
        ),
        item(
            "conntrack_loose",
            "Conntrack 乱序宽容 (防 UFW 误丢业务包)",
            ct_loose_ok,
            ct_loose_actual,
            "1",
            "critical",
        ),
        item(
            "tcp_reordering",
            "TCP 乱序重传阈值",
            reorder_ok,
            reorder_actual,
            "3 (<= 16)",
            "warn",
        ),
        item(
            "socket_buf",
            "Socket 缓冲上限 (防小内存坍塌)",
            buf_ok,
            buf_actual,
            "<= 32 MB (1GB 推荐 16 MB)",
            "warn",
        ),
        item(
            "xui",
            daemon_label,
            daemon_ok,
            daemon_actual,
            "active",
            "critical",
        ),
        item(
            "reality_pq",
            "Reality 抗量子握手两端对齐",
            pq_ok,
            pq_actual,
            "Xray >= 26.9.8 ⇔ 订阅开启 support-x25519mlkem768",
            "critical",
        ),
        item(
            "ufw",
            "UFW 最小暴露防火墙",
            ufw.contains("active") && !ufw.contains("inactive"),
            get("UFW"),
            "Status: active",
            "critical",
        ),
        item(
            "ssh_auth",
            "SSH 认证策略（当前来源的 root 会话）",
            auth_ok,
            auth_actual,
            "关闭密码和键盘交互认证，限制 root 登录",
            "critical",
        ),
        item(
            "dns",
            "DNS 上游可达性 (防握手 2s 卡顿)",
            dns_ok,
            dns_actual,
            "仅保留可达上游 · timeout:1",
            "critical",
        ),
        item(
            "swap",
            "小内存 Swap 防 OOM 保护",
            swap_cnt > 0,
            if swap_cnt > 0 {
                "已启用".into()
            } else {
                "未配置".into()
            },
            "至少一个活动交换区",
            "info",
        ),
        item(
            "fail2ban",
            "Fail2ban SSH 防爆破",
            f2b_tot.is_some(),
            match (f2b_cur, f2b_tot) {
                (Some(c), Some(t)) => format!("运行中（当前封禁 {c} / 累计 {t}）"),
                _ => "未检测到 sshd jail".into(),
            },
            "sshd jail active",
            "warn",
        ),
        item(
            "bt_block",
            if pure_singbox { "sing-box 路由防 BT 污染" } else { "Xray 路由防 BT 污染" },
            bt_block,
            bt_actual.into(),
            if pure_singbox { "bittorrent -> reject" } else { "bittorrent -> blocked" },
            "warn",
        ),
    ]
}

fn audit_score(items: &[AuditItem]) -> u32 {
    let checked = items.iter().filter(|i| i.passed.is_some()).count();
    let passed = items.iter().filter(|i| i.passed == Some(true)).count();
    ((passed * 100 + checked / 2).checked_div(checked).unwrap_or(0)) as u32
}

/// `client_pq`：本机订阅中指向该主机的 Reality 节点（开启 MLKEM 数，未开启数）。
pub async fn run_ssh_audit(node: &NodeConfig, client_pq: (usize, usize)) -> AuditReport {
    let cmd = match ssh::command(node, SshMode::Multiplexed { persist_secs: 180 }, &[], AUDIT_SCRIPT) {
        Ok(cmd) => cmd,
        Err(_) => return failed_report(node, "SSH 主机或用户名无效".into()),
    };
    let output = match ssh::run_output_bounded(cmd, Duration::from_secs(16), 256 * 1024).await {
        Ok(out) => out,
        Err(e) => return failed_report(node, e),
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return failed_report(
            node,
            ssh::format_failure(output.status.code(), &stderr, "完成主机体检"),
        );
    }

    let Some(kv) = parse_probe_fields(
        &output.stdout,
        &[
            "QDISC",
            "QDISC_SVC",
            "CC",
            "TFO",
            "ECN",
            "KEEPALIVE",
            "INITCWND",
            "CT_LOOSE",
            "REORDER",
            "MEM_KB",
            "RMEM_MAX",
            "WMEM_MAX",
            "XUI",
            "SINGBOX",
            "UFW",
            "SSH_AUTH",
            "SWAP",
            "F2B_CUR",
            "F2B_TOT",
            "DNS_TOTAL",
            "DNS_BAD",
            "DNS_ROTATE",
            "BT_BLOCK",
            "XRAY_VER",
        ],
    ) else {
        return failed_report(node, "SSH 体检响应格式无效".into());
    };
    let mut kv = kv;
    kv.insert("CLIENT_PQ_ON".into(), client_pq.0.to_string());
    kv.insert("CLIENT_PQ_OFF".into(), client_pq.1.to_string());
    let items = build_items(&kv);
    let score = audit_score(&items);

    AuditReport {
        node_id: node.id.clone(),
        checked_at: crate::clock::now_rfc3339(),
        score,
        fail2ban_banned_total: kv.get("F2B_TOT").and_then(|s| s.parse().ok()),
        fail2ban_banned_current: kv.get("F2B_CUR").and_then(|s| s.parse().ok()),
        items,
        error: None,
    }
}

pub(crate) fn parse_probe_fields(stdout: &[u8], required: &[&str]) -> Option<HashMap<String, String>> {
    let mut fields = HashMap::new();
    for (key, value) in std::str::from_utf8(stdout)
        .ok()?
        .lines()
        .filter_map(|line| line.split_once('='))
    {
        if !required.contains(&key) {
            continue;
        }
        let value = value.trim_matches([' ', '\t']);
        if value.len() > 8192 || value.chars().any(char::is_control) || fields.contains_key(key) {
            return None;
        }
        fields.insert(key.to_string(), value.to_string());
    }
    (fields.len() == required.len()).then_some(fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kv(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn dns_health_flags_unreachable_upstream_and_rotate() {
        let (ok, actual) = dns_health(&kv(&[("DNS_TOTAL", "3"), ("DNS_BAD", " 1.0.0.1"), ("DNS_ROTATE", "1")]));
        assert_eq!(ok, Some(false));
        assert!(actual.contains("1.0.0.1") && actual.contains("rotate"));

        let (ok, actual) = dns_health(&kv(&[("DNS_TOTAL", "2"), ("DNS_BAD", ""), ("DNS_ROTATE", "0")]));
        assert_eq!(ok, Some(true));
        assert!(actual.contains('2'));

        assert_eq!(dns_health(&kv(&[("DNS_TOTAL", "1"), ("DNS_BAD", "unknown")])).0, None);
        assert_eq!(dns_health(&kv(&[("DNS_TOTAL", "0"), ("DNS_BAD", "")])).0, Some(false));
    }

    #[test]
    fn probe_records_require_unique_complete_fields_and_allow_banners() {
        let required = &["CC", "ECN"];
        assert!(parse_probe_fields(b"BANNER=x\nCC=bbr\nECN=", required).is_some());
        assert!(parse_probe_fields(b"CC=bbr\nCC=other\nECN=1", required).is_none());
        assert!(parse_probe_fields(b"CC=bbr", required).is_none());
    }

    fn baseline_kv(overrides: &[(&str, &str)]) -> HashMap<String, String> {
        let mut map = kv(&[
            ("QDISC", "qdisc fq 8001: root;"), ("QDISC_SVC", "enabled"), ("CC", "bbr"),
            ("TFO", "0"), ("ECN", "0"), ("KEEPALIVE", "120"), ("INITCWND", ""),
            ("CT_LOOSE", "1"), ("REORDER", "3"), ("MEM_KB", "996000"),
            ("RMEM_MAX", "16777216"), ("WMEM_MAX", "16777216"), ("XUI", "active"),
            ("UFW", "Status: active"), ("SSH_AUTH", "no,no,without-password"), ("SWAP", "1"),
            ("F2B_CUR", "0"), ("F2B_TOT", "12"), ("DNS_TOTAL", "2"), ("DNS_BAD", ""),
            ("BT_BLOCK", "1"), ("XRAY_VER", "26.11.9"), ("CLIENT_PQ_ON", "2"), ("CLIENT_PQ_OFF", "0"),
        ]);
        for (k, v) in overrides {
            map.insert((*k).to_string(), (*v).to_string());
        }
        map
    }

    #[test]
    fn audit_items_cover_kernel_firewall_and_dns_baseline() {
        let items = build_items(&baseline_kv(&[]));
        assert_eq!(items.len(), 17);
        assert!(items.iter().all(|i| i.passed == Some(true)), "{items:?}");
        assert_eq!(items[0].actual, "fq (已持久化)");
        assert_eq!(items.last().unwrap().key, "bt_block");
        assert_eq!(items.last().unwrap().actual, "已拦截");

        let unblocked = build_items(&kv(&[("BT_BLOCK", "0")]));
        let bt_item = unblocked.iter().find(|i| i.key == "bt_block").unwrap();
        assert_eq!(bt_item.passed, Some(false));
        assert_eq!(bt_item.actual, "未配置");
    }

    #[test]
    fn template_override_traps_are_flagged_and_large_ram_buffers_pass() {
        let bad = build_items(&kv(&[
            ("INITCWND", "10000"),
            ("CT_LOOSE", "0"),
            ("REORDER", "300"),
            ("MEM_KB", "996000"),
            ("RMEM_MAX", "67108864"),
            ("WMEM_MAX", "67108864"),
        ]));
        for key in ["initcwnd", "conntrack_loose", "tcp_reordering", "socket_buf"] {
            let entry = bad.iter().find(|i| i.key == key).unwrap();
            assert_eq!(entry.passed, Some(false), "expected {key} to fail: {entry:?}");
        }

        let big_ram = build_items(&kv(&[
            ("MEM_KB", "4194304"),
            ("RMEM_MAX", "67108864"),
            ("WMEM_MAX", "67108864"),
        ]));
        assert_eq!(big_ram.iter().find(|i| i.key == "socket_buf").unwrap().passed, Some(true));
    }

    #[test]
    fn reality_pq_flags_one_sided_xray_downgrade_or_upgrade() {
        let check = |ver: &str, on: &str, off: &str| {
            reality_pq_health(&kv(&[("XRAY_VER", ver), ("CLIENT_PQ_ON", on), ("CLIENT_PQ_OFF", off)])).0
        };
        // 3x-ui 订阅默认开 MLKEM，却把服务端单独降级：握手静默失败。
        assert_eq!(check("26.3.27", "1", "0"), Some(false));
        assert_eq!(check("26.11.9", "1", "0"), Some(true));
        // 新版服务端 + 未开 MLKEM 的旧订阅：同样失败。
        assert_eq!(check("26.9.8", "0", "1"), Some(false));
        assert_eq!(check("v25.3.6", "0", "2"), Some(true));
        assert_eq!(check("26.11.9", "0", "0"), None);
        assert_eq!(check("", "1", "0"), None);
    }

    #[test]
    fn effective_ssh_policy_distinguishes_risks_from_missing_data() {
        for raw in ["no,no,no", "no,no,prohibit-password", "no,no,forced-commands-only"] {
            assert_eq!(ssh_auth_health(raw).0, Some(true));
        }
        for raw in ["yes,no,yes", "no,yes,no", "no,no,yes", "yes,,"] {
            assert_eq!(ssh_auth_health(raw).0, Some(false));
        }
        for raw in ["", ",,", "no,no", "no,no,unknown"] {
            assert_eq!(ssh_auth_health(raw).0, None);
        }
    }

    #[test]
    fn unknown_dns_and_bt_are_excluded_from_the_score() {
        let items = build_items(&kv(&[("DNS_BAD", "unknown"), ("BT_BLOCK", "unknown"), ("CC", "bbr")]));
        assert_eq!(
            items
                .iter()
                .filter(|i| i.passed.is_none())
                .map(|i| i.key.as_str())
                .collect::<Vec<_>>(),
            ["conntrack_loose", "tcp_reordering", "socket_buf", "reality_pq", "ssh_auth", "dns", "bt_block"]
        );
        assert_eq!(audit_score(&items), 20);
    }

    #[test]
    fn pure_singbox_landing_host_scores_full_marks_and_fails_when_stopped() {
        let items = build_items(&baseline_kv(&[
            ("XUI", "inactive"), ("SINGBOX", "active"), ("XRAY_VER", ""), ("CLIENT_PQ_ON", "0"),
        ]));
        assert_eq!(audit_score(&items), 100);
        let by_key = |k: &str| items.iter().find(|i| i.key == k).unwrap();
        assert_eq!((by_key("xui").passed, by_key("xui").actual.as_str()), (Some(true), "sing-box (active)"));
        assert_eq!((by_key("bt_block").passed, by_key("bt_block").expected.as_str()), (Some(true), "bittorrent -> reject"));
        assert_eq!(by_key("reality_pq").passed, None);
        assert!(by_key("reality_pq").actual.contains("sing-box"));

        let broken = build_items(&kv(&[("XUI", "inactive"), ("SINGBOX", "inactive"), ("BT_BLOCK", "0")]));
        assert_eq!(broken.iter().find(|i| i.key == "xui").unwrap().passed, Some(false));
        assert_eq!(broken.iter().find(|i| i.key == "bt_block").unwrap().passed, Some(false));
    }
}
