# 澄径引擎（Clearpath Engine）· 内置 Mihomo 内核 + TUN 设计稿

> 状态：草案 v0.1（2026-12-08）· 范围：内置内核、特权服务、TUN 接管、直连名单（DNS 覆写 / Fake-IP 白名单 / 路由排除）与配套交互。

## 1. 目标与非目标

**目标**
1. 打开一个开关即可接管本机全部流量（TUN），首次只授权一次，之后无感启停。
2. 用户只需「粘贴网址 / 域名 / IP 段」，即可让这些目标在 TUN 下**真实解析、直连、不进隧道**（公司内网、NAS、打印机、内网 OA、公司 VPN 网段等），无需理解 fake-ip-filter / nameserver-policy / route-exclude。
3. 性能顶级：启动 TUN < 1.5s，改名单热加载 < 200ms 且不断开无关连接，空闲 CPU ≈ 0。
4. 永不断网：内核崩溃、应用被杀、休眠唤醒、切换 Wi-Fi 后网络自动恢复。
5. 与现有「防泄露盾 / 稳定性 / 出口识别」闭环：TUN 起来后自动验真。

**非目标（本期不做）**
- Apple Network Extension（需付费 Developer ID 与 Swift 数据通路）。
- 按应用分流（include/exclude-package/uid）——留接口，P3 再说。
- 内置任何节点或订阅源（合规红线，节点只来自用户自有 VPS / 用户自有订阅）。

## 2. 总体架构

```
┌──────────────── Clearpath.app（用户态） ────────────────┐
│ 前端 EngineTab / HUD 开关 / 直连名单编辑器               │
│        │ lib/tauri.ts（唯一 IPC 门面）                    │
│ engine/ (Rust)                                            │
│   ├ bypass.rs   名单解析 + 编译到 4 个落点                │
│   ├ compose     复用 subscription/compose（拆分 tun/dns） │
│   ├ helper_client.rs  ──本地 socket / 命名管道──┐         │
│   └ supervisor.rs     状态机 + 事件 engine://state         │
│ mihomo/ipc.rs  优先连「托管内核」控制口，回退外部客户端     │
└───────────────────────────────────────────────┼──────────┘
                                                ▼
┌──────── clearpath-helper（root / SYSTEM，常驻服务） ────────┐
│ 命令白名单：Start / Stop / Status / Restore / Version /     │
│            Uninstall（无任意执行、无任意路径）                │
│ 配置净化 → 拷入 root 专属目录 → 拉起固定路径 mihomo         │
│ 看门狗：崩溃退避重启；异常退出执行网络恢复（路由 / DNS）    │
└─────────────────────────────────────────────────────────────┘
```

## 3. 特权服务（clearpath-helper）

### 3.1 形态与安装
| 平台 | 形态 | 安装方式（一次授权） | 备注 |
| --- | --- | --- | --- |
| macOS 12+ | launchd daemon `/Library/LaunchDaemons/dev.clearpath.helper.plist` | 管理员授权执行安装脚本：拷贝 helper 与 mihomo 至 `/Library/PrivilegedHelperTools/clearpath/`（root:wheel 0755），`launchctl bootstrap system` | 当前无 Developer ID，不能用 SMAppService；将来具备签名后切换并增加代码签名校验 |
| Windows 10/11 | Windows 服务 `ClearpathHelper`（`windows-service` crate），LocalSystem | UAC 提权运行 `clearpath-helper.exe install` | wintun 由 mihomo 内置；核对目标版本 |
| Linux | systemd unit，或对 mihomo `setcap cap_net_admin,cap_net_bind_service` | pkexec | 非一期重点 |

- helper 是独立 crate（`app/helper/`，加入 Cargo workspace），作为 Tauri `externalBin` 随包分发；mihomo 同样以 `externalBin` 分发（GPL-3.0，独立进程调用，随包附 `LICENSE-mihomo` 与源码地址）。
- 版本耦合：helper 内嵌协议版本号；App 升级后检测到版本不一致，提示「需要更新网络服务」并一次授权重装。

