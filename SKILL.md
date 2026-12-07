---
name: clearpath
description: >-
  澄径 Clearpath（原 `native-isp-vps`）——开源极客技术分享与开发环境配置 Agent Skill：涵盖 Linux 云主机网络基线评估与 TCP BBR/FQ 内核调优、1C1G 轻量主机加固与跨地域链路排障、本机 Wi-Fi 串行射频诊断与路由器 5GHz 调优、公网 IP 信誉度只读巡检，以及 Clearpath 原生桌面观测看板本地接入。
  在以下场景主动激活：评估 Linux 云主机网络基线与内核调优（FQ+BBR / DNS 可达性 / Swap）；排查跨地域链路延迟、丢包与配置漂移；加固 1C1G 轻量 Linux 主机（UFW / Fail2ban / SSH 公钥）；接入 Clearpath 桌面观测看板；进行本机 Wi-Fi 射频串行诊断与路由器 5GHz 调优；或执行云主机公网 IP 信誉度 / DNSBL / 地域一致性只读巡检时。
---

# 澄径 Clearpath · 极客环境配置与运维自动化手册

> **合规与安全边界**：本手册为开源技术分享与个人开发环境配置参考，仅限合法合规的个人服务器运维、网络性能调优与局域网排障学习使用，请严格遵守所在地区法律法规及云服务商服务条款。SSH 密码、密钥与 API Key 严禁写入 Git 仓库或明文打印到公开文档；本地凭据仅走 `0600` 原子交接并覆零粉碎临时文件。

> **核心技术栈**：Linux 跨地域 TCP `FQ + BBR` 内核调优与可达 DNS 加固 + 1C1G 轻量云主机瘦身与安全加固（UFW / Fail2ban / SSH 公钥）+ Clearpath Zero-Agent 原生桌面观测看板 + 本机 Wi-Fi 串行射频诊断 + 公网 IP 信誉度只读观测（零脚本刷量）。

## AI 快速意图路由表（Single Source of Truth）

