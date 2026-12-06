# 澄径 Clearpath（原 `native-isp-vps`）· 工程规范与项目记忆 (AGENTS.md)

## 开源定位与法律合规红线（项目记忆）

- **项目状态**：已公开开源（MIT License），定位为**个人极客技术分享、开发环境配置与网络可观测性工程实践项目**（涵盖 Linux 内核网络参数调优、跨地域链路延迟/回程观测、本机 Wi-Fi 射频诊断、云主机 IP 信誉度监测及 Tauri v2 + Rust 原生桌面架构）。
- **对外文案与文档红线**：`README.md`、GitHub Release Notes、包元信息（`package.json` / `Cargo.toml`）及一切公开文档中，**严禁**出现引导绕过网络监管、提供代理/订阅/节点服务、商业导流/返佣推荐，或针对特定第三方平台风控对抗的宣传表述；统一采用中立、通用的系统运维、环境配置、网络排障与可观测性工程术语。
- **非商业与零托管边界**：本项目仅为纯开源代码、技术笔记与本地桌面工具，不内置任何远端节点、订阅源、商业接口或用户遥测上报；严禁将真实服务器 IP、SSH 密钥、凭据、API Key 或签名私钥提交至仓库。
- **合规声明常驻**：`README.md` 必须保留完整的「开源定位与法律合规声明」（非服务声明、合法合规用途边界、禁止用途、MIT 免责与善意下架联系渠道）。

---

本仓库（**澄径 Clearpath**，原 `native-isp-vps`）遵循 **AI-Native Garden v3.0** 工程规范：所有可静态拦截的不变量均已固化在 `scripts/lint-arch.mjs` 与跨端单测中，违规信息自带 `Why` / `Fix`，按提示修即可。

## AI 快速上手（先读这一节）

| 命令 | 用途 | 耗时 |
| --- | --- | --- |
| `node scripts/check.mjs --fast` | lint-arch + `tsc` + 前端单测，改代码时的内循环 | 秒级 |
| `node scripts/check.mjs` | **唯一提交门禁**：再加前端构建 / 体积预算 / `clippy -D warnings` / `cargo test`（macOS 装有 `cargo-xwin` 时自动加 Windows 交叉 clippy，`--no-xwin` 跳过） | 分钟级 |
| `pnpm --dir app tauri dev` | 启动桌面端；`pnpm --dir app dev` 为纯浏览器预览（`lib/preview.ts` 假数据） | — |

| 我要改…… | 先看 |
| --- | --- |
| 新增 / 修改 IPC 命令 | `commands.rs` → `lib.rs` `generate_handler![]` → `app/src/lib/tauri.ts` → `app/src/types/telemetry.ts`（四处缺一即被 `IPC_CONTRACT_PARITY` 拦截） |
| 远端体检项 | `ssh_audit.rs`（`AUDIT_SCRIPT` 输出 `KEY=value` + `build_items` + 单测） |
| 测速 / 延迟口径 | `local_probe.rs`、`platform/uplink.rs` |
| 持久化字段 | `storage/` + `storage/schema.rs`（递增 `SCHEMA_VERSION`） |
| 服务器调优命令 | `scripts/vps-*.sh`（可执行 SSOT）与 `references/`；`SKILL.md` 只做路由不复制脚本 |

**工作约定**：只读 `~/.config/clearpath/` 下的报告与历史，**绝不读取 `secrets.json` / `intel_keys.json`**；不提交任何真实 IP、密钥；改完先 `--fast`，提交前跑完整门禁。

## 模块地图（`app/src-tauri/src/`，单一职责）

