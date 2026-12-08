# 1C1G 轻量 Linux 主机调优与排障踩坑

> 适用 Debian 12 / Ubuntu 24.04。示例均用占位符（`<SERVER_IP>` / `<SSH_PORT>`），严禁提交真实 IP 或凭据。

## 一、内核与 DNS

| 坑 | 根因 | 解法 |
| :--- | :--- | :--- |
| 写了 `99-vps-tuning.conf`，`tcp_fastopen` 仍为 `3` | 镜像预置字典序更晚的 `999-sysctl.conf` 静默覆盖 | `grep -rn "tcp_fastopen\|tcp_ecn" /etc/sysctl.conf /etc/sysctl.d/` 注释冲突项，`sysctl --system` 后复核运行值 |
| 重启后主网卡不再是 `fq` | 网卡早于 `sysctl` 初始化 | [`vps-fq-persist.sh`](../scripts/vps-fq-persist.sh)：热切 + `vps-fq-qdisc.service` 开机复位（按 `dev` 关键字解析网卡，不内联 `awk $5`） |
| 解析随机白等 1–2 秒 | `resolv.conf` 混入被屏蔽的上游且启用 `rotate` | [`vps-dns-harden.sh`](../scripts/vps-dns-harden.sh)：3/3 探测通过才保留（最多 3 个），**永不写 `rotate`**，全失败不改动 |

## 二、瘦身与稳定性

- **`apt` 占锁**：统一 `apt-get -o DPkg::Lock::Timeout=180 …`，切勿 `kill -9 dpkg`。
- **磁盘 / 内存吃紧**：不用 Snap 就卸载 `snapd`；`/etc/systemd/journald.conf.d/limit.conf` 写 `SystemMaxUse=200M` 后重启 `systemd-journald`；配 512MB `zram` 或 1GB Swap（`vm.swappiness = 10`）；装 `vnstat` 做零开销月度流量统计。
- **SQLite WAL 备份**：不要直接 `cp` 主库，用 `sqlite3 app.db ".backup '/root/backup/app.db'"`；回滚前先停服务并删除 `-wal` / `-shm`。

## 三、防火墙与 SSH

- **UFW 不断线顺序**（严禁远程 `ufw reset`）：
  ```bash
  ufw allow <SSH_PORT>/tcp && ufw default deny incoming && ufw default allow outgoing
  ufw --force enable && ufw reload && ufw status numbered
  ```
- **SSH 加固**：另开终端验证公钥登录后，写入 `/etc/ssh/sshd_config.d/00-clearpath-hardening.conf`（`PasswordAuthentication no`、`PermitRootLogin prohibit-password`），`sshd -t && systemctl reload ssh`；Fail2ban 守护实际端口（`backend = systemd`、`bantime = 1h`、`maxretry = 5`）。

## 四、后台 `Online` 但全端口超时（假死）

- **定界**：从同区域另一台主机同时测网关（`.1`）与目标机——网关正常而目标 100% 丢包，即为单机假死或单 IP 黑洞。重启后 `journalctl -b -1` 无 OOM 且日志戛然而止，多为宿主机抖动或虚拟网卡僵死。
- **加固**：[`vps-watchdog-harden.sh`](../scripts/vps-watchdog-harden.sh) 写入 `hung_task_timeout_secs=60` + `hung_task_panic=1` + `panic=5`（D 状态满 60 秒纯内核态重启，**勿设 10 秒等过激阈值**），并安装 5 分钟一次的 `vps-net-watchdog.timer`：开机 10 分钟保护、网关与 `1.1.1.1` 双目标、连续 3 次失联才重启、6 小时防循环冷却。宿主机硬宕或单 IP 黑洞仍需后台重启或冗余备机。

## 五、排障决策表

| 现象 | 先查 | 命令 |
| :--- | :--- | :--- |
| 只有某台电脑慢 | 本机 Wi-Fi | [`mac-wifi-diag.sh`](../scripts/mac-wifi-diag.sh) / [wifi-doctor-commands.md](./wifi-doctor-commands.md) |
| 新建连接偶发 1–3 秒卡顿 | `sysctl` 与 DNS | `sysctl net.ipv4.tcp_fastopen`，检查 `/etc/resolv.conf` |
| 吞吐上不去但延迟平稳 | 队列与拥塞算法 | `tc qdisc show` 确认 `fq` + `bbr` |
| 晚高峰多终端同时变慢 | 公网路由 | 双向 `mtr -n -r -c 10 <IP>` |
| 偶发服务重启或 SSH 无响应 | OOM / 磁盘满 | `dmesg -T \| grep -i oom`、`df -h`、`free -h` |