| 用户意图 | 直达阶段 | 权威参考（SSOT） |
| :--- | :--- | :--- |
| 评估云主机网络基线 / 硬件验收 / 先归因再升级 | **[Stage 0](#stage-0--本机归因与云主机基线验收)** | [vps-guide.md](./references/vps-guide.md) |
| Linux 内核 TCP 调优（FQ+BBR）、可达 DNS 与 Swap | **[Stage 1](#stage-1--linux-内核调优可达-dns-与-swap)** | [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) |
| 1C1G 轻量主机瘦身、UFW、Fail2ban、SSH 加固与多跳零断流备用入口 | **[Stage 2](#stage-2--1c1g-轻量主机瘦身与安全加固)** | [server-routing-pitfalls.md](./references/server-routing-pitfalls.md) |
| 安装并接入 Clearpath 桌面看板 / 脱敏诊断包排障 | **[Stage 3](#stage-3--clearpath-看板安装与本地-0600-安全交接)** | [cockpit-handoff.sh](./scripts/cockpit-handoff.sh) · [cockpit-handoff.ps1](./scripts/cockpit-handoff.ps1) |
| 本机 Wi-Fi 慢、抖动、路由器 5GHz 信道与频宽调优 | **[Stage 4](#stage-4--本机-wi-fi-与路由器深度调优)** | [wifi-doctor-commands.md](./references/wifi-doctor-commands.md) · [router-tuning-guide.md](./references/router-tuning-guide.md) |
| 公网 IP 信誉度 / DNSBL 黑名单 / 地域一致性只读巡检 | **[Stage 5](#stage-5--云主机公网-ip-信誉度与合规状态只读巡检-sop)** | Clearpath「IP 养护雷达」脱敏诊断包 |

---

## Stage 0 · 本机归因与云主机基线验收

### 0.1 先查本机实测数据再归因
1. 若本机存在 `~/.config/clearpath/`（或旧 `~/.config/native-isp-vps/`），先只读核查 `audit_reports.json`、`carrier_history.json` 与 `history.json`（**严禁读取 `secrets.json` 与 `intel_keys.json`**），量化远端内核基线、链路丢包与本机真实 RTT。
2. 按 [vps-guide.md](./references/vps-guide.md) 排除本机 Wi-Fi 与软件配置漂移后，再判断是否存在公网链路硬瓶颈。

### 0.2 上机前信息确认
- 推荐系统基线：`Debian 12` / `Ubuntu 24.04 LTS (x86_64)`、独立公网 IPv4、`>= 1GB` 内存、`>= 10GB` SSD。
- 收集待维护主机的 SSH 连接方式（优先 SSH 公钥，凭据仅在本地临时使用、严禁入库），确认是否需要同步安装 Clearpath 桌面观测看板或执行本机 Wi-Fi 体检。

---

## Stage 1 · Linux 内核调优、可达 DNS 与 Swap

Ubuntu 24.04 新机 `apt-get` 统一加 `-o DPkg::Lock::Timeout=180` 防 `unattended-upgrades` 占锁，**切勿 `kill -9 dpkg`**：

1. **验真系统、硬件与基准吞吐**：
   ```bash
   cat /etc/os-release | grep PRETTY_NAME
   uname -a && free -h && nproc && df -h /
   curl -4 -s https://ipinfo.io
   curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s (time=%{time_total}s)\n" "https://speed.cloudflare.com/__down?bytes=25000000"
   ```

2. **写入跨地域 TCP 内核调优 + 防高序号文件覆盖 + 持久化 `fq`**：
   - 将 [sysctl-bbr-tuning.conf](./references/sysctl-bbr-tuning.conf) 写入 `/etc/sysctl.d/99-vps-tuning.conf` 并执行 `sysctl --system`。
     ```bash
     ssh <host> 'sudo tee /etc/sysctl.d/99-vps-tuning.conf >/dev/null && sudo sysctl --system' < references/sysctl-bbr-tuning.conf
     ```
   - **防高序号覆盖**：部分云镜像预置 `/etc/sysctl.d/999-sysctl.conf`（可能包含 `net.ipv4.tcp_fastopen = 3`），字典序晚于 `99-vps-tuning.conf` 会静默覆盖调优项。写入后务必复核：
     ```bash
     sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time
     ```
     若被覆盖，用 `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.d/` 定位并注释冲突项后重载 `sysctl --system`。
   - **热切并 `systemd` 持久化主网卡队列 `fq`**（防止重启后网卡早于 `sysctl` 初始化回退默认队列；幂等，单元名 `vps-fq-qdisc.service` 即看板体检项）：
     ```bash
     ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh
     ```
   - 关键基线：1GB 级内存保持 `256KB / 16MB` 缓冲（2GB+ 千兆口可按需升至 `32MB`）；`tcp_fastopen=0` & `tcp_ecn=0` 避免跨地域中间设备 SYN 黑洞；`tcp_keepalive_time=120` 防止 NAT 静默断连。

3. **探测并加固 `/etc/resolv.conf` 可达 DNS（严禁 `rotate`）**：
   > [!WARNING]
   > 部分机房屏蔽个别公共 DNS 上游；若 `/etc/resolv.conf` 掺入不可达上游并启用 `rotate`，约 1/3 的解析会随机白等超时。必须先测后写、仅留稳定可达者且**禁用 `rotate`**。
   ```bash
   ssh <host> 'sudo sh -s' < scripts/vps-dns-harden.sh   # 3/3 探测通过者最多保留 3 个，全失败则不改动
   ```

4. **小内存配置 Swap / zram**：若 `swapon --show` 为空且磁盘充足，创建 1GB `/swapfile`（`chmod 600`、`mkswap`、`swapon` 并持久化到 `/etc/fstab`）或启用 512MB `zstd` `zram`。

---

## Stage 2 · 1C1G 轻量主机瘦身与安全加固

完整避坑细节见 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md)：

1. **轻量瘦身、流量统计与假死自愈**：
   - 若无需 Snap，卸载 `snapd` 并清理残留目录；
   - 限制 `systemd-journald` 日志上限为 `SystemMaxUse=200M`；
   - 安装 `vnstat` 用于低开销整机流量统计；
   - 部署 [scripts/vps-watchdog-harden.sh](./scripts/vps-watchdog-harden.sh)（`kernel.hung_task_timeout_secs=60` + `hung_task_panic=1` + `panic=5` 纯内核态磁盘卡死自救 + 控制台降噪 + 带 6 小时防循环冷却的 5 分钟零常驻网卡失联自愈定时器）。
2. **UFW 防火墙（最小暴露，严禁远程 `ufw reset`）**：
   - 先放行实际 `<SSH_PORT>/tcp` 及合法业务端口，再执行 `ufw default deny incoming && ufw default allow outgoing && ufw --force enable && ufw reload`，并用 `ufw status numbered` 逐条复核。
3. **Fail2ban 与 SSH 公钥登录加固**：
   - 配置 `/etc/fail2ban/jail.local` 守护实际 SSH 端口（`backend = systemd`、`bantime = 1h`、`findtime = 10m`、`maxretry = 5`）。
   - 确认本地公钥写入 `~/.ssh/authorized_keys`（`chmod 600`）并另开会话验证登录无误后，写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf` 关闭密码登录（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`）并执行 `sshd -t && systemctl reload ssh`。
4. **多跳架构默认配套「入口纯直出维护备用」与「源头 DNS/Sniffer 补齐」**：
   - 当用户采用「入口 + 后端落地」串联架构时，默认在入口主机增配独立端口的纯直出维护备用入口（复用同一配置清单、保留底层防泄露安全过滤规则、后端继续仅对入口 IP 放行），并主动向用户说明主入口与直出备用的区别：日常推荐保持手动切换模式锁定主入口（防偶发抖动导致出口 ASN 反复漂移），维护或重启后端前手动切至直出备用即可零断流过渡；
   - 若服务端下发的 YAML 清单默认缺少 `dns:` / `sniffer:` 块，默认从源头补齐防泄露 `dns:`（`fake-ip` + `respect-rules: true` + `ipv6: false`，不写 `:53` 也不写废弃的 `global-client-fingerprint`）并用真实内核 `-t` 验真，确保新终端导入即零配置生效（详见 [server-routing-pitfalls.md](./references/server-routing-pitfalls.md)）。

---

## Stage 3 · Clearpath 看板安装与本地 `0600` 安全交接

1. **安装或本地构建 Clearpath 桌面端**：
   - 从 [GitHub Releases](https://github.com/luvio-arlan/clearpath/releases/latest) 安装 macOS（`.dmg`）或 Windows（`.exe` NSIS），或在仓库根目录运行 `pnpm --dir app install && pnpm --dir app tauri build`。
2. **独立监控 SSH 密钥与本地原子交接**：
   - 为本地监控生成独立 Ed25519 密钥（推荐 `~/.ssh/id_ed25519_clearpath`，已有 `~/.ssh/id_ed25519_native_isp` 可继续沿用），将 `.pub` 追加到目标账号 `~/.ssh/authorized_keys`（`chmod 600`）。注意：仅追加公钥会授予该系统账号对应的 SSH 登录权限（如仅需只读巡检，建议使用受限专用用户或按需配置 `authorized_keys` 约束）；面板 API 隧道仅使用本地端口转发。
   - 使用 [cockpit-handoff.sh](./scripts/cockpit-handoff.sh)（Windows 用 [cockpit-handoff.ps1](./scripts/cockpit-handoff.ps1)）向 `~/.local/share/clearpath/inbox/` 原子投递配置清单（单文件上限 `64 KiB`）；看板在运行期间按约 1 秒异步轮询吸收，以 `0600` / 用户 ACL 写入 `~/.config/clearpath/secrets.json` 后尽力覆零删除临时文件（格式或校验失败的文件会被隔离为 `.json.invalid`）。
3. **3 步全链路卡顿速查（脱敏诊断包自愈闭环）**：
   - 收到用户从 Clearpath 复制的「脱敏诊断上下文快照」时，按异常归因分流：
     1. **第一跳 Wi-Fi 异常**：掉回 `2.4GHz`、网关抖动 `>= 5ms` 或存在强同频干扰 → Stage 4；
     2. **服务端内核与 DNS 异常**：默认路由网卡 `tc qdisc` 非 `fq`、`tcp_fastopen != 0`、`tcp_ecn != 0` 或 `resolv.conf` 含不可达上游 / `rotate` → Stage 1 / Stage 2；
     3. **公网链路与 IP 信誉异常**：双向 `mtr` 核验丢包，按需执行只读信誉巡检 → Stage 5。

---

## Stage 4 · 本机 Wi-Fi 与路由器深度调优

> 严格串行排查最后一公里瓶颈，**不关闭本机虚拟网卡（TUN）或改动上层路由规则**（切换信道或重连 5GHz 时无线射频会有数秒短暂重连）。完整跨平台命令见 [wifi-doctor-commands.md](./references/wifi-doctor-commands.md)，5GHz 信道/频宽决策树与品牌路由器路径见 [router-tuning-guide.md](./references/router-tuning-guide.md)。

### 核心铁律
1. **严格串行，禁止并发测速**：射频扫描、路由/虚拟网卡/服务顺序、30 包 Ping、DNS 耗时、5 跳追踪与 RPM 吞吐测试必须逐项串行。
2. **物理层调优边界**：检测到本机虚拟网卡（TUN）时，**不关虚拟网卡、不改上层路由规则、不改 WAN/PPPoE/IPv6、不随意重启路由器或光猫、不多此一举改系统 DNS**；仅调优无线物理层与网卡优先级。

### 5 步调优闭环
1. **4 阶段串行基线体检**：运行 [scripts/mac-wifi-diag.sh](./scripts/mac-wifi-diag.sh)（或看板「Wi-Fi 医生」/ [wifi-doctor-commands.md](./references/wifi-doctor-commands.md)），采集射频与周边 5GHz 信道占用、路由与服务顺序、网关与公网 30 包 Ping + DNS + 5 跳追踪、上下行吞吐与 RPM。
2. **输出 P0 / P1 / P2 根因榜（附实测数据）**：P0（2.4GHz 回落 / SNR < 20dB / 网关高抖动）→ P1（5GHz 同频或贴脸光猫干扰 / 80MHz 未释放 / OFDMA 关闭 / RPM < 300）→ P2（Wi-Fi 网卡优先级靠后 / 低端软 QoS 关闭硬件 NAT）。
3. **本机物理层优化**：将 Wi-Fi 服务/跃点数置顶并核验 `utun*` 保持不变；DFS 掉回 2.4GHz 时安全重连 5GHz 并等待 10–15s。
4. **路由器无线调优**：按 [router-tuning-guide.md](./references/router-tuning-guide.md) 切换最干净 5GHz 信道、匹配 160MHz/80MHz、开启 OFDMA/MU-MIMO、关闭贴脸光猫 Wi-Fi。
5. **DFS 防回落校验 + 串行复测对比**：切 `52–64 DFS` 须等 **60–90 秒 CAC** 并核验当前确为 `5GHz`，静待 10–15s 后串行复测，输出优化前后百分比对比表。

---

## Stage 5 · 云主机公网 IP 信誉度与合规状态只读巡检 SOP

> 云主机公网 IP 的良好信誉度来自**低噪、合规、无异常发包**，严禁运行高频探测或刷流量脚本。

### 1. 只读观测原则
- **严禁部署任何定时 `curl` / Python 脚本高频刷外部站点**，以免触发目标站点 WAF 限流或拉低 IP 信誉分。
- 借助 Clearpath 桌面看板每日低频只读巡检：`ipquery.io` 公开属性 + `ipwho.is` / `ipinfo.io` 多源 GeoIP 交叉校验 + **5 大活跃 DoH DNSBL**（Barracuda / SpamCop / UCEPROTECT L1 / DroneBL / Blocklist.de，自动过滤 `127.255.255.*` 公共解析器策略码防误报）+ 出站 25 端口状态检查。

### 2. 公网 IP 基线维护要点
1. **封堵非必要出站 25 端口**：防止主机被滥用发送垃圾邮件导致 IP 进邮件黑名单。
2. **最小暴露与低噪运行**：不开放无关公网端口，不在云主机上运行无授权端口扫描、批量爬虫或高并发压测。
3. **误伤与变更申诉**：若确认存在 DNSBL 历史遗留误报或 GeoIP 数据库记录过期，在核验主机无异常流量后，可通过对应公开情报库或服务商的官方申诉入口提交更新申请。
