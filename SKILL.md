---
name: clearpath
description: >-
  澄径 Clearpath——开源 Linux 主机网络调优、客户端自定义配置与本机诊断 Agent Skill：云主机网络基线评估与按内存分级 TCP BBR/FQ 内核调优、主机瘦身与安全加固、入口/落地解耦排障、用户自定义配置与 Clash/Mihomo 等主流订阅自由导入及规则覆写、本机 Wi-Fi 串行射频诊断与路由器 5GHz 调优、公网 IP 信誉只读巡检，以及 Clearpath 桌面观测看板本地接入。
  在以下场景主动激活：评估或调优 Linux 云主机网络（FQ+BBR / Conntrack / DNS / Swap）；排查跨地域延迟、丢包与配置漂移；加固轻量主机（UFW / Fail2ban / SSH 生效策略 / 自动安全更新）；自定义客户端配置或导入 Clash/Mihomo/Sing-box/V2Ray 等主流订阅；接入 Clearpath 看板；本机 Wi-Fi 诊断与路由器调优；公网 IP 信誉 / DNSBL / 地域一致性只读巡检。
---

# 澄径 Clearpath · 运维手册

> **边界**：永远以用户合法需求为先，支持个人服务器运维、网络调优、局域网排障，以及**用户自定义客户端配置与自由导入 Clash（Mihomo）/ Sing-box / V2Ray 等主流自有订阅**（不内置或提供远端节点与订阅源，严禁用于违法用途）。SSH 密码、密钥、订阅 URL、节点凭据与 API Key 严禁写入仓库或明文输出；AI 只读 `~/.config/clearpath/` 的报告与历史，**绝不读取 `secrets.json`、`intel_keys.json` 与 `webdav.json`**。

## 意图路由

