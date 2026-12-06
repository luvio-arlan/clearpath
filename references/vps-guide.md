# 澄径 Clearpath · Linux 云主机网络基线评估与选型技术笔记

> **定位说明（SSOT · 厂商中立）**
> 本文为个人极客开源技术分享笔记，仅总结**云主机硬件规格、Linux 发行版选择、跨地域网络质量量化指标及验收排障方法**，不涉及任何特定商业云厂商推荐、返佣链接或代理服务配置。

---

## 一、先做本机归因，再评估是否需要调整云主机

在怀疑远端 Linux 服务器网络不佳、准备迁移机房或升级配置前，建议先做本地量化归因（可结合 Clearpath 桌面看板只读历史，位于 `~/.config/clearpath/`）：

1. **先排除本机局域网瓶颈**：运行本机 Wi-Fi 串行诊断（见 [wifi-doctor-commands.md](./wifi-doctor-commands.md)），确认终端未回落 `2.4GHz`、网关 30 包 Ping 抖动 `< 5ms` 且无同频强干扰。
2. **先排除服务端软件与内核漂移**：确认远端 Linux 主机已生效 `fq + BBR`、`tcp_fastopen=0`、`tcp_ecn=0` 且 `/etc/resolv.conf` 仅包含可达上游（详见 [server-routing-pitfalls.md](./server-routing-pitfalls.md)）。
3. **再看公网链路硬指标**：在上述基线均正常的前提下，若连续多时段观测仍存在高丢包（`> 5%`）或 RTT P95 剧烈抖动，才属于底层公网路由或机房负载瓶颈。

---

## 二、轻量 Linux 开发/运维主机推荐硬件基线

| 维度 | 建议基线 | 说明 |
| :--- | :--- | :--- |
| **操作系统** | `Debian 12` / `Ubuntu 24.04 LTS`（`x86_64`） | 内核版本较新，原生支持 `BBR`、`fq` 与 `systemd`，软件生态稳定 |
| **CPU / 内存** | `>= 1 vCPU` / `>= 1GB RAM` | 512MB 以下实例在 `apt` 更新或高并发连接时极易触发 OOM；1GB 实例建议配 512MB `zram` 或 1GB Swap |
| **磁盘** | `>= 10GB SSD / NVMe` | 需限制 `journald` 日志体积（如 `SystemMaxUse=200M`）防日志占满根分区 |
| **网络** | 独立公网 IPv4 | 便于 SSH 运维、端口访问控制与公网 IP 信誉状态观测 |

---

## 三、新机验收核心指标与只读测试命令

拿到一台新的 Linux 云主机后，可通过以下只读命令快速建立性能与网络基线：

### 1. 系统版本、内核与硬件规格核验
```bash
cat /etc/os-release | grep PRETTY_NAME
uname -r && nproc && free -h && df -h /
```

### 2. 基础下载吞吐与 DNS 响应基准
```bash
# 测试公共 CDN 下载速率
curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s | TTFB: %{time_starttransfer}s | Total: %{time_total}s\n" \
  "https://speed.cloudflare.com/__down?bytes=25000000"

# 测试 DNS 解析延迟
for ns in 1.1.1.1 8.8.8.8 9.9.9.9; do
  dig +time=1 +tries=1 @"$ns" example.com A | grep -E "Query time:|status:"
done
```

### 3. 公网链路往返延迟与丢包评估
在本地与云主机之间执行 `mtr`（建议避开单次偶然波动，分早晚两个时段抽样）：
```bash
mtr -n -r -c 10 <SERVER_IP>
```
重点关注：
- **最后一跳丢包率**：中间路由节点因 ICMP 限速显示的丢包可忽略，应以终点跳的真实丢包为准。
- **RTT 均值与标准差（StDev）**：相比绝对延迟，低抖动（低 StDev）与零丢包对交互式 SSH 与 API 请求体验影响更大。

### 4. 公网 IP 属性与公开信誉状态核验（只读）
```bash
# 查看公网 IP 基础归属信息（只读）
curl -4 -s https://ipinfo.io
```
- 建议通过 Clearpath 桌面看板的只读监测面板核验多源 GeoIP 一致性、5 大活跃 DoH DNSBL 状态（自动过滤 `127.255.255.*` 公共解析器策略码）及出站 25 端口状态。
- 严禁运行高频探测脚本反复请求外部网站，以免触发目标站点速率限制或影响 IP 信誉。

---

## 四、容灾冗余、上行队列（SQM）与升级投入产出比评估

当现有跨地域链路已达到「零丢包 + BBR 吞吐充足 + 出口 IP 信誉一致」基线时，盲目为追求更低绝对延迟而叠加新区域节点往往边际收益极低，反而增加分流维护复杂度与地域漂移风险。建议按以下投入产出比（ROI）顺序演进：

1. **零成本消除维护单点（优先）**：若采用「入口 + 后端」两跳架构且入口主机自身公网 IP 信誉健康，优先在入口主机增配独立的「纯直出维护备用入口」（详见 [server-routing-pitfalls.md](./server-routing-pitfalls.md)），即可零成本解决后端重启或变更时的断流空档期。
2. **跨厂商、跨上游容灾备机（防范入口级单点）**：若需防范入口主机所在机房或上游整体故障，备机必须满足**不同云厂商、不同上游 ASN、不同物理机房**（避免主备共享同一上游导致同时波动），且须通过与主节点同等标准的公网链路丢包测试与只读 IP 信誉基线验收后再纳入备用；对新晋服务商建议先按月实测晚高峰表现，谨慎盲目长周期预付。
3. **局域网缓冲膨胀（Bufferbloat）治理**：若本地网络在上传大文件、云盘同步或推送代码时出现全网新建连接握手耗时飙升（p95 显著恶化）或满载 RPM 骤降，瓶颈通常位于家用路由器的队列缓冲而非云主机；在路由器侧针对上行链路启用 **SQM / CAKE**（限速至实测上行带宽的 85%–90%）往往比更换云主机带来更明显的全局流畅度提升。

---

## 五、后续配置入口

完成硬件与网络基线验收后，可继续参考：
- **内核调优与 1C1G 瘦身避坑**：[server-routing-pitfalls.md](./server-routing-pitfalls.md)
- **TCP BBR/FQ 参数模板**：[sysctl-bbr-tuning.conf](./sysctl-bbr-tuning.conf)
- **自动化运维编排流程**：[SKILL.md](../SKILL.md)
