# 1C1G 轻量 Linux 云主机调优与跨地域网络排障踩坑笔记

> **定位说明（SSOT · 系统运维与网络工程笔记）**
> 本文记录 1 核 1GB 轻量级 Linux 云主机（Debian 12 / Ubuntu 24.04）在跨地域网络调优、内核参数持久化、防火墙加固、磁盘与内存瘦身、数据库备份及链路排障中的高频踩坑与标准解法。所有示例均使用占位符（`<SERVER_IP>` / `<SSH_PORT>`），严禁将真实主机 IP 或凭据提交至仓库。

---

## 一、Linux 内核与 DNS 高频踩坑

### 坑 1：已写入 `99-vps-tuning.conf`，但 `tcp_fastopen` 仍为 `3`
- **现象**：已将 [sysctl-bbr-tuning.conf](./sysctl-bbr-tuning.conf) 写入 `/etc/sysctl.d/99-vps-tuning.conf` 并执行 `sysctl --system`，但复查时 `net.ipv4.tcp_fastopen` 仍为 `3`（或 `tcp_ecn` 被改回非 0），跨地域弱网环境下偶发 1–3 秒 SYN 握手黑洞。
- **根因**：部分云厂商系统镜像预置了字典序更晚的高序号文件（如 `/etc/sysctl.d/999-sysctl.conf`），在 `sysctl --system` 与重启时会静默覆盖 `99-*` 中的配置。
- **标准解法**：
  ```bash
  # 定位冲突的高序号配置
  grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.conf /etc/sysctl.d/
  # 注释冲突项后重载并实测复核最终运行值
  sysctl --system
  sysctl net.ipv4.tcp_fastopen net.ipv4.tcp_ecn net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_keepalive_time
  ```

### 坑 2：重启主机后主网卡队列算法回退，未保持 `fq`
- **根因**：部分云镜像主网卡在 `sysctl` 加载前已完成初始化，导致仅写 `net.core.default_qdisc = fq` 在重启后无法覆盖默认队列。
- **标准解法**：执行幂等脚本 [`scripts/vps-fq-persist.sh`](../scripts/vps-fq-persist.sh)（热切 `fq` + 写入 `vps-fq-qdisc.service` 开机复位）：`ssh <host> 'sudo sh -s' < scripts/vps-fq-persist.sh`。
- **为何不内联 `ExecStart=/bin/sh -c '...awk $5...'`**：`$` 需同时穿过 systemd 转义与 `sh` 双引号两层，极易静默失效；且 `$5` 在 `default dev wg0` 这类无 `via` 路由上取错网卡。脚本改为落地独立 helper 并按 `dev` 关键字解析。

### 坑 3：`/etc/resolv.conf` 混入不可达上游并启用 `rotate`，导致随机超时
- **根因**：部分机房防火墙会屏蔽个别公共 DNS 上游；若 `/etc/resolv.conf` 写入了不可达上游且开启了 `options rotate`，每次解析轮询到坏上游都会白等超时（1–2 秒）。
- **标准解法**：执行 [`scripts/vps-dns-harden.sh`](../scripts/vps-dns-harden.sh)：每个候选上游 3 次探测全通过才保留（最多 3 个），原子替换 `resolv.conf` 并首次备份，**永不写入 `rotate`**；全部失败时保持原文件不动。

---

## 二、1 核 1GB 轻量主机极致瘦身与稳定性加固

### 坑 4：Ubuntu 24.04 新机 `apt-get` 遇到 `unattended-upgrades` 占锁
- **反模式**：直接 `kill -9 dpkg` 极易损坏包数据库。
- **标准解法**：所有 `apt-get` 命令统一加等待参数优雅排队：
  ```bash
  apt-get -o DPkg::Lock::Timeout=180 update
  apt-get -o DPkg::Lock::Timeout=180 install -y curl jq dnsutils ufw fail2ban vnstat
  ```

### 坑 5：1GB 小内存主机长期运行后磁盘或内存吃紧
- **精简常驻组件**：若未使用 Snap，可卸载 `snapd` 并清理残留目录（`/snap /var/snap /var/lib/snapd /root/snap`）。
- **限制 `systemd-journald` 日志上限**：写入 `/etc/systemd/journald.conf.d/limit.conf`：
  ```ini
  [Journal]
  SystemMaxUse=200M
  ```
  随后执行 `systemctl restart systemd-journald`。
- **配置 Swap 或 `zram`**：若 `swapon --show` 为空，优先配置 512MB `zstd` `zram` 或 1GB `/swapfile`（`chmod 600` + `vm.swappiness = 10`），防止突发内存峰值触发 OOM Killer。
- **轻量级整机流量统计**：安装 `vnstat`（几乎零常驻开销），供本机或 Clearpath 看板经 SSH 按需读取月度整机流量。

---

## 三、防火墙、SSH 加固与运维脚本避坑

