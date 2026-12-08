# Linux 云主机网络基线评估笔记

> 厂商中立的个人技术笔记：硬件基线、验收指标与排障顺序，不涉及任何商业推荐或代理配置。

## 一、先归因，再考虑换机

1. **排除本机**：Wi-Fi 未回落 `2.4GHz`、网关 30 包 Ping 抖动 `< 5ms`（见 [wifi-doctor-commands.md](./wifi-doctor-commands.md)）。
2. **排除服务端漂移**：已生效 `fq + BBR`、`tcp_fastopen=0`、`tcp_ecn=0`，`resolv.conf` 仅含可达上游（见 [server-routing-pitfalls.md](./server-routing-pitfalls.md)）。
3. **再看公网**：多时段仍有终点丢包 `> 5%` 或 RTT P95 剧烈抖动，才是路由或机房瓶颈。

## 二、推荐基线

| 维度 | 建议 | 说明 |
| :--- | :--- | :--- |
| 系统 | `Debian 12` / `Ubuntu 24.04 LTS`（`x86_64`） | 原生支持 `BBR`、`fq`、`systemd` |
| CPU / 内存 | `>= 1 vCPU` / `>= 1GB` | 512MB 易 OOM；1GB 配 512MB `zram` 或 1GB Swap |
| 磁盘 | `>= 10GB SSD` | 限制 `journald` 体积（`SystemMaxUse=200M`） |
| 网络 | 独立公网 IPv4 | 便于访问控制与 IP 信誉观测 |

## 三、新机验收（只读）

```bash
cat /etc/os-release | grep PRETTY_NAME; uname -r; nproc; free -h; df -h /
curl -4 -s -o /dev/null -w "Down: %{speed_download} B/s | TTFB: %{time_starttransfer}s\n" "https://speed.cloudflare.com/__down?bytes=25000000"
for ns in 1.1.1.1 8.8.8.8 9.9.9.9; do dig +time=1 +tries=1 @"$ns" example.com A | grep -E "Query time:|status:"; done
mtr -n -r -c 10 <SERVER_IP>   # 早晚各测一次，以终点跳丢包与 StDev 为准
```

- **先验 IP，再压测**：开通后先用看板只读核验多源 GeoIP 一致性与 DNSBL（如前任滥用残留），再投入配置或大流量测速；部分服务商退款窗口限制流量（常见 72 小时内 `< 10 GB`），采购前请核对其退款与免责条款。
- 严禁高频探测脚本反复请求外部网站。

## 四、升级的投入产出比

1. 链路已达「零丢包 + BBR 吞吐充足 + IP 信誉一致」时，为更低绝对延迟加节点边际收益很低。
2. 需要容灾时，备机应满足**不同厂商、不同上游 ASN、不同机房**，并通过同等的丢包与 IP 信誉验收。
3. 上传或同步时全网卡顿多为家用路由器 Bufferbloat：在路由器上行启用 **SQM / CAKE**（限速至实测上行 85%–90%），收益往往大于换主机。
