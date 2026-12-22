# 架构、平台范围与工程决定

Clearpath 是 Tauri v2 桌面应用：React 前端运行在系统 WebView 里，Rust 后端负责网络探测、配置合成、代理控制与加密存储，特权 helper 负责需要 root / 管理员权限的内核监管和 TUN 操作。

## 模块图

```text
┌──────────── 前端 app/src ─────────────┐      ┌──────────── 后端 app/src-tauri/src ────────────┐
│ UI         views/ → components/       │      │ 接口      commands.rs · window_commands.rs ·   │
│              │                         │      │           ai_bridge/（MCP） · deep_link.rs     │
│ 应用服务   hooks/（状态、订阅、编排）   │      │ 应用服务  engine/ · jobs.rs · poller.rs ·      │
│              │                         │ IPC  │           inbox.rs · stability/ · ip_care/ ·   │
│ 领域       lib/*（纯函数）              │◀────▶│           exit_profile/ · subscription/mod.rs  │
│ 基础设施   lib/tauri.ts（唯一 invoke）  │      │ 领域      models.rs · validate.rs ·            │
│ 类型       types/（全层可用）           │      │           subscription/{parser,uri,compose}    │
└────────────────────────────────────────┘      │ 基础设施  storage/ · mihomo/ · ssh.rs · xui.rs │
                                                │           webdav.rs                            │
                                                │ 平台适配  platform/ · tray/                    │
                                                └────────────────────────────────────────────────┘
                                                          │ 本机 socket / 命名管道
                                                ┌──────── app/helper（特权服务） ────────┐
                                                │ kernel.rs · sanitize.rs · service/*   │
                                                └───────────────────────────────────────┘
```

## 依赖规则（全部由 `scripts/lint-arch.mjs` 机械执行）

| 规则 | 内容 |
| --- | --- |
| `LAYER_DIRECTION` | 前端只能向下依赖：`views → components → hooks → lib`，`types` 全层可用；下层不得反向引用上层 |
| `NO_IMPORT_CYCLE` | 前端模块之间不得出现循环 import（含纯类型 import） |
| `IPC_BOUNDARY` | 只有 `lib/tauri.ts` 可以调用 `invoke`；命令两端由 `IPC_CONTRACT_PARITY` 对齐 |
| `PLATFORM_CFG_RATCHET` | 平台分支 `#[cfg(target_os/windows/unix)]`（不含测试段）只在 `app/src-tauri/src/platform/` 里不受限；其余文件按 `scripts/platform-cfg-ratchet.json` 冻结，只降不升 |
| `FILE_SIZE` | 单文件上限 680 行 |
| Biome / knip | 前端 lint + 格式化零警告；未用文件、导出、依赖为零 |

## 状态、特权服务与内核连续性

- **状态与日志**：持久化位于 `~/.config/clearpath/`，结构版本由 `storage/schema.rs` 的 `SCHEMA_VERSION` 管理（破坏性变更必须追加 `MIGRATIONS` 与单测，禁止降级）。脱敏日志写入 `~/.config/clearpath/logs/clearpath.log`（512 KB 轮转）。
- **特权边界**：`app/helper` 只接受 `protocol.rs` 白名单命令（`HELPER_COMMAND_ALLOWLIST`），内核只能由 helper 启动（`NO_CORE_SPAWN_OUTSIDE_HELPER`）。helper 强制回环 TCP 控制器 + 随机端口/密钥，剔除外部控制面与越界路径，日志封顶 `warning`，校验内核 SHA-256 并通过 `mihomo -t` 预检后才原子落盘（内核与规则库锁定于 `scripts/engine-lock.json`）。
- **无损热重载与自愈**：配置字节未变时幂等跳过重载；热重载默认保留活跃长连接与 Fake-IP 映射（仅在出站模式或 Fake-IP 规则变化时按需清理），切换策略组节点时仅断开流经该策略组的连接；TUN 模式下每轮健康巡检自动核验并自愈系统 DNS 接管。macOS 网络服务仅在回环地址 `[::1]:53` 同时绑定 UDP/TCP，转发到原 TUN 解析地址时用 `IP_BOUND_IF` 限定到 utun。双协议自检成功后才写入回环 DNS，端口占用、隧道缺失或自检失败时保留原 TUN 解析路径；流量感知看门狗在存在实时吞吐或本机物理断网时不误断连接，确认卡死仅清理代理连接且恢复时不二次断流；内核异常退出先还原路由/DNS 再按 `1s..32s` 指数退避拉起（连续 5 次失败停在「异常」）。
- **AI 与跨境分流合成**：内置 DNS 预置 DoH 引导 `hosts` 并隔离本机 `/etc/hosts` 污染（`use-system-hosts: false`）；托管模式生成独立 `🤖 AI 服务` 策略组（优先绑定链式洁净落地或可用地区单节点，避开受限地区与跨 ASN 自动横跳）；合并模式自动修正上游策略组直接探活地址（`http://cp.cloudflare.com/generate_204`）与防抖容差，并将 OAuth / 实名校验及 AI 附属域对齐至同一 AI 出口。