### 3.2 IPC 与鉴权
- macOS：`/var/run/clearpath/helper.sock`，由 root 创建后 `chown <安装用户 uid>` + `0600`；服务端再用 `getpeereid` 校验 uid。
- Windows：命名管道 `\\.\pipe\clearpath-helper`，SDDL 只授权安装用户 SID + SYSTEM；服务端用 `GetNamedPipeClientProcessId` 校验客户端 exe 路径位于安装目录。
- 协议：长度前缀 JSON，单请求 ≤ 64KB，带协议版本；未知命令直接拒绝。

### 3.3 安全边界（fail-closed）
root 内核读取用户可写配置有提权风险，helper 必须**净化后再拷贝**：
- 强制覆盖：`external-controller` 仅允许 helper 生成的 unix socket / 命名管道 + 随机 `secret`（经 Status 返回给已鉴权客户端）；禁止 TCP 监听非回环地址。
- 删除 / 拒绝：`external-ui`、`external-ui-url`、任何 `type: file` 且路径越出 helper 运行目录的 provider、`listeners` 中特权端口以外的不明项、`script`。
- 只启动安装目录下的固定 mihomo 二进制，校验 SHA-256（构建期写入 helper）。
- 配置先 `mihomo -t -d <dir>` 校验通过才替换运行中配置。
- 新增 lint-arch 规则：`HELPER_COMMAND_ALLOWLIST`（命令枚举只能在 `helper/src/protocol.rs` 定义）、`NO_CORE_SPAWN_OUTSIDE_HELPER`。

### 3.4 网络恢复与看门狗
- 启动前快照：默认路由、各服务 DNS（macOS `networksetup -getdnsservers`，Windows 适配器 DNS），存 root 目录。
- 内核退出码非 0 / 被杀：helper 删除残留 utun 路由、还原 DNS，然后按 1s/2s/4s/… 退避重启（上限 5 次后停在「异常」并通知 App）。
- App 被杀：TUN 保持（用户预期是「代理还在」），托盘重启后重新接管状态；用户在设置里可选「退出 App 时关闭 TUN」。
- 监听休眠唤醒 / 网卡切换：触发 `auto-detect-interface` 重检 + DNS 缓存刷新 + 防泄露复检。

## 4. 内核运行参数（性能基线）

| 项 | 默认 | 理由 |
| --- | --- | --- |
| `tun.stack` | `mixed` | TCP 走系统栈（吞吐高），UDP 走 gVisor（兼容好） |
| `tun.mtu` | 9000（macOS/Linux）、1500（Windows） | 减少分片与系统调用；Windows 部分网卡驱动大 MTU 有问题 |
| `tun.auto-route` / `auto-detect-interface` | true | 傻瓜式 |
| `tun.strict-route` | true | 防泄露；局域网可达性交给 `route-exclude-address` |
| `tun.dns-hijack` | `any:53` | 已有 |
| `tun.route-exclude-address` | 私有网段 + 用户 CIDR（见 §5） | 内网流量根本不进 TUN：零开销、与公司 VPN 共存 |
| `profile.store-fake-ip` | true | 重启后 fake-ip 映射不失效，避免长连接被打断 |
| `dns.enhanced-mode` | `fake-ip` | 已有；首包零 DNS 等待 |
| 规则 | 用户名单编译为 `rule-providers` `type: inline`，`RULE-SET,…,DIRECT` | 千级条目也是 O(1) 域名树匹配，比逐条 `DOMAIN-SUFFIX` 快 |
| 变更策略 | 名单 / 规则 / DNS 变更走 `PUT /configs`（热加载）；只有 TUN 栈 / MTU 变更才重启内核 | 改名单不掉线 |

## 5. 直连名单：核心抽象（「一条输入 → 四个落点」）

用户不需要知道底层落点，只需添加一条「直连项」：

```rust
pub struct BypassEntry {
    pub id: String,
    pub raw: String,             // 用户原始输入，便于回显
    pub kind: BypassKind,        // Domain | Suffix | Keyword | Cidr
    pub value: String,           // 规范化后：oa.corp.com / +.corp.com / 10.8.0.0/16
    pub dns: BypassDns,          // Auto | System | Dhcp | Custom(Vec<String>)
    pub enabled: bool,
    pub source: BypassSource,    // Manual | Preset(id) | Suggested
    pub note: String,
}
```

