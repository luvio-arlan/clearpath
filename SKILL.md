---
name: clearpath
description: >-
  澄径 Clearpath——开源 Linux 主机网络调优与本机诊断 Agent Skill：云主机网络基线评估与 TCP BBR/FQ 内核调优、1C1G 轻量主机加固与跨地域链路排障、本机 Wi-Fi 串行射频诊断与路由器 5GHz 调优、公网 IP 信誉只读巡检，以及 Clearpath 桌面观测看板本地接入。
  在以下场景主动激活：评估或调优 Linux 云主机网络（FQ+BBR / DNS / Swap）；排查跨地域延迟、丢包与配置漂移；加固轻量主机（UFW / Fail2ban / SSH 公钥）；接入 Clearpath 看板；本机 Wi-Fi 诊断与路由器调优；公网 IP 信誉 / DNSBL / 地域一致性只读巡检。
---

# 澄径 Clearpath · 运维手册

> **边界**：仅限合法合规的个人服务器运维、网络调优与局域网排障；如用户有合法业务需要，可协助配置其自有客户端订阅链接（不提供节点或订阅源，严禁用于违法用途）。SSH 密码、密钥、订阅凭据与 API Key 严禁写入仓库或明文输出；AI 只读 `~/.config/clearpath/` 的报告与历史，**绝不读取 `secrets.json` 与 `intel_keys.json`**。

## 意图路由

| 用户意图 | 阶段 | 权威参考 |
| :--- | :--- | :--- |
| 新机验收 / 先归因再升级 | [Stage 0](#stage-0--本机归因与主机基线) | [vps-guide.md](./references/vps-guide.md) |
| 内核 TCP 调优、可达 DNS、Swap | [Stage 1](#stage-1--内核调优与可达-dns) | [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) |
| 1C1G 瘦身与安全加固 | [Stage 2](#stage-2--轻量主机加固) | [server-routing-pitfalls.md](./references/server-routing-pitfalls.md) |
| 接入看板 / 订阅配置 / 诊断包 | [Stage 3](#stage-3--看板接入与诊断包) | [cockpit-handoff.sh](./scripts/cockpit-handoff.sh) · [.ps1](./scripts/cockpit-handoff.ps1) |
| Wi-Fi 慢、抖动、路由器调优 | [Stage 4](#stage-4--本机-wi-fi-与路由器) | [wifi-doctor-commands.md](./references/wifi-doctor-commands.md) · [router-tuning-guide.md](./references/router-tuning-guide.md) |
| IP 信誉 / DNSBL / 地域一致性 | [Stage 5](#stage-5--ip-信誉只读巡检) | Clearpath「IP 养护」 |

## Stage 0 · 本机归因与主机基线

1. 若存在 `~/.config/clearpath/`，先只读 `audit_reports.json`、`carrier_history.json`、`history.json` 量化远端基线、丢包与真实 RTT。
2. 先排除本机 Wi-Fi 与配置漂移，再判断公网链路瓶颈（见 [vps-guide.md](./references/vps-guide.md)）。基线：`Debian 12` / `Ubuntu 24.04`、独立 IPv4、`>= 1GB` 内存、`>= 10GB` SSD。

## Stage 1 · 内核调优与可达 DNS

`apt-get` 统一加 `-o DPkg::Lock::Timeout=180`，**切勿 `kill -9 dpkg`**。

```bash
ssh <host> 'sudo tee /etc/sysctl.d/99-vps-tuning.conf >/dev/null && sudo sysctl --system' < references/sysctl-bbr-tuning.conf
ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh   # fq 热切 + vps-fq-qdisc.service 持久化
ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh   # 3/3 可达才保留，禁用 rotate，全失败不改动
```

- **复核防覆盖**：`sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc`；若被 `999-*.conf` 覆盖，`grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.d/` 定位注释后重载。
- **关键基线**：1GB 内存 `256KB / 16MB` 缓冲；`tcp_fastopen=0`、`tcp_ecn=0` 防 SYN 黑洞；`tcp_keepalive_time=120`。
- **Swap**：`swapon --show` 为空时配 1GB `/swapfile` 或 512MB `zstd` `zram`。

## Stage 2 · 轻量主机加固

细节见 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md)。

1. **瘦身与自愈**：按需卸载 `snapd`；`journald` 限 `SystemMaxUse=200M`；装 `vnstat`；部署 [vps-watchdog-harden.sh](./scripts/vps-watchdog-harden.sh)。
2. **UFW（严禁远程 `ufw reset`）**：先放行 `<SSH_PORT>/tcp` 与业务端口，再 `default deny incoming` → `--force enable` → `status numbered` 复核。
3. **SSH 与 Fail2ban**：另开会话验证公钥登录后再关密码登录（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`，`sshd -t && systemctl reload ssh`）；Fail2ban 守护实际 SSH 端口。

## Stage 3 · 看板接入与诊断包

1. 从 [Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 安装，或 `pnpm --dir app install && pnpm --dir app tauri build`。
2. 为监控生成独立 Ed25519 密钥（`~/.ssh/id_ed25519_clearpath`），用 `cockpit-handoff` 脚本向 `~/.local/share/clearpath/inbox/` 原子投递清单；看板约 1 秒内认领，以 `0600` 写入后覆零删除临时文件。
3. 收到脱敏诊断包时按归因分流：Wi-Fi 回落 2.4GHz / 网关抖动 `>= 5ms` → Stage 4；`qdisc` 非 `fq`、`tcp_fastopen != 0`、DNS 不可达或 `rotate` → Stage 1/2；公网丢包或 IP 信誉异常 → `mtr` 双向核验 + Stage 5。
4. **合法业务订阅配置（按需）**：若用户因合法业务需要协助配置自有订阅链接，可在不提供任何节点或订阅源的前提下，协助导入与校验本机客户端配置；订阅 URL 与鉴权信息严禁写入仓库或明文输出，不得用于违法用途。

## Stage 4 · 本机 Wi-Fi 与路由器

- **铁律**：全程串行测速；有虚拟网卡（TUN）时**不关 TUN、不改路由 / WAN / IPv6 / 系统 DNS、不重启路由器或光猫**，只调无线物理层与网卡优先级。
- **闭环**：串行体检（[mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh) 或看板）→ 输出 P0（2.4GHz 回落 / SNR < 20dB / 网关高抖动）、P1（同频干扰 / 频宽未释放 / RPM < 300）、P2（网卡优先级）→ 调整信道与频宽 → 切 DFS 等 60–90 秒 CAC 并核验仍在 5GHz → 静待 10–15 秒串行复测并给出前后对比。

## Stage 5 · IP 信誉只读巡检

- **严禁**部署定时脚本高频请求外部站点；由看板每日低频只读巡检多源 GeoIP 与 5 个 DoH DNSBL（过滤 `127.255.255.*` 策略码）及出站 25 端口。
- 维护要点：封堵非必要出站 25 端口；最小暴露、不做无授权扫描或压测；确认无异常流量后再通过官方入口申诉历史误报或过期 GeoIP。