| 模块 | 职责 |
| --- | --- |
| `lib.rs` | 仅做 Tauri 装配（插件、命令注册、单实例、退出落盘） |
| `models.rs` | 跨模块共享的 serde 数据模型与设置白名单（与 `app/src/types/telemetry.ts` 对齐） |
| `inbox.rs` | 交接收件箱监听：吸收 `cockpit-handoff.*` 投递的配置并覆零删除临时文件 |
| `demo/` | 首次启动 / 无节点时的内置演示快照（体检、三网、遥测） |
| `state.rs` | 全局状态与可见窗口定向推送 `emit_to_visible_windows` |
| `poller.rs` | 分层轮询（2s 可见 / 15s 收起）、1Hz 托盘流式刷新、测量方法切换分段（epoch）与睡眠唤醒复位 |
| `jobs.rs` | 三网 / 体检 / IP 养护单次任务与每日自动巡检（窗口显示即唤醒） |
| `tray/` | 托盘与弹出窗（`mod.rs`）；尺寸、几何、格式化与 Windows 健康角标绘制（`layout.rs`） |
| `updater/` | GitHub Release 检查（跳过 draft/prerelease）与 6h 墙钟后台巡检 |
| `commands.rs` | IPC 命令收口（参数校验、平台信息、阻塞 I/O 走 `spawn_blocking`） |
| `validate.rs` | 所有外部输入（交接 JSON / 手动表单 / 旧 nodes.json）的校验 |
| `platform/` | 跨平台原语：`process.rs`（**唯一** `Command::new` + Windows `CREATE_NO_WINDOW`）、`uplink.rs`（物理网卡直连绑定）、`window.rs`（窗口外观）、`fs_sec.rs`（系统路径与 ACL） |
| `ssh.rs` | **唯一** SSH 进程构建器（`BatchMode` + `--` 终止选项 + 二次校验） |
| `panel_tunnel.rs` | 3x-ui 面板 API 的 SSH `-L` 加密隧道（fail-closed，防孤儿进程） |
| `xui.rs` | 3x-ui API 遥测（Token 优先 + Cookie 兜底、分层缓存；3x-ui 用户流量为 0 时按 5min 缓存经 SSH 复用读取 `vnstat` 本月整机流量） |
| `local_probe.rs` | 真实 RTT（macOS `IP_BOUND_IF` / Windows `IP_UNICAST_IF` 绕 TUN，失败二次确认后才计丢包，并上报 `rttMethod`）、AI 端点测速、防泄露验真 |
| `wifi/` | 本机 Wi-Fi 深度串行体检（`macos*.rs` / `windows*.rs`，Windows 走 `WlanScan` + ACM 扫描完成通知）、`parse.rs` / `tune.rs` 与不改出口身份的一键自动调优、`speedtest.rs` 吞吐 / RPM 测速 |
| `ip_care*.rs`（编排 / `_exit` 出口探测 / `_intel` 情报解析与 DNSBL / `_eval` 评分 / `_models`） | 零 Agent 云主机 IP 信誉度与地域一致性观测雷达（`ipquery.io` + 多源 Geo、5 大活跃 DoH DNSBL + `127.255.255.*` 策略码防误报、SSH/本地通道连通性探测、纯净度评分与漂移告警） |
| `carrier_probe.rs` / `ssh_audit.rs` | 零 Agent 三网回程探测 / 内核 + DNS + Xray 防 BT 11 项只读体检（复用 ControlMaster） |
| `mihomo/` | 本机 Mihomo 防护透视（`mod.rs`）；`ipc.rs` 自动发现 Clash Verge Rev / Clash Party / Sparkle 的 Unix Socket、Named Pipe 与 TCP 控制器；`traffic.rs` 承载 `/traffic` 流 |
| `metrics.rs` | 健康分（平滑曲线 + 7 点中位数 + EWMA）与 24h 多分辨率历史 |
| `storage/` | **唯一**允许阻塞 `std::fs` 的层：`0600` / 当前用户 ACL 原子写入节点（`nodes.rs`）、凭据与情报 Key（`secrets.rs`）、设置与历史（`mod.rs`）；`schema.rs` 记录数据格式版本并在遇到更新版本数据时整体只读防降级覆盖；`log.rs` 为 IP 脱敏的滚动日志与 panic 记录 |

前端：`app/src/lib/tauri.ts` 是唯一 IPC 门面；主视图放 `app/src/views/`（含 `IpCareTab.tsx` 等）；领域逻辑与单测放 `app/src/lib/`（`quota.ts`、`format.ts`、`platform.ts`、`diagnostic.ts`、`theme.ts`、`clipboard.ts` 及对应 `*.test.ts`）。

## 核心不变量（`lint-arch.mjs` / 单测强拦截）

1. **零阻塞热路径 + 零黑框子进程 + 定向推送**：
   - 默认拒绝：除 `storage/` 与 `platform/fs_sec.rs` 外任何 Rust 文件严禁 `std::fs`（`NO_BLOCKING_FS_IN_HOT_ASYNC`，新模块自动覆盖）；需要落盘请调用 `storage` 并经 `spawn_blocking`。
   - 只允许 `platform/process.rs` 调用 `Command::new(`（`NO_RAW_COMMAND_NEW`，保证 Windows `CREATE_NO_WINDOW` 防闪黑框）。
   - 周期性 `cockpit://telemetry` 与 `cockpit://carrier-quality-updated` 必须走 `state::emit_to_visible_windows`。
2. **凭据与传输安全**：
   - 严禁引入 `keyring` / macOS Keychain API；节点凭据与可选第三方 IP 情报 Key 统一由 `storage/` 原子写入 `~/.config/clearpath/`（`secrets.json` / `intel_keys.json`，`0600` + `OnceLock` 内存缓存，首次启动自动无损迁移旧 `~/.config/native-isp-vps/` 并保留旧目录备份）。
   - 面板 API 必须经 `panel_tunnel::resolve` 取路由：隧道中断返回 `Paused`，**绝不**把 Token 降级为明文。
   - 只允许 `ssh.rs` 构建 ssh 进程（`SSH_BUILDER_ONLY`）；新增外部字段必须先过 `validate.rs`。
   - `tauri.conf.json` 必须保留严格 CSP（`CSP_REQUIRED`）；capability 只授予 `app/src` 实际调用的权限。