### 5.1 输入解析（容错优先）
| 用户粘贴 | 解析结果 | 编辑器提示 |
| --- | --- | --- |
| `https://oa.corp.com:8443/login?x=1` | Domain `oa.corp.com`，并提议「整个 corp.com」 | 「oa.corp.com 直连（含真实解析）· 扩展到 *.corp.com?」 |
| `*.corp.local` / `.corp.local` | Suffix `+.corp.local` | 「corp.local 及所有子域名」 |
| `10.8.0.0/16` | Cidr | 「该网段不经过 TUN」 |
| `192.168.1.10` | Cidr `/32` | 同上 |
| `2001:db8::/32` | Cidr v6 | 同上 |
| `jira` （无点） | Domain 精确主机名 `jira` | 关键词仅接受显式 `DOMAIN-KEYWORD,jira`，避免误伤 `jira.atlassian.com` |
| 多行 / 逗号分隔 | 批量解析，逐条显示结果与错误 | 无效项标红，不阻塞其他项 |

已实现：自由文本解析在前端 `lib/bypass.ts`（即时预览，无 IPC）；Rust `subscription/bypass.rs::normalize_entries` 只接受规范形态（kind + value）并二次校验，是安全边界。

### 5.2 编译映射
| kind | `dns.fake-ip-filter` | `dns.nameserver-policy` | `rules`（置于最前） | `tun.route-exclude-address` |
| --- | --- | --- | --- | --- |
| Domain | `oa.corp.com` | 若 dns≠Auto：`oa.corp.com: [...]` | inline 域名集 → DIRECT | — |
| Suffix | `+.corp.com` | 若 dns≠Auto：`+.corp.com: [...]` | inline 域名集 → DIRECT | — |
| Keyword | `*corp*`（仅提示，范围大） | — | `DOMAIN-KEYWORD,…,DIRECT` | — |
| Cidr | — | — | inline ipcidr 集 → DIRECT（`no-resolve`） | ✅ 默认加入 |

`BypassDns` 解析为 mihomo nameserver：`Auto` → 现有 `direct_dns`；`System` → `system`；`Dhcp` → `dhcp://<当前物理网卡>`（复用 `platform/uplink.rs` 的物理网卡识别，公司内网 DNS 由 DHCP 下发，这是「到公司插上网线就能用」的关键）；`Custom` → 用户填写的内网 DNS（如 `10.0.0.53`）。

编译结果写入 `ComposeInput`，`compose_clash_yaml` 拆分为 `compose/{mod,tun,dns,rules}.rs`（单文件 ≤ 680 行），并保持现有 `NO_GEOIP_WITHOUT_NO_RESOLVE` 约束。