| 用户意图 | 阶段 | 权威参考 |
| :--- | :--- | :--- |
| 新机验收 / 入口落地解耦 / 先归因再换机 | [Stage 0](#stage-0--本机归因与主机基线) | [linux-host-guide.md §一](./references/linux-host-guide.md#一基线验收与架构解耦) |
| 内核 BBR/FQ 调优、Conntrack 持久化、可达 DNS、Swap | [Stage 1](#stage-1--内核调优与可达-dns) | [vps-kernel-tune.sh](./scripts/vps-kernel-tune.sh) · [主机调优与回滚](./references/linux-host-guide.md#二内核网络调优与防重启回退) |
| 主机瘦身、看门狗自愈、UFW / SSH / Fail2ban / 自动安全更新 | [Stage 2](#stage-2--瘦身自愈与安全加固) | [linux-host-guide.md §三](./references/linux-host-guide.md#三系统瘦身自愈与安全加固) |
| 看板接入、订阅导入、服务端分流、ForceIPv4、Hysteria2 限速、双栈防泄露 | [Stage 3](#stage-3--看板接入入口落地与双栈规范) | [linux-host-guide.md §四](./references/linux-host-guide.md#四入口--落地与双栈接入规范) · [compose/](./app/src-tauri/src/subscription/compose/mod.rs) |
| Wi-Fi 慢、抖动、Bufferbloat、路由器 5GHz 调优 | [Stage 4](#stage-4--本机-wi-fi-与路由器) | [wifi-router-guide.md](./references/wifi-router-guide.md) |
| IP 信誉 / DNSBL / 地域一致性 | [Stage 5](#stage-5--ip-信誉只读巡检) | Clearpath「IP 养护」 |

## Stage 0 · 本机归因与主机基线

三网波动或手机空闲断流，先按[回程与空闲连接复核](./references/linux-host-guide.md#回程与空闲连接复核)分段测入口与落地，用[只读传输统计](./scripts/vps-transport-window.sh)对照业务时段的重传和超时。

1. 若存在 `~/.config/clearpath/`，先只读 `audit_reports.json`、`carrier_history.json`、`history.json` 量化远端基线、丢包与真实 RTT。
2. 多条旧连接同时中断时，先用 `bash scripts/mac-wifi-diag.sh --dns-timeline 6` 对齐 DNS 无响应、无线重关联和连接重置。出口告警分别验证首选、备用、映射域名和业务域名，见[分流复核](./references/linux-host-guide.md#出口探测不一致时如何复核)。
3. 先排除本机 Wi-Fi 与配置漂移，再判断公网瓶颈；新机先核对退款/流量条款并只读验 IP 原生归属与 DNSBL，再用物理网卡串行双向测速（确认落地机是否存在不对称限速）。风控敏感域采用「优化入口 + 同城洁净落地」解耦并手动切异构热备（见 [linux-host-guide.md §一](./references/linux-host-guide.md#一基线验收与架构解耦)）。

## Stage 1 · 内核调优与可达 DNS

先按[已有主机检查与回滚](./references/linux-host-guide.md#1-已接入主机先做只读检查)确认目标、权限、主机指纹和业务角色。从备用机开始，逐台串行，不使用未经核验的旧档案或历史节点。v12.0.2 以前的脚本会忽略参数，先确认版本。

```bash
ssh "$HOST" 'sh -s -- --check' < scripts/vps-kernel-tune.sh
ssh "$HOST" 'sh -s -- --check' < scripts/vps-fq-persist.sh
ssh "$HOST" 'sh -s -- --check' < scripts/vps-dns-harden.sh
ssh "$HOST" 'sh -s -- 60' < scripts/vps-transport-window.sh
```

- 先区分握手、业务重传、超时、内存压力及 UDP 缓冲错误。空闲或低流量时补测同一连接静置 60 秒后的首个请求。按[量化验收方法](./references/linux-host-guide.md#4-量化验收方法)记录改前、改后、保留或回退依据。
- 已是 `fq` 且旧版服务已启用时，`--guard-only` 只升级队列保护，不热切网卡。出现多出口、自定义整形、管理权限不足或指纹不符就停止写入，记录具体原因。
- 有证据需要变更时才按指南应用对应项。内核脚本不带参数会写入。保留独立 SSH 会话和回滚目录，核对实际队列、服务和业务。未经维护安排不重启主机，不改本机网络。`apt-get` 加 `-o DPkg::Lock::Timeout=180`，切勿 `kill -9 dpkg`。
- 用户要求同步云端时，按原档案就地更新逐机结果并回读。项目仅保留通用流程，禁止写入连接信息。

## Stage 2 · 瘦身、自愈与安全加固

细节见 [linux-host-guide.md §三](./references/linux-host-guide.md#三系统瘦身自愈与安全加固)。

1. **瘦身与自动安全更新**：按需停用 `snapd`、`multipathd`、`exim4`（LSB 需 `stop + update-rc.d disable + mask`）及错误 `tuned` 覆盖；`journald` 限 `SystemMaxUse=200M`；装 `vnstat`；启用仅安全补丁且 `Automatic-Reboot "false"` 的 `unattended-upgrades`。
2. **防火墙与落地隔离（严禁远程 `ufw reset`）**：先放行云商外层安全组再改端口；机内先放行 `<SSH_PORT>/tcp` 与业务端口，封禁出站 `25/tcp`，再 `default deny incoming` → `--force enable`。落地机业务端口仅对入口 IP 放行，测端口封闭须绕开本机 TUN 绑定物理网卡。
3. **SSH 与 Fail2ban**：独立公钥会话验通后关密码与键盘交互认证，备份移除镜像遗留的 `PermitRootLogin yes` / `PasswordAuthentication yes` 片段，用 `sshd -T -C` 核验连接态生效值；Fail2ban 守护实际 SSH 端口，保持 `mode = normal`（严禁 `aggressive`，避免把看板周期性 TCP 探活误判为暴力扫描封禁出口 IP）并启用递增封禁（`bantime.increment = true`、`maxtime = 1w`）。

## Stage 3 · 看板接入、入口落地与双栈规范

细节与验收清单见 [linux-host-guide.md §四](./references/linux-host-guide.md#四入口--落地与双栈接入规范)。

1. 安装 Clearpath（[Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 或源码构建），用独立 Ed25519 密钥与 [cockpit-handoff.sh](./scripts/cockpit-handoff.sh) 原子接入（`3x-ui >= 3.12` 必带经 `200` 实测的 Bearer `apiToken`）。
2. 收到脱敏诊断包按归因分流：Wi-Fi 回落 / 网关抖动 `>= 5ms` → Stage 4；`qdisc` / `initcwnd` / `conntrack` / DNS 异常 → Stage 1–2；公网丢包或 IP 异常 → 双向 `mtr` + Stage 5。
3. **自定义配置与入口/落地要点**：
   - 自由管理用户自有 Clash（Mihomo）/ Sing-box / V2Ray / Xray / Surge 订阅；Clearpath 合成引擎自动处理 DoH 引导 `hosts`、Fake-IP 白名单、AI 独立策略组、验证域对齐与 `DIRECT-V4` 防泄露。
   - 入口机 Xray 保持 `streamSettings.sockopt.domainStrategy: "ForceIPv4"`、`fakedns`、`metrics`、与路由不冲突的 `dns.servers`、全热备一致的验证域/社交合流规则，以及与客户端对齐的 Reality MLKEM；入口→落地 `la-hy2` 按双向实测校准 `brutalUp/Down` 并配保活；纯 IPv4 落地机 `sing-box` 锁 `ipv4_only` 并封私网/保留网段/25 端口；透明订阅反代用 [vps-sub-dualstack.sh](./scripts/vps-sub-dualstack.sh)（队列 `64`、超时 `15s`、systemd 沙箱），上线双 UA 必测；新增/更换双栈入口机时，若本机启用了 macOS PF 禁 IPv6 锚点，同步删除旧机 IPv6、写入新机公网 IPv6 并重载 PF，防止新机 IPv6 节点被 `block drop` 静默超时。

## Stage 4 · 本机 Wi-Fi 与路由器

- **铁律**：全程串行测速；有虚拟网卡（TUN）时**不关 TUN、不改路由 / WAN / IPv6 / 系统 DNS、不重启路由器或光猫**，只调无线物理层与网卡优先级。
- **闭环**：串行体检（[mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh) 或看板）→ 输出 P0（2.4GHz 回落 / SNR < 20dB / 网关高抖动）、P1（同频干扰 / 频宽未释放 / RPM < 300）、P2（网卡优先级）→ 调信道与频宽 → 切 DFS 等 60–90 秒 CAC 并核验仍在 5GHz → 静待 10–15 秒串行复测并对比前后数据。

## Stage 5 · IP 信誉只读巡检

- **严禁**部署定时脚本高频请求外部站点；由看板每日低频只读巡检多源 GeoIP、5 源 DoH DNSBL 及出站 25 端口。
- 维护要点：封堵非必要出站 25 端口；最小暴露、不做无授权扫描或压测；确认无异常流量后再走官方入口申诉误报或过期 GeoIP。