## 平台范围

自 v9.0.5 起只维护 Apple Silicon Mac。下表和截图记录 v9.0.4 的跨平台实现，Windows 代码冻结，表中差异不再列入开发计划。

两端共用同一套 React 界面、设计令牌（`app/src/styles/palette.css`）与组件（`components/ui/`），前端仅通过 `get_platform_info` 读取能力位（`framelessWindow`、`supportsTrayTitle`），不按操作系统分叉业务逻辑。

| 能力 | macOS | Windows | 说明 |
| --- | --- | --- | --- |
| 主窗口 | 系统标题栏 + 液态玻璃（`NSVisualEffect`） | 无边框 + 自绘窗口按钮，DWM 圆角 + Acrylic | `framelessWindow` 控制自绘按钮 |
| 托盘浮窗与读数 | 菜单栏下方非激活 `NSPanel`，文字显示网速/延迟 | 任务栏上方无边框浮窗，图标换色表示健康度 | `supportsTrayTitle` |
| 系统代理 | `networksetup` 逐服务设置并回读校验 | 注册表 + WinINet 通知并回读校验 | `platform/sys_proxy.rs` |
| TUN 与特权服务 | `launchd` 守护进程（65536 FD 上限），AppleScript 授权 | Windows 服务，UAC 授权 | 升级仅比对 helper 指纹 |
| 本机控制通道 | Unix 域套接字 | 命名管道（忙时退避重试） | `platform/local_ipc.rs` |
| Wi-Fi 诊断与修复 | 系统 Wi-Fi 输出解析 + 可回退安全修复 | WLAN API + `netsh` + 可回退安全修复 | `wifi/` |
| 睡眠与唤醒感知 | 原生睡眠 / 唤醒通知 + 时钟跳变兜底 | 时钟跳变兜底（待接入原生通知） | 见下方待办迁移 |
| 自动更新与冒烟 | Ed25519 签名清单 + `--smoke` 预算门禁 | 同左 | `scripts/release-manifest.mjs` |

预览布局对照（`pnpm dev:web` + `?platform=macos|windows`）：

| | macOS 能力位 | Windows 能力位 |
| --- | --- | --- |
| 主窗口 1140×780 | ![macOS 主窗口](./images/parity/main-macos.png) | ![Windows 主窗口](./images/parity/main-windows.png) |
| 托盘浮窗 | ![macOS 浮窗](./images/parity/popover-macos.png) | ![Windows 浮窗](./images/parity/popover-windows.png) |

## 待办迁移

存量已由棘轮冻结（ADR-0001），每完成一步即从表中删除：

| 内容 | 前提 |
| --- | --- |
| `tray/mod.rs` 的平台分支迁到 `platform/tray_*.rs` | macOS 非激活 `NSPanel` 行为敏感，单独切片并真机回归 |

## 防踩坑约束与常见改动入口

- **本机与 VPS 数据不串**：代理页只展示本机视角（1Hz `cockpit://live-traffic` + `get_live_traffic_history`，延迟取当前出站线路），不得读取按 VPS 节点存储的 `snapshot.history` / `rttMs`；`useEngine`、`useLines`、`useExitProfile`、`useLiveTraffic` 为模块级共享缓存。
- **轮询与缓存**：可见窗口轮询用 `useVisibleInterval`，恢复时至多补一次。后端用 `clock::is_fresh` 排除未来时间戳和已过期的记录。主机轮询、订阅快照和即时检测统一用 `LocalShieldStatus::apply_exit` 更新出口字段，DNS 结果单独处理。
- **复用既有原语与最小 diff**：优先复用既有组件与工具（`Controls.tsx`、`Select.tsx`、`Primitives.tsx`、`RegionMark.tsx`、`charts/TimeSeriesChart`、`lib/display.ts`、`lib/floating.ts`、`ssh::run_output_bounded`、`storage::SaveGate`）；界面零 emoji（`lib/display.ts` 剥离换 `RegionMark`），静音区加 `data-sound="off"`。
- **macOS 浮窗暗坑**：托盘浮窗（`tauri.conf.json` 中 `"create": false`）必须在 `platform/window.rs` 中于挂入 `WKWebView` 前先转非激活 `NSPanel`（保持与 `TaoWindow` 等大 ivar 布局），否则 WebKit KVO 会跳过改类或导致切主题闪退。