### 5.3 内置预设（一键卡片，可逐条关闭）
- **局域网与设备**：`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`100.64.0.0/10`、`fc00::/7`、`fe80::/10`、`+.local`、`+.lan`、`+.home.arpa`（默认开启）。
- **公司内网模板**：引导填写公司主域与内网 DNS，生成 Suffix + Custom DNS + 常见网段。
- **公共 Wi-Fi 认证页**：`captive.apple.com`、`+.msftconnecttest.com`、`connectivitycheck.gstatic.com` 等，保证酒店 / 机场 Wi-Fi 能弹出认证页。
- **系统服务**：Apple 推送 `+.push.apple.com`、NTP 等（与现有 `FAKE_IP_FILTERS` 合并去重，作为可见、可关的预设，而非隐藏硬编码）。

## 5.4 链式中转（线路机 → 落地机）— 已实现
- 数据：`ProxyChain { relay, landing, enabled }`，按节点名引用，同一落地机只挂一条链。
- 合成：复制落地节点为 `⛓ 线路机 → 落地机`，注入 `dialer-proxy: 线路机`；原节点保留。链式节点排在「节点选择」首位成为默认出口；自动测速 / 故障转移只纳入链式节点与未参与链路的普通节点，避免误选线路机直出。
- 引用节点缺失时告警 `CHAIN_NODE_MISSING` 并跳过，不阻断合成。
- 交互：按节点名识别「中转 / 线路 / 入口」与「落地 / 出口 / 家宽」，两节点订阅只需标注其中一个，即提示「一键串联」。

## 6. 交互设计

### 6.1 首次启用（3 步内联向导，不弹多层模态）
1. **授权一次**：「澄径需要安装一个网络服务来接管系统流量。之后开关 TUN 不再需要密码。」→ 系统授权框。
2. **选择线路**：自有 VPS 节点（来自节点总览） / 已导入订阅；默认选上次使用或延迟最低。
3. **完成**：自动启动 TUN → 自动执行防泄露验真 → 显示「已接管 · 出口 xx · IPv6 无泄露」。

### 6.2 主开关（HUD 浮窗 + 托盘菜单 + 驾驶舱同源状态）
- 一个开关「接管全部流量」+ 模式 `SegmentedControl`：规则 / 全局 / 直连。
- 状态：关闭 · 启动中（进度微动效）· 已接管（绿）· 异常自动恢复中（琥珀）· 需更新网络服务（引导按钮）。
- 托盘角标：TUN 开启时图标加实心点；HUD 增加一行后同步 `tray/layout.rs` 高度常量与单测。

### 6.3 直连名单页（驾驶舱新标签「澄径引擎」下的子区）
```
┌ 直连名单 ──────────────────────────────────────── 已生效 · 23 条 ┐
│ [ 粘贴网址、域名或 IP 段，回车添加…                    ] [添加] │
│   ↳ oa.corp.com → 直连 · 真实解析（DHCP DNS）   [扩展到 *.corp.com] │
│ 预设  [局域网与设备 ●] [公共 Wi-Fi 认证 ●] [公司内网 +配置]       │
│ ─ 我的条目 ─────────────────────────────────────────────────── │
│ ● +.corp.com        域名后缀   DNS: 10.0.0.53     备注: 公司   ⋯ │
│ ● 10.8.0.0/16       网段      不经 TUN                         ⋯ │
│ ○ jira              关键词    ⚠ 范围较大                       ⋯ │
│ [导入文本] [导出]                                                │
└────────────────────────────────────────────────────────────────┘
```
- 添加即生效（热加载），行内 300ms「已生效」徽章（复用 `useTransientFlag`），失败则回滚并显示原因。
- 每条一个开关 + `⋯` 菜单（编辑 DNS、备注、删除）；不出现重复入口。
- 高级（折叠）：TUN 栈、MTU、strict-route、Fake-IP 网段、DNS 服务器、额外 YAML——复用现有 `CustomConfigEditor`。

### 6.4 智能辅助（P3）
- **「这个网站打不开？」**：输入网址 → 依次展示 DNS（fake / 真实）、命中规则、走向（直连 / 节点名）、直连与代理两路 HTTP 探测结果 → 一键「加入直连」。
- **内网自动发现**：从 `/connections` 流中发现「经代理但目的为私有地址」或「直连解析得到私有 IP 的域名」→ 轻提示「检测到 git.corp.com 指向内网，加入直连？」。
- **VPN 共存检测**：发现其他 utun / TAP 接口及其路由网段 → 建议加入 `route-exclude-address`。
- **冲突检测**：检测到其他 Mihomo / Clash TUN 正在运行 → 阻止启动并说明（复用 `mihomo/ipc.rs` 的外部客户端发现）。

## 7. 后端模块与 IPC

| 新增 / 修改 | 职责 |
| --- | --- |
| `app/helper/`（新 crate） | `protocol.rs`（命令枚举）、`server.rs`、`sanitize.rs`、`netrestore/{macos,windows}.rs`、`service/{macos,windows}.rs` |
| `src/engine/`（新） | `mod.rs`（IPC 命令收口）、`models.rs`、`bypass.rs`（解析 + 编译）、`helper_client.rs`、`supervisor.rs`（状态机、事件） |
| `subscription/compose.rs` | 拆分为 `compose/` 并接收 `ComposeInput { custom, bypass, tun }` |
| `mihomo/ipc.rs` | 新增 `Endpoint::Managed` 优先级最高 |
| `subscription/models.rs` | 已实现：`CustomConfig` 追加 `bypassLan` / `bypassCaptive` / `bypass` / `chains`（serde 默认值，旧文件无需迁移）；TunSettings 落地时再评估是否拆出 `engine.json` |
| `platform/process.rs` | helper 安装提权调用唯一入口 |

IPC 命令：`engine_status`、`engine_install_helper`、`engine_uninstall_helper`、`engine_start`、`engine_stop`、`engine_set_mode`、`engine_bypass_list`、`engine_bypass_parse`、`engine_bypass_save`、`engine_bypass_toggle_preset`。事件：`engine://state`（走 `emit_to_visible_windows`）。

