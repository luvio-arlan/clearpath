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
                                                          │ Unix 域套接字
                                                ┌──────── app/helper（特权服务） ────────┐
                                                │ kernel.rs · sanitize.rs · service/*   │
                                                └───────────────────────────────────────┘
```

## 依赖与构建检查

| 规则 | 内容 |
| --- | --- |
| `LAYER_DIRECTION` | 前端只能向下依赖：`views → components → hooks → lib`，`types` 全层可用；下层不得反向引用上层 |
| `NO_IMPORT_CYCLE` | 前端模块之间不得出现循环 import（含纯类型 import） |
| `IPC_BOUNDARY` | 只有 `lib/tauri.ts` 可以调用 `invoke`；命令两端由 `IPC_CONTRACT_PARITY` 对齐 |
| `PLATFORM_BOUNDARY` | 将系统调用放在 `platform/` 或已有的适配入口。业务模块通过接口调用。边界清单见 [lint-garden.mjs](../scripts/lint-garden.mjs) |
| `STARTUP` | [检查构建清单](../scripts/check-startup.mjs)，主窗口和菜单栏按需加载，首屏不引入另一窗口、Wi-Fi 诊断、IP 养护或规则编辑器 |
| Biome / knip | 前端 lint + 格式化零警告；未用文件、导出、依赖为零 |

## 状态、特权服务与内核连续性

- **状态与日志**：持久化位于 `~/.config/clearpath/`，结构版本由 `storage/schema.rs` 的 `SCHEMA_VERSION` 管理（破坏性变更必须追加 `MIGRATIONS` 与单测，禁止降级）。脱敏日志写入 `~/.config/clearpath/logs/clearpath.log`（512 KB 轮转）。`custom_config.json` 按路径、设备号、inode、状态变更时间与大小缓存解析成功的结果，写入与恢复时主动失效，轮询与测速不再反复读盘；外部直接改文件也会因元数据变化刷新。启动、配置编辑、热重载和导出遇到读取或解析错误时中止，保留原文件。
- **防护总览**：内置服务通过可选状态字段上报已应用配置中的 Fake-IP，旧服务和外部内核未提供时显示未知。仅在规则模式识别内核返回的有效 QUIC 拦截规则。四项均确认开启才显示就绪。修复只更新明确关闭的对应字段，保留附加 YAML。
- **前端容错**：页面、浮窗内容与根壳层由 `components/ErrorBoundary.tsx` 隔离，崩溃只影响所在区域并写入日志（`ui.crash` / `ui.root-crash`），不整窗白屏。命令面板（`⌘K`）与快捷键分发见 `hooks/usePaletteActions.ts`、`hooks/useAppShortcuts.ts` 与 `lib/shortcuts.ts`。
- **特权边界**：`app/helper` 只接受 `protocol.rs` 白名单命令（`HELPER_COMMAND_ALLOWLIST`），内核只能由 helper 启动（`NO_CORE_SPAWN_OUTSIDE_HELPER`）。helper 强制回环 TCP 控制器 + 随机端口/密钥，剔除外部控制面与越界路径，日志封顶 `warning`，校验内核 SHA-256 并通过 `mihomo -t` 预检后才原子落盘（内核与规则库锁定于 `scripts/engine-lock.json`）。
- **订阅一致性**　订阅正文与索引共用 [恢复事务](../app/src-tauri/src/storage/restore.rs)。先写入并校验暂存文件，再发布回滚日志和目标文件。中断后先恢复上次提交前的状态。读写按锁串行，只有成功解析的索引可缓存。异步刷新结果与批量导入按订阅修订时间核对，避免旧请求覆盖新内容或重新加入已删除的订阅。
- **订阅容量**　[解析入口](../app/src-tauri/src/subscription/parser/limits.rs)在阻塞线程上读取至多 5,001 条有效记录，先检查容量再隐藏流量与到期提示。新导入或刷新超过 5,000 条时整份拒绝。已保存在本地的超限原文仍可备份，预览与托管沿用旧版 2,000 条行为并提示拆分。旧备份的条数需要按旧解析逻辑复算。预览缓存只持有公开字段，最多 12 份、合计 10,000 条。
- **配置边界**　保存、合成、导出和 Agent 写入在归一化前检查容量。前端在 [configLimits.ts](../app/src/lib/configLimits.ts) 提示，后端以 [models.rs](../app/src-tauri/src/subscription/models.rs) 和 [config_save.rs](../app/src-tauri/src/subscription/config_save.rs) 为准，[一致性测试](../app/src-tauri/tests/invariants.rs)防止两端分歧。启动帧按 JSON 编码后的字节数检查 2 MiB 上限，超限时不写帧头。这与订阅原文的 4 MiB 上限分别计算。
- **运行时重载**　配置未变时跳过重载。热重载默认保留活跃长连接与 Fake-IP 映射，仅在出站模式或 Fake-IP 规则变化时按需清理。切换策略组节点时只断开流经该组的连接。流量看门狗在有实时吞吐或物理断网时不清理连接，确认卡死只清理代理连接。冷却期内达到失败阈值的线路在冷却结束后重新判断，同一次持续故障只清理一次。
- **实时连接**　[连接页](../app/src/components/activity/ActivityPanel.tsx)的筛选结果用于分页、应用分组、匹配速率和批量操作。打开确认框时固定连接 ID 与开始时间，[内核适配](../app/src-tauri/src/mihomo/connections.rs)重新读取连接并逐个比对，最多并行断开 4 条。跳过已消失、开始时间未知或标识已复用的记录。超时不重发，也不扩大操作范围。
- **内核恢复**　服务启动时给已存配置换用本次生成的控制器，再校验和启动。服务退出保留自启意图，主动断开或卸载时取消。每 30 秒检查控制器，连续 3 次无响应或内核异常退出后，先尝试恢复系统网络，再依次等待 1、2、4、8、16 秒重试。启动进程失败同样计数。5 次自动恢复均失败就停止，连续运行 60 秒后健康巡检可重置计数。
- **内核日志**　[日志输出](../app/helper/src/kernel/output.rs)在启动时新建私有文件，标准输出与错误输出都以追加方式写入。健康巡检发现文件超过 4 MiB 时整理并保留最近的 32 KiB。两个巡检之间大小可以暂时超过阈值，日志整理失败不触发内核重启。
- **系统 DNS**　仅 TUN 会话接管。确认路由经 `utun` 后，服务在 `[::1]:53` 绑定 UDP 和 TCP，用 `IP_BOUND_IF` 将转发限定到隧道。双协议自检通过才写回环地址，端口冲突或自检失败则使用隧道解析地址。未确认隧道路由时不写系统 DNS。写入前按网络服务保存原值，写入后回读。退出或异常时仅恢复仍由本程序接管的服务，跳过已手动改动的解析器。保留未确认恢复的条目，再随巡检重试最多 3 次。`dnsPending` 独立于内核运行状态，失败的恢复不会被显示为正常断开。
- **AI 与跨境分流合成**：内置 DNS 预置 DoH 引导 `hosts` 并隔离本机 `/etc/hosts` 污染（`use-system-hosts: false`）；托管模式生成独立 `🤖 AI 服务` 策略组（优先绑定链式洁净落地或可用地区单节点，避开受限地区与跨 ASN 自动横跳）；合并模式自动修正上游策略组直接探活地址（`http://cp.cloudflare.com/generate_204`）与防抖容差，并将 OAuth / 实名校验及 AI 附属域对齐至同一 AI 出口。

## 请求调试与 AI 权限

- [请求面板](../app/src/components/activity/RequestInspector.tsx) 按需加载。主窗口逐次确认，[原生客户端](../app/src-tauri/src/inspect.rs) 只允许一个在途测试，切页时按请求编号取消。没有常驻抓包进程、证书安装、系统重定向或 MCP 发包入口。SSE 按空行确认事件，WebSocket 记录完整的应用消息。断流、握手失败、时间窗与容量上限分别标记。
- [HAR 解析器](../app/src/lib/inspection.ts) 从不可信归档中只投影白名单字段，忽略 URL、请求头、正文与文件名。归档等待时间取 `timings.wait`，与主动测试从发起至响应头的耗时口径不同。WebSocket 归档的相对时间从首条可用消息起算。时间线最多 40 项。
- [本地桥接](../app/src-tauri/src/ai_bridge/server.rs) 使用标准输入输出与仅回环可达的桥接端口。令牌每次启动与切换通道时轮换。工具调用进入分发前检查授权，返回前递归脱敏。写授权只存内存，同时校验墙上时钟与单调时间。客户端共享同一授权，未实现逐客户端身份绑定。
- [协议入口](../app/src-tauri/src/ai_bridge/mcp.rs) 支持 `server/discover` 和旧版 `initialize`，以 `structuredContent` 和对应的 JSON 文本返回成功结果。`diagnose_network` 只用当前引擎和近期缓存，遥测有效期 60 秒，Wi-Fi 和泄露检查有效期 5 分钟。没有模型密钥或内建云推理。
- [配置保存](../app/src-tauri/src/subscription/config_save.rs) 在引擎操作锁内做字段合并、上限检查、校验、应用和带前值核对的落盘。失败时尝试重新加载磁盘版本。成功的 AI 编辑在内存中留一个撤销点。`rollback_config` 需要当前撤销点 ID 和写授权，恢复前核对完整当前配置，避免覆盖其他编辑。

## 平台范围

仅维护 Apple Silicon Mac（`aarch64-apple-darwin`）。支持范围见 [ADR-0011](#adr-0011)。

- 前端通过 `get_platform_info` 读取 `framelessWindow` 和 `supportsTrayTitle`。主窗口使用系统标题栏，菜单栏显示网速或延迟，浮窗使用非激活 `NSPanel`。离线预览见 [主窗口](./images/parity/main-macos.png) 和 [托盘浮窗](./images/parity/popover-macos.png)。
- `platform/sys_proxy.rs` 通过 `networksetup` 逐服务设置并回读校验。特权 helper 由 `launchd` 管理，使用 Unix 域套接字与应用通信。
- 睡眠与唤醒优先使用系统通知，时钟跳变检测作为兜底。由轮询器统一处理唤醒，只清理可确认在休眠前建立的代理连接。检测到局域网地址变化时刷新网络缓存并重新检测出口，不主动断开会话。切网或唤醒时隐藏窗口也清空旧出口和线路目录。后台轮询只读取主策略组和当前出站，前台线路列表按需展开所有组。带时间戳的测速样本须来自本次网络且在最近 3 分钟内，兼容未提供时间戳的内核。平台实现见 [power.rs](../app/src-tauri/src/platform/power.rs)。

修改 `tray/mod.rs` 的平台分支时保持 [ADR-0001](#adr-0001) 的依赖约束，在真机回归非激活 `NSPanel` 的焦点和收起行为。

## 防踩坑约束与常见改动入口

- **桌面构建**：Tauri 和启动依赖检查使用 `vite build --mode desktop`，排除浏览器预览样本。[启动检查](../scripts/check-startup.mjs)验证两种窗口能独立加载、工具页面按需导入及静态资源完整。日志按文件去重，报告菜单栏预载（面板、右键菜单、提示层）、主窗口默认连接页（含提示层）及全部 JS 和 CSS 的字节数。浏览器调试使用 `pnpm dev:web`。线路列表超过 150 条时按可视范围渲染；调整地区标题高度、行间距时须同步 `visibleSections` 和两档窗口的滚动测试。

- **本机与 VPS 数据不串**：代理页只展示本机视角（1Hz `cockpit://live-traffic` + `get_live_traffic_history`，延迟取当前出站线路），不得读取按 VPS 节点存储的 `snapshot.history` / `rttMs`；`useEngine`、`useLines`、`useExitProfile`、`useLiveTraffic` 为模块级共享缓存。
- **进程边界**　[常驻服务](../app/src-tauri/src/desktop/service.rs)持有采样、MCP 授权、网络状态、配置、菜单栏图标和快捷键，不创建 WebView。服务通过匿名 Unix 套接字对启动同一可执行文件的[界面进程](../app/src-tauri/src/desktop/client.rs)。子进程验证对端 PID、父进程和映像路径，分离标准输入。通道限制在途请求、帧长度与队列容量。窗口身份取自原生 WebView，[服务路由](../app/src-tauri/src/desktop/router.rs)默认拒绝浮窗未列明的操作。订阅深链只投递通知，由主窗口取走待确认内容。两个进程使用同一登录用户，进程分离不提供系统级文件沙箱。
- **关窗与恢复**　[窗口回收](../app/src-tauri/src/tray/idle.rs)只响应明确关窗。主页面确认处于安全的空闲概览后等待 12 秒，再检查序号、可见性和全屏状态。缺少确认时保留页面。浮窗隐藏 5 秒后释放 WKWebView，宿主尚在时保留原生 NSPanel 和 AppKit 观察者。重新挂载时按逻辑点设置子视图边界，避免继承零尺寸。所有页面释放后，服务核对会话和最后一次显示请求，保存导航键、窗口几何与最大化状态，允许子进程退出。重新打开时优先使用菜单栏指定的目标页。主动退出和更新由服务执行，界面意外终止不改变代理状态。
- **后台工作**　[页面可见性](../app/src/lib/visibility.ts)控制主窗口遥测和速率订阅，恢复时先监听再补读缓存。非激活浮窗沿用原生事件控制。内核流量采集、看门狗、通知和网络接管独立运行。后台每秒检查收件箱目录修改时间，未完成交接及读取错误保留逐秒重试，空目录每 30 秒兜底扫描。自动更新检查复用 6 小时内的成功结果，手动刷新始终查询服务器。
- **轮询与缓存**：可见窗口轮询用 `useVisibleInterval`，恢复时至多补一次。后端用 `clock::is_fresh` 排除未来时间戳和已过期的记录。主机轮询、订阅快照和即时检测统一用 `LocalShieldStatus::apply_exit` 更新出口字段，DNS 结果单独处理。
- **复用既有原语与最小 diff**：优先复用既有组件与工具（`Controls.tsx`、`Select.tsx`、`Primitives.tsx`、`RegionMark.tsx`、`charts/TimeSeriesChart`、`lib/display.ts`、`lib/floating.ts`、`ssh::run_output_bounded`、`storage::SaveGate`）；界面零 emoji（`lib/display.ts` 剥离换 `RegionMark`），静音区加 `data-sound="off"`。
- **macOS 浮窗暗坑**：托盘浮窗（`tauri.conf.json` 中 `"create": false`）必须在 `platform/window.rs` 中于挂入 `WKWebView` 前先转非激活 `NSPanel`（保持与 `TaoWindow` 等大 ivar 布局），否则 WebKit KVO 会跳过改类或导致切主题闪退。

| 任务 | 入口 |
| --- | --- |
| 新增 / 修改 IPC 命令 | `commands.rs` → `desktop/router.rs` 或界面本地的 `lib.rs` → `app/src/lib/tauri.ts` → `app/src/types/telemetry.ts` |
| 新增远端体检项 | `ssh_audit.rs`（`AUDIT_SCRIPT` + `build_items` + 单测） |
| 内核默认值 / 一键安心 | Rust `CustomConfig::default` 与前端 `DEFAULT_CUSTOM_CONFIG` 同步修改（`tests/invariants.rs` 校验） |
| 持久化结构变更 | `storage/schema.rs` 递增 `SCHEMA_VERSION` 并追加 `MIGRATIONS` + 迁移单测 |
| 运维脚本与文档 | 幂等脚本放 `scripts/vps-*.sh`；调优笔记放 `references/`；`SKILL.md` 只做意图路由 |
| 发版 | 干净的 `main` 上执行 `pnpm release patch`，自定义说明与回滚见 [RELEASE.md](./RELEASE.md) |

## 工程决定

仍然生效的架构取舍（ADR），决定作废时直接删除，编号不复用。

- <a id="adr-0001"></a>**ADR-0001 · 平台边界**　新平台实现放入适配层。主窗口、托盘、主机探测和特权服务各有系统接口，修改时保留对应的回归测试。文件按职责拆分。
- <a id="adr-0002"></a>**ADR-0002 · tag 由发布流水线在验证后创建**：`pnpm release` 从 `main` 触发流水线以复用 Actions 缓存；Apple Silicon 安装包在构建机上冒烟通过后才建草稿 Release，转正时才创建 `vX.Y.Z` tag。
- <a id="adr-0003"></a>**ADR-0003 · 静态检查**　前端统一使用 Biome 与 knip。分层、循环依赖、平台边界和 IPC 契约由 [lint-arch.mjs](../scripts/lint-arch.mjs) 检查。
- <a id="adr-0004"></a>**ADR-0004 · 本机 0600 凭据存储**：`secrets.json` / `intel_keys.json` 采用 `0600` 私有文件与内存缓存，避免未公证/ad-hoc 签名更新时触发 macOS 钥匙串重复授权弹窗。
- <a id="adr-0005"></a>**ADR-0005 · macOS 签名与公证按凭据条件执行**：CI 配齐 Apple 证书凭据时自动签名、公证并 `spctl` 复核；缺省保持 ad-hoc 签名并在发布页如实标注。自动更新完整性由 Ed25519 验签独立保证。
- <a id="adr-0006"></a>**ADR-0006 · 版本号以 `app/package.json` 为唯一来源**：发版脚本同步 `tauri.conf.json`、`Cargo.toml` 与 `Cargo.lock`，`VERSION_PARITY` 门禁阻断漂移。
- <a id="adr-0008"></a>**ADR-0008 · 验证安装包**　`--smoke` 每次使用独立临时目录，退出时清理。禁用单实例、特权服务连接与安装、全局快捷键和 AI 桥接。对同一安装包连续启动三次，验收口径见[发布流程](./RELEASE.md#流水线)。
- <a id="adr-0009"></a>**ADR-0009 · 文档入口**　根目录 [AGENTS.md](../AGENTS.md) 说明命令、文档与凭据边界，`CLAUDE.md` 链接至同一文件。每个主题只维护一份说明，链接和章节由 [docs.test.mjs](../scripts/docs.test.mjs) 校验。
- <a id="adr-0010"></a>**ADR-0010 · 根目录 `package.json` 仅做脚本转发**：应用依赖和锁文件在 `app/`，根目录不提交 pnpm 自动生成的工具链锁文件，统一转发 `pnpm dev / check / release` 至 `app/` 与 `scripts/`。
- <a id="adr-0011"></a>**ADR-0011 · 聚焦 Apple Silicon**：从 v9.0.5 起只维护 `aarch64-apple-darwin`。内核锁、CI、安装包和更新清单同步限定此目标。历史发布保留，停止 Intel Mac 和 Windows 构建与更新。
