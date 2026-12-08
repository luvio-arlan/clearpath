# 澄径 Clearpath · 工程规范与项目记忆 (AGENTS.md)

## 开源定位与法律合规红线

- **项目定位**：公开开源（MIT License），定位为**个人极客技术分享、开发环境配置与网络可观测性工程实践项目**（Linux 内核网络参数调优、跨地域链路观测、本机 Wi-Fi 射频诊断、云主机 IP 信誉监测及 Tauri v2 + Rust 原生桌面架构）。
- **对外文案红线**：`README.md`、Release Notes、包元信息（`package.json` / `Cargo.toml`）及一切公开文档与脚本注释中，**严禁**出现引导绕过网络监管、提供代理/订阅/节点服务、商业导流/返佣推荐，或针对特定第三方平台风控对抗的表述；统一采用中立运维与可观测性术语。
- **非商业与零托管边界**：纯开源代码与本地桌面工具，不内置远端节点、订阅源、商业接口或遥测上报；严禁将真实 IP、SSH 密钥、凭据、API Key 或签名私钥提交仓库；AI 助手只读 `~/.config/clearpath/` 报告与历史，**绝不读取 `secrets.json` 与 `intel_keys.json`**。
- **合规声明常驻**：`README.md` 必须保留完整的「开源定位与法律合规声明」。如果用户有业务需要，可以帮忙配置订阅链接，但不得用于违法用途。
## 唯一门禁与快速入口

| 命令 | 覆盖范围 |
| --- | --- |
| `bash scripts/check.sh --fast` | `lint-arch` + `tsc --noEmit` + 前端 `node --test`（改代码内循环） |
| `bash scripts/check.sh` | **唯一提交与 CI 门禁**（macOS + Windows）：再加 Vite 构建、`app/budget.json` 体积预算、`cargo clippy --all-targets -- -D warnings`、Rust 单测与集成测试；macOS 装有 `cargo-xwin` 时自动追加 Windows 交叉 clippy（`--no-xwin` 跳过） |
| `node scripts/check.mjs` | 等价 Node 入口（无 Bash 环境回退） |
| `pnpm --dir app tauri dev` | 启动桌面端；`pnpm --dir app dev` 为浏览器预览（`lib/preview.ts` 假数据） |

## 架构地图

**后端（`app/src-tauri/src/`，单一职责）**

| 模块 | 职责 |
| --- | --- |
| `lib.rs` / `models.rs` / `validate.rs` | Tauri 装配 / 跨端 DTO 与 `AppSettings::normalize` / 所有外部输入校验 |
| `commands.rs` / `state.rs` | IPC 命令收口 / 全局状态与可见窗口定向推送 `emit_to_visible_windows` |
| `poller.rs` / `jobs.rs` / `inbox.rs` | 分层轮询与 1Hz 托盘流 / 三网·体检·IP 养护任务 / 交接收件箱原子认领与覆零删除 |
| `platform/` | `process.rs`（唯一 `Command::new` + `CREATE_NO_WINDOW`）、`uplink.rs`（物理网卡直连）、`window.rs`、`fs_sec.rs` |
| `ssh.rs` / `panel_tunnel.rs` / `xui.rs` | 唯一 SSH 构建器与有界输出 `run_output_bounded` / 3x-ui `-L` 加密隧道（fail-closed） / 面板与 `vnstat` 遥测 |
| `local_probe.rs` / `exit_detect.rs` / `metrics.rs` | 物理网卡 RTT、AI 端点、三态防泄露验真 / 出口识别 / 平滑健康分与 24h 历史 |
| `ip_care/` (`mod`/`eval`/`exit`/`intel`/`models`) | 云主机 IP 信誉、多源 GeoIP、DoH DNSBL 与漂移评估 |
| `wifi/` / `mihomo/` / `tray/` / `updater/` / `demo/` | 本机 Wi-Fi 串行体检与调优 / Mihomo IPC 与流量流 / 托盘与角标 / Release 巡检 / 演示快照 |
| `carrier_probe.rs` / `ssh_audit.rs` | 零 Agent 三网回程探测 / Linux 内核与 DNS 只读体检 |
| `storage/` (`mod`/`nodes`/`secrets`/`schema`/`log`) | 唯一允许阻塞 `std::fs` 层：`0600` 原子写入、`SaveGate` 世代防乱序、`schema.json` 降级只读保护、有界脱敏日志 |