## 8. 测试与门禁
- **T0 单测**：输入解析表驱动（§5.1 全部样例 + 畸形输入）；编译映射 golden YAML；配置净化负样本（注入 `external-ui`、越权 provider 路径、非回环 controller 必须被拒）；schema v2→v3 迁移；状态机转换。
- **T1 集成**：CI 下载固定版本 mihomo，对所有 golden 配置跑 `mihomo -t`（配置可被真实内核加载）；helper 协议鉴权负测（错误 uid / 未知命令 / 超长包）。
- **T2 手工矩阵**：macOS 12/14/15（Apple Silicon + Intel）、Windows 10/11；场景：公司 VPN 共存、休眠唤醒、Wi-Fi 切换、`kill -9` 内核与 App 后网络恢复、酒店认证页、IPv6 网络。
- 预览：`lib/preview.ts` 增加引擎状态与名单假数据，`pnpm --dir app dev` 1140×780 与 940×640 两档验收。

## 9. 里程碑
| 阶段 | 交付 | 验收 |
| --- | --- | --- |
| M1 引擎底座 | helper 安装 / 鉴权 / 净化 / 看门狗 / 网络恢复；托管内核 + TUN 开关；HUD 开关 | `kill -9` 后 3s 内网络恢复；TUN 启动 < 1.5s |
| M2 直连名单 | 解析 + 编译 + 编辑器 + 预设 + 热加载 | 名单变更 < 200ms 生效且无关连接不断 |
| M3 智能辅助 | 打不开诊断、内网发现、VPN 共存、冲突检测 | 手工矩阵通过 |
| M4 打磨 | 动效、文案、Titanium 皮肤、Windows 细节 | `bash scripts/check.sh` 全绿 |

## 10. 待决问题
1. **Apple Developer ID**：**已定 · 暂不申请**。一期为 launchd daemon + 管理员授权安装；helper 做 uid（`getpeereid`）+ 固定安装路径 + 内核 SHA-256 校验，预留签名校验接入点，具备签名后切换 SMAppService。
2. **mihomo 版本锁定与升级节奏**：**已定**。跟随 App 发版锁定（`scripts/engine-lock.json`，当前 v1.19.34），不在线升级内核。
3. **GPL 合规文案**：**已完成**。随包附 `licenses/mihomo-LICENSE` 与 `THIRD_PARTY_NOTICES.md`（含源码地址），README 合规声明增补第三方组件一条。
4. **退出 App 是否关闭 TUN**：**已定 · 保持运行**。设置「澄径引擎 → 退出澄径时关闭 TUN」可改（`AppSettings.engine_stop_on_quit`，默认 `false`）。
5. **macOS TUN 下直连域名 DNS 为「系统」是否回环**：待真机验证（`nameserver-policy` 指向系统解析器时，系统 DNS 自身是否又被 `dns-hijack` 截回）。

## 11. M1 实现状态（2026-12-08）