### 坑 6：远程调整 UFW 规则时顺序失误导致 SSH 断连锁死
- **反模式**：严禁在远程 SSH 会话中直接执行 `ufw reset`。
- **标准不断线顺序**：
  ```bash
  ufw allow <SSH_PORT>/tcp comment "SSH"
  # 按需放行其他合法业务端口
  ufw default deny incoming
  ufw default allow outgoing
  ufw --force enable
  ufw reload
  ufw status numbered
  ```

### 坑 7：SSH 公钥加固与 Fail2ban 守护
1. 先确认本地公钥已写入 `~/.ssh/authorized_keys`（权限 `600`）并另开一个终端测试公钥免密登录成功。
2. 写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf`：
   ```text
   PasswordAuthentication no
   PermitRootLogin prohibit-password
   ```
   执行 `sshd -t && systemctl reload ssh`。
3. 配置 `/etc/fail2ban/jail.local` 守护实际 SSH 端口（`backend = systemd`、`bantime = 1h`、`findtime = 10m`、`maxretry = 5`）。

### 坑 8：SQLite WAL 模式直接 `cp` 备份导致数据不一致
- **根因**：WAL 模式下活跃事务在 `-wal` / `-shm` 伴生文件中，直接复制主 `.db` 文件容易损坏。
- **标准解法**：
  ```bash
  # 在线安全热备
  sqlite3 /path/to/app.db ".backup '/root/backup/app.db'"

  # 回滚前先停对应服务并清理伴生文件
  rm -f /path/to/app.db-wal /path/to/app.db-shm
  cp -a /root/backup/app.db /path/to/app.db
  ```

### 坑 9：SSH 管道传参时，heredoc 抢占 `stdin` 导致空值落盘
- **根因**：类似 `cmd | ssh host 'python3 - << "PY"'` 的写法会让 heredoc 覆盖 `python3` 的 `stdin`。
- **标准解法**：先用环境变量或临时变量捕获管道内容并校验非空，再执行脚本，结束后立即 `unset`。

### 坑 10：KVM 云主机后台显示 `Online`，但全端口超时且日志戛然而止（系统/虚拟网卡假死）
- **快速定界**：若服务商后台显示 `Online` 且流量配额正常，优先从境外同区域另一台主机同时测试**同网段网关（如 `.1`）与目标主机**——网关正常低延迟而单机全端口 100% 丢包，即可排除「本地网络/跨境阻断」与「机房整段断网」，锁定为单机假死或单 IP 黑洞。在服务商后台点「重启」恢复后，检查 `journalctl -b -1` 若无 OOM 或系统报错且日志突然中断，多为宿主机迁移抖动、内核软锁死或虚拟网卡假死。
- **标准加固（零性能损耗）**：执行幂等脚本 [`scripts/vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh)（`ssh <host> 'sudo sh -s' < scripts/vps-watchdog-harden.sh`）：
  - 写入 `kernel.panic=5`、`kernel.panic_on_oops=1`、`kernel.hung_task_timeout_secs=60`、`kernel.hung_task_panic=1`、`kernel.softlockup_panic=1`（内核支持时）与 `kernel.printk=4 4 1 7`（顺带消除 VNC 控制台 `[UFW BLOCK]` 刷屏，减少无谓 I/O）；遇到宿主机底层存储卡死把进程拖入 `D` 状态满 60 秒时，纯内核态直接在内存中 5 秒强制硬重启自救，**不依赖磁盘读写或 `sync`**（切勿将 `hung_task_timeout_secs` 设成 10 秒等过激阈值，否则正常 10–20 秒磁盘抖动会引发误杀与重启死循环）；
  - 安装 `vps-net-watchdog.timer`（每 5 分钟执行一次短暂 oneshot，零常驻内存）：内置安装期网关 ICMP 预检、开机 10 分钟保护期、默认网关与 `1.1.1.1` 双目标校验、连续 3 次（15 分钟）全失联触发带 5 秒 `sync` 超时保护的重启，以及 6 小时持久化防死循环冷却。
- **能力边界**：可自动自愈内核 Panic 与虚拟网卡假死；若属底层宿主机硬宕机或单 IP 黑洞，仍需通过后台重启/工单或不同服务商的冗余备机保障业务连续性。

---

## 四、跨地域网络排障决策树