**前端（`app/src/`）**：`lib/tauri.ts` 为唯一 IPC 门面；主视图在 `views/`；样式拆分为 `index.css` + `styles/{tokens,titanium,motion}.css`；纯领域逻辑与 `*.test.ts` 在 `lib/`；体积预算在 `app/budget.json`。

## 机械化质量门禁（AI-Native Garden）

以下质量红线均已固化为可执行阻断门禁，**不要仅靠口头约定或注释维持**：

1. **静态架构守卫**（[scripts/lint-arch.mjs](./scripts/lint-arch.mjs)，报错自带 `Why` / `Fix`）：
   - 依赖与安全：`KEYCHAIN_BAN`（禁用 `keyring`）、`CSP_REQUIRED`、`NO_TRACKED_SECRETS`、`SSH_BUILDER_ONLY`、`NO_DANGER_INVALID_CERTS`、`NO_UNBOUNDED_MPSC`、`NO_SHARED_TMP_CONTROL_PATH`、`NO_RESOLV_ROTATE`、`NO_GEOIP_WITHOUT_NO_RESOLVE`。
   - 性能与跨平台：`NO_BLOCKING_FS_IN_HOT_ASYNC`（仅 `storage/` 与 `platform/fs_sec.rs` 允许 `std::fs`）、`NO_RAW_COMMAND_NEW`（仅 `platform/process.rs`）、`NO_HARDCODED_OS_PATH`、`NO_GLOBAL_TELEMETRY_BROADCAST`、`WINDOWS_CI_PARITY`。
   - 契约与体量：`IPC_CONTRACT_PARITY` / `IPC_DEAD_COMMAND`、双向 `EVENT_CONTRACT_PARITY`、`IPC_BOUNDARY`、`TS_ESCAPE_HATCH`、`FILE_SIZE`（`.ts`/`.tsx`/`.css`/`.rs` `<= 680` 行）、`VERSION_PARITY`、`CHANGELOG_PARITY`、`TEST_DISCOVERY`、`BUDGET_CONFIG_REQUIRED`。
   - 双皮肤与排版：`TITANIUM_SURFACE_PARITY`（扫描 `app/src/**/*.css`）、`SMALL_TEXT_RATCHET`（子 11px 文本只降不升）。
2. **编译器与 Linter 强约束**：
   - Rust（`app/src-tauri/Cargo.toml`，MSRV `1.90`）：`warnings = "deny"`，`clippy::unwrap_used / expect_used / panic = "deny"`（仅 `#[cfg(test)]` 放行）。
   - TypeScript（`app/tsconfig.json`）：`strict` + `noUnusedLocals` + `noUnusedParameters` + `noImplicitReturns` + `noFallthroughCasesInSwitch`。
   - 产物预算（[app/budget.json](./app/budget.json) + [scripts/check-budget.mjs](./scripts/check-budget.mjs)）：按 `PopoverHud` / `CockpitApp` 懒加载闭包与总字节严格卡关。
3. **日常编码纪律**：
   - 最小完整 diff，先复用既有原语（`ssh::run_output_bounded`、`storage::SaveGate`、`useTransientFlag`、`describeRttMethod` 等）。
   - 精简代码注释（实现文件注释占比 `<= 5%`，只保留防踩坑的非显而易见约束）。
   - 所有 UI 遵循「大号核心数值 + 简短标签 + 必要时 1 行说明」、徽章 `shrink-0 whitespace-nowrap`、零死控件与 Titanium 对比度 `>= 4.5:1`。
   - 新增或修复缺陷必补对应单测/集成测（`app/src/lib/*.test.ts` 或 `app/src-tauri/tests/`），提交前必须全量跑通 `bash scripts/check.sh`。

## 常见改动入口

| 任务 | 入口 |
| --- | --- |
| 新增 / 修改 IPC 命令 | `commands.rs` → `lib.rs` `generate_handler![]` → `app/src/lib/tauri.ts` → `app/src/types/telemetry.ts` |
| 新增远端体检项 | `ssh_audit.rs`（`AUDIT_SCRIPT` + `build_items` + 单测） |
| 持久化结构变更 | `storage/schema.rs` 递增 `SCHEMA_VERSION` 并追加 `MIGRATIONS` + 迁移单测 |
| 运维脚本与文档（SSOT） | 幂等脚本放 `scripts/vps-*.sh`；调优笔记放 `references/`；`SKILL.md` 只做意图路由 |
| 发版 | 同步三处版本号 → 更新 `CHANGELOG.md` → `bash scripts/check.sh` → 推 `vX.Y.Z` tag（见 [docs/release.md](./docs/release.md)） |