3. **跨平台契约、CI 与预算**：
   - 禁止在 `platform/` 之外硬编码 `"Library/Application Support"`（`NO_HARDCODED_OS_PATH`）；`.github/workflows/ci.yml` 必须覆盖 `macos-latest` 与 `windows-latest` 并运行 `node scripts/check.mjs`（`WINDOWS_CI_PARITY`）。
   - 前端仅允许在 `app/src/lib/tauri.ts` 导入 `@tauri-apps/api/core`；命令与事件双向一致（`IPC_CONTRACT_PARITY` / `IPC_DEAD_COMMAND` / `EVENT_CONTRACT_PARITY`）。
   - `package.json` / `Cargo.toml` / `tauri.conf.json` 版本一致，且 `CHANGELOG.md` 必须有对应 `## vX.Y.Z` 段落（`CHANGELOG_PARITY`）；前端产物在构建后按入口（托盘 HUD / 主窗口）受 `scripts/check-budget.mjs` 预算约束。
   - 零 TypeScript 逃生舱（禁止 `as any` / `as never` / `as unknown as` / `@ts-ignore`），单源码文件 `<= 680` 行（棘轮，只降不升）；`app/package.json` 的 test 脚本必须 glob 发现全部 `src/**/*.test.ts`（`TEST_DISCOVERY`）；Rust MSRV 为 `rust-version = "1.90"`。
4. **测速与代理性能口径**：
   - RTT：macOS `IP_BOUND_IF` / Windows `IP_UNICAST_IF` 绑定物理网卡优先握手面板/订阅 HTTP 端口（普通节点缓存首通端口不碰 Reality/SSH；纯落地机关闭公网 HTTP/443 时按需回退物理网卡直测 SSH 端口并缓存，杜绝绕代理假延迟与 UFW SYN 刷屏），其余平台走 TUN 自适应回退；AI 端点测速采用 IPv4 优先 + HTTP/2 `HEAD` 预热 + 双连发取最小值；三网探测复用 SSH `ControlMaster`。
   - `references/mihomo-rules.yaml` 中所有 `GEOIP` 规则必须携带 `,no-resolve`；SKILL / references 中的 `resolv.conf` 模板禁止 `rotate`（`NO_RESOLV_ROTATE`）。
5. **UI 极简排版与双皮肤红线**（前端所有视图强制遵守）：
   - **拒绝小字堆砌**：每项信息严格遵守「大号核心数值 + 简短标签（≤ 8 字）+ 必要时最多 1 行精炼说明」，详细技术解释放进 `title` tooltip 或 AI 诊断包；`text-[10px]` / `text-[10.5px]` 总数受 `SMALL_TEXT_RATCHET` 棘轮约束（只降不升）。
   - **徽章与标签严禁折行**：状态徽章、信道/频段标签与数值列必须加 `shrink-0 whitespace-nowrap`。
   - **布局对称克制 & 零死控件**：多列卡片网格高度均衡；Windows 端隐藏 macOS 专属状态栏文字选项。
   - **双皮肤表面一致性**：所有浅色/暗色表面必须使用 `index.css` 在 `[data-theme="titanium"]` 已覆写的背景 Token（`TITANIUM_SURFACE_PARITY`）。

## 操作清单

- **新增 IPC 命令**：`commands.rs` 写 `#[tauri::command]` → `lib.rs` 的 `generate_handler![]` 注册 → `app/src/lib/tauri.ts` 增加类型化方法 → 类型放 `app/src/types/telemetry.ts`。
- **新增体检项**：在 `ssh_audit.rs` 的 `AUDIT_SCRIPT` 输出 `KEY=value`，在 `build_items` 增加 `AuditItem` 并补单测；前端与 AI 诊断包自动渲染未通过项。
- **沉淀运维/避坑文档（SSOT 单一真相源，拒绝多处复制）**：可执行的远端调优动作写成幂等 `scripts/vps-*.sh`（`ssh <host> 'sudo sh -s' < script` 运行，文档只引用不内联）；主机选型与网络基线评估放 `references/vps-guide.md`；服务端分流架构、1C1G 轻量主机调优与排障笔记放 `references/server-routing-pitfalls.md`；自动化环境配置总索引放 `SKILL.md`。
- **发版**：同步三处版本号 → 在 `CHANGELOG.md` 顶部写 `## vX.Y.Z — 日期` → `node scripts/check.mjs` → 提交并推送 `vX.Y.Z` tag，`release-app.yml` 自动构建 macOS + Windows (NSIS) 签名包与 updater `latest.json`（签名密钥与 Secrets 配置见 `docs/release.md`）。
- **数据格式变更**：在 `storage/schema.rs` 递增 `SCHEMA_VERSION` 并向 `MIGRATIONS` 追加一步（编译期断言二者同步），补迁移单测；数据文件保持旧版可读的形状。