| 观测现象 | 优先排查层 | 核心核验命令 |
| :--- | :--- | :--- |
| 仅某台电脑/房间慢，其他设备正常 | 本机 Wi-Fi 射频层 | `mac-wifi-diag.sh` / [wifi-doctor-commands.md](./wifi-doctor-commands.md) |
| 新建连接偶发 1–3 秒卡顿，建立后正常 | 服务端 `sysctl` 与 DNS | `sysctl net.ipv4.tcp_fastopen` + 检查 `/etc/resolv.conf` |
| 吞吐上不去但延迟平稳 | 服务端队列算法与窗口 | `tc qdisc show` 确认 `fq` + `bbr` |
| 多终端同时高延迟且晚高峰明显恶化 | 公网跨地域路由拥堵 | 双向 `mtr -n -r -c 10 <IP>` 核验终点跳丢包与抖动 |
| 1GB 主机偶发服务重启或 SSH 无响应 | 内存 OOM / 磁盘满 | `dmesg -T \| grep -i oom` + `df -h` + `free -h` |
| 后台显示 `Online`，但全端口超时且同网段网关可达 | 单机假死 / 虚拟网卡僵死 / 单 IP 黑洞 | 后台重启后查 `journalctl -b -1`；部署 [`scripts/vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh) |

---

## 五、多跳串联架构的维护零断流与容灾设计（入口纯直出备用模式）

在「入口主机（Ingress）+ 后端主机（Egress）」两跳串联架构中，入口主机通常负责普通流量直出，并将特定高稳定性要求的目标域名固定转发至后端主机。这种架构最大的日常运维痛点是**后端维护空档期断流**（升级内核、重启服务或调整配置时，长连接与交互式 API 会话会同步中断）。

### 1. 标准基线：为入口主机默认配套「纯直出维护备用入口」
- **核心做法**：保持主入口（端口、参数与后端转发规则）完全不变，在入口主机上**额外新增一个独立端口的纯直出备用入口**，并将其并入同一份客户端配置清单（无需维护多份独立配置）。
- **服务端路由顺序（安全规则前置）**：
  1. 内部管理 / API 规则
  2. 底层安全过滤规则（拦截非必要 UDP 探测端口、禁止 BT 协议、拦截私有 IP 段）
  3. **`inboundTag` 命中纯直出备用入口 → 直接走 `direct`（入口主机直出）**
  4. 其余指定域名/网段 → 转发至后端主机
- **后端主机最小暴露红线**：严禁为了临时直连而将后端主机的内部中转端口或无 TLS 伪装端口直接暴露到公网；后端主机应保持仅放行入口主机 IP 访问，保护后端公网 IP 的低噪与信誉基线。
- **多表规范化面板操作提醒**：若入口主机面板采用 `clients` 与 `client_inbounds` 等关联表结构，自动化新增备用入站时须同步写入关联绑定记录；变更前务必执行 `sqlite3 <db> ".backup '<bak>'"` 热备，重载后复核新旧端口均处于 `LISTEN` 状态且运行态路由顺序正确。

### 2. 手动切换（`select`）与自动故障转移（`fallback`）的工程权衡
| 模式 | 适用场景 | 优势 | 潜在风险 |
| :--- | :--- | :--- | :--- |
| **手动切换（默认推荐）** | 日常使用 + 计划内维护后端主机 | 平时 100% 锁定单一后端出口，**零误切、零 ASN/地域反复横跳**；维护后端前提前切换可做到 0 秒无感过渡 | 后端突发宕机时需人工点选一次 |
| **自动故障转移（`fallback`）** | 无人值守或对短时中断零容忍 | 后端失联后在探活周期内自动切至备用入口 | 若后端仅偶发 1–2 秒抖动撞上探活超时，会导致同一会话在入口 ASN 与后端 ASN 之间来回漂移 |

- **给用户的清晰引导**：配置完成后，应明确向用户说明主入口（常规业务直出 + 核心业务走后端）与纯直出备用入口（全流量由入口主机直出）的区别；默认引导保持手动切换并锁定主入口，仅在维护后端主机或确认后端不可达时切至备用入口。
- **若确需启用自动 `fallback`**：探活 URL 必须选择**确实会被主入口转发至后端的目标地址**；若探活地址在入口侧走了直出，后端故障时探活仍会返回成功，导致故障转移静默失效。

### 3. 配置清单源头补齐 `dns` 与 `sniffer`（防新终端默认回落本地 DNS）
- **根因**：部分服务端面板生成的 YAML 清单仅包含 `proxies`、`proxy-groups` 与 `rules`，不含 `dns:` 与 `sniffer:` 块。终端若未手工开启客户端 DNS 覆写（或在 macOS 唤醒/断网恢复后 TUN DNS 短暂脱落），容易出现「出口 IP 一致但系统通道 DNS 回落本地」的泄露。
- **源头标准做法**：将面板清单监听收口至 `127.0.0.1:<INTERNAL_PORT>`，在原对外端口前置极轻量透明反代（`systemd` 守护 + `MemoryMax=64M`，仅对 `200 OK` 且缺 `dns:` 的 YAML 响应注入，非 YAML 文本原样透传、保留 `Subscription-Userinfo` 与 `Profile-Title` 等响应头）：
  - `dns:` 强制 `enhanced-mode: fake-ip`、`ipv6: false`、`respect-rules: true`、`fallback: []`，`nameserver` 仅配海外 DoH、`nameserver-policy` 将 `geosite:cn,private` 分流至国内 DoH；
  - **兼容避坑**：**严禁写入 `listen: :53`**（防非 root 客户端启动报错），**严禁写入新版 Mihomo 已移除的 `global-client-fingerprint`**（改在单条配置保留 `client-fingerprint`）；
  - 变更后务必用真实 `mihomo -t -f <file>` 校验零 `ERRO` 通过。