| 任务 | 入口 |
| --- | --- |
| 新增 / 修改 IPC 命令 | `commands.rs` → `lib.rs` `generate_handler![]` → `app/src/lib/tauri.ts` → `app/src/types/telemetry.ts` |
| 新增远端体检项 | `ssh_audit.rs`（`AUDIT_SCRIPT` + `build_items` + 单测） |
| 内核默认值 / 一键安心 | Rust `CustomConfig::default` 与前端 `DEFAULT_CUSTOM_CONFIG` 同步修改（`tests/invariants.rs` 校验） |
| 持久化结构变更 | `storage/schema.rs` 递增 `SCHEMA_VERSION` 并追加 `MIGRATIONS` + 迁移单测 |
| 运维脚本与文档 | 幂等脚本放 `scripts/vps-*.sh`；调优笔记放 `references/`；`SKILL.md` 只做意图路由 |
| 发版 | 干净的 `main` 上执行 `pnpm release patch`，自定义说明与回滚见 [RELEASE.md](./RELEASE.md) |

## 工程决定

仍然生效的架构取舍（ADR），决定作废时直接删除，编号不复用。

- <a id="adr-0001"></a>**ADR-0001 · 按切片演进与棘轮冻结**：新规则零违规接入，存量用只降不升棘轮冻结；重构与行为修改不混在同一提交。
- <a id="adr-0002"></a>**ADR-0002 · tag 由发布流水线在验证后创建**：`pnpm release` 从 `main` 触发流水线以复用 Actions 缓存；先建草稿 Release，Apple Silicon 安装包冒烟通过转正时才创建 `vX.Y.Z` tag。
- <a id="adr-0003"></a>**ADR-0003 · 单一静态工具链**：前端统一用 Biome（`lineWidth: 160`）与 knip，分层方向、循环依赖与平台棘轮统一收口至 `scripts/lint-arch.mjs`。
- <a id="adr-0004"></a>**ADR-0004 · 本机 0600 凭据存储**：`secrets.json` / `intel_keys.json` 采用 `0600` 私有文件与内存缓存，避免未公证/ad-hoc 签名更新时触发 macOS 钥匙串重复授权弹窗。
- <a id="adr-0005"></a>**ADR-0005 · macOS 签名与公证按凭据条件执行**：CI 配齐 Apple 证书凭据时自动签名、公证并 `spctl` 复核；缺省保持 ad-hoc 签名并在发布页如实标注。自动更新完整性由 Ed25519 验签独立保证。
- <a id="adr-0006"></a>**ADR-0006 · 版本号以 `app/package.json` 为唯一来源**：发版脚本同步 `tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock`，`VERSION_PARITY` 门禁阻断漂移。
- <a id="adr-0008"></a>**ADR-0008 · 冒烟启动卡运行时预算**：`--smoke` 模式重定向临时数据目录，禁止连接或安装本机特权服务，也不启动 AI 桥接，连续三次启动取中位数校验首屏耗时、常驻内存与空闲 CPU（对照 `app/budget.json`）。
- <a id="adr-0009"></a>**ADR-0009 · `AGENTS.md` 只做入口**：根目录仅保留一份 `<= 30` 行的 `AGENTS.md`（`CLAUDE.md` 软链），可机械化规则一律编入 `lint-arch`。
- <a id="adr-0010"></a>**ADR-0010 · 根目录 `package.json` 仅做脚本转发**：应用依赖和锁文件在 `app/`，根目录不提交 pnpm 自动生成的工具链锁文件，统一转发 `pnpm dev / check / release` 至 `app/` 与 `scripts/`。
- <a id="adr-0011"></a>**ADR-0011 · 聚焦 Apple Silicon**：从 v9.0.5 起只维护 `aarch64-apple-darwin`。内核锁、CI、安装包预算和更新清单同步限定此目标。历史发布保留，停止 Intel Mac 和 Windows 构建与更新。