已落地：`app/helper/`（workspace 成员，命令白名单 Start/Stop/Status/Restore/Version/Uninstall）、配置净化、SHA-256 内核校验 + `mihomo -t` 预检、启动前网络快照与异常退出先恢复再退避重启（1s/2s/4s… 封顶 32s，连续 5 次失败停在「异常」，稳定 60s 清零）、开机自恢复；App 侧 `src/engine/`（纯函数状态归约 + 监督轮询，推送 `engine://state`）、`Endpoint::Managed` 最高优先级、6 个 IPC 命令、HUD「接管全部流量」开关（浮窗高度 468 → 530）、设置页「澄径引擎」分区；`compose/{mod,tun,dns,rules}.rs` 拆分与 `tun.mtu` / `strict-route` 参数；lint 规则 `HELPER_COMMAND_ALLOWLIST` / `NO_CORE_SPAWN_OUTSIDE_HELPER`（`scripts/lint-engine.mjs`，含负样本单测）。

与上文设计的偏差（均为安全或可行性取舍）：
- **控制器改为回环 TCP + 随机端口 + 随机 secret**，而非 unix socket：mihomo 的 unix controller 不校验 secret 且会把 socket 改成 `0666`，存在 TOCTOU 与同机任意进程接管风险；回环 + 48 位十六进制 secret 经已鉴权的 Status 下发。
- **Start 帧上限 2 MiB**（其余命令仍为 64KB）：大订阅合成后的配置可超过 64KB。
- **残余风险**：App 侧仍可通过控制器 `PUT /configs` 直接下发配置（绕过 helper 净化）。缓解：mihomo 自身 `IsSafePath` + helper 以 `env_clear` 启动内核（不注入 `SAFE_PATHS`）。M2 计划由 helper 代理控制器、只放行白名单路由。
- **日志级别**封顶 `warning`，防止 root 进程日志放大写盘。

打包与开发：`node scripts/prepare-engine.mjs [--target <triple>] [--dev]` 下载锁定版本 mihomo（校验 SHA-256）、构建 helper（构建期写入内核摘要）并放入 `app/src-tauri/binaries/`（已 gitignore）；`--dev` 另将二者放到 `target/debug/` 供 `tauri dev` 安装。`externalBin` 与许可证资源只写在 `tauri.release.conf.json`，发版工作流在 `tauri build` 前执行该脚本。

已验证：helper / App 单测、macOS clippy、Windows 交叉 clippy；合成配置（链式中转 + 直连名单 + MTU + strict-route）经 helper 净化后由真实 mihomo v1.19.33 `-t` 通过；HUD 与设置页在 1140×780 / 940×640 预览。**未验证（需真机）**：实际授权安装（osascript / UAC）、`kill -9` 后 3s 内网络恢复、TUN 启动耗时、问题 5。

## 12. 订阅模式与线路选择器（v1.7.0）

- **订阅模式**：未接入自建主机、但存在有节点的订阅时，轮询不再生成演示快照，而由 `subscription/live.rs` 产出真实快照（沿用无主机槽位 id，附 `subscription` 字段）：延迟为经当前出口节点的 `GET /proxies/{name}/delay` 实测，抖动 / 丢包 / 健康分复用 `metrics` 历史（独立键 `subscription-live`），流量与连接来自本机内核，订阅流量与到期来自 `Subscription-Userinfo`。内核未连接时不记样本，徽章显示「未接管」。
- **线路选择器**：`mihomo/proxies.rs` 选定用户实际操控的选择组（优先合成配置的「🚀 节点选择」，否则取名称含 proxy / 节点 / 选择且成员最多的 Selector），返回成员、最近延迟、地区与真实出口叶子节点；切换走 `PUT /proxies/{group}` 后 `DELETE /connections` 让新线路立即生效；测速走 `GET /group/{group}/delay`（超时 2.5s，低于控制器 3s 请求上限）。合成配置新增自定义 `GLOBAL` 组（指向「节点选择」+ DIRECT），全局模式与规则模式的线路选择一致。
- **订阅说明伪节点**：解析阶段按名称过滤「剩余流量 / 套餐到期 / 官网」等条目（若过滤后为空则保留原列表）。
- **界面**：浮窗头部显示真实出口节点，点按打开选择器（懒加载，浮窗内容淡出、选择器上滑）；驾驶舱以「线路总览」替代主机面板并隐藏仅适用于主机的页面；托盘悬停卡与右键菜单同步显示出口节点；完全未配置时总览顶部提供「导入订阅 / 接入主机」入口。
