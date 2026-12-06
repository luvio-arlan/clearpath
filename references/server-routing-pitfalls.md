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
- **标准解法**：热切换主网卡队列并通过 `systemd` 持久化：
  ```bash
  IFACE=$(ip route show default | awk '/default/ {print $5; exit}')
  tc qdisc replace dev "$IFACE" root fq
  cat >/etc/systemd/system/vps-fq-qdisc.service <<'EOF'
  [Unit]
  Description=Ensure FQ qdisc for BBR on default interface
  After=network-online.target
  Wants=network-online.target

  [Service]
  Type=oneshot
  ExecStart=/bin/sh -c 'IFACE=$(ip route show default | awk "/default/ {print \$5; exit}"); [ -n "$IFACE" ] && /sbin/tc qdisc replace dev "$IFACE" root fq'
  RemainAfterExit=yes

  [Install]
  WantedBy=multi-user.target
  EOF
  systemctl daemon-reload && systemctl enable --now vps-fq-qdisc.service && tc qdisc show
  ```

### 坑 3：`/etc/resolv.conf` 混入不可达上游并启用 `rotate`，导致随机超时
- **根因**：部分机房防火墙会屏蔽个别公共 DNS 上游；若 `/etc/resolv.conf` 写入了不可达上游且开启了 `options rotate`，每次解析轮询到坏上游都会白等超时（1–2 秒）。
- **标准解法**：先实测可达性、仅保留稳定可达的上游，且**严禁使用 `rotate`**：
  ```bash
  GOOD_DNS=""
  for ns in 1.1.1.1 8.8.8.8 1.0.0.1 8.8.4.4 9.9.9.9; do
    ok=0
    for i in 1 2 3; do
      dig +time=1 +tries=1 @"$ns" example.com A >/dev/null 2>&1 && ok=$((ok+1))
    done
    [ "$ok" -eq 3 ] && GOOD_DNS="$GOOD_DNS $ns"
  done
  if [ -n "$GOOD_DNS" ]; then
    [ -L /etc/resolv.conf ] && rm -f /etc/resolv.conf
    {
      for ns in $(echo "$GOOD_DNS" | cut -d' ' -f1-3); do echo "nameserver $ns"; done
      echo "options timeout:1 attempts:2"
    } > /etc/resolv.conf
  fi
  ```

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

---

## 四、跨地域网络排障决策树

| 观测现象 | 优先排查层 | 核心核验命令 |
| :--- | :--- | :--- |
| 仅某台电脑/房间慢，其他设备正常 | 本机 Wi-Fi 射频层 | `mac-wifi-diag.sh` / [wifi-doctor-commands.md](./wifi-doctor-commands.md) |
| 新建连接偶发 1–3 秒卡顿，建立后正常 | 服务端 `sysctl` 与 DNS | `sysctl net.ipv4.tcp_fastopen` + 检查 `/etc/resolv.conf` |
| 吞吐上不去但延迟平稳 | 服务端队列算法与窗口 | `tc qdisc show` 确认 `fq` + `bbr` |
| 多终端同时高延迟且晚高峰明显恶化 | 公网跨地域路由拥堵 | 双向 `mtr -n -r -c 10 <IP>` 核验终点跳丢包与抖动 |
| 1GB 主机偶发服务重启或 SSH 无响应 | 内存 OOM / 磁盘满 | `dmesg -T \| grep -i oom` + `df -h` + `free -h` |
