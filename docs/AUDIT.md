# v7 审计报告

审计对象：`release/v7.0` 起点 `96c61bc`（v4.3.0）。规模约 6.4 万行（TS 2.5 万、Rust 3.7 万、CSS 1.7 千），按 AI 花园分级属于大仓。

方法：
- 机器事实：AI 花园 `audit-slop.py`（基线写入 `.garden-baseline.json`）、`bash scripts/check.sh`、`madge --circular`、`knip`、`tsc` 加严选项试跑、`gh run view` 的流水线耗时。
- 人工通读：错误处理、IPC 权限与 CSP、凭据落盘、存储迁移、计时器与轮询、发版流水线、工具链。

严重度：P0 数据丢失或安全漏洞；P1 核心流程错误；P2 可观测的错误行为或明显工程风险；P3 债务与体验。

**结论：本次审计未发现 P0 / P1。** 现有约 50 条机器规则（`lint-arch` / `lint-garden`）和 459 个测试已经挡住了常见类别。下表各项均有可复现的事实依据，没有凑数。

| # | 级别 | 类别 | 位置 | 问题 | 复现 | 修复方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A01 | P2 | 正确性 | 前端 40 处 `.catch(() => {})`，5 处空或只含注释的 `catch`（`StabilityMonitorCard.tsx:78`、`AppUpdateView.tsx:163`、`CockpitApp.tsx:89`、`sound.ts:105`、`theme.ts:56,69`） | 异常被吞，现场无任何记录；前端没有一行 `console.*`，后端日志收不到 UI 侧失败 | 断开内核后切换稳定性节点：界面无提示，`clearpath.log` 也无记录 | 新增 `record_ui_error` IPC 写入现有脱敏日志 `storage::log`，前端统一用 `reportError(scope)`；`lint-arch` 新增 `NO_SWALLOWED_ERROR` 规则并做负样本验证 | 已修 |
| A02 | P3 | 正确性 | `StabilityMonitorCard.tsx:68-80` | 同一节点切换时间范围（如 24 小时 → 7 天）时，若新范围的报告加载失败，卡片仍画旧范围的曲线，范围选择器却显示新范围。切换节点不受影响：渲染处已用 `report.nodeId === node.id` 过滤 | 选 7 天时让 `getStabilityReport` 抛错 → 仍显示 24 小时曲线 | 失败时只保留节点与范围都匹配的报告：决策提取为纯函数 `keepReportAfterFailure` 并加测试 | 已修 |
| A03 | P2 | 构建 | `.github/workflows/*.yml`、本机 | 工具链未锁定：CI 用浮动 `stable` Rust、Node 22、pnpm 10，本机为 Rust 1.100.1、Node 24、pnpm 12.4.1 | Rust 发新版后，CI 的 clippy 可能突然出现新警告，阻断发布 | 新增 `rust-toolchain.toml`、`.node-version`、`packageManager`，CI 从文件读取 | 已修 |
| A04 | P2 | 发布 | `release-app.yml` | 发布前不运行安装包，没有冒烟测试；冷启动没有打点 | 包能构建但启动即崩时仍会发布 | 新增 `--smoke` 启动模式：输出启动耗时与内存后退出；发布流水线在草稿转正前于三个平台运行并卡预算 | 已修 |
| A05 | P2 | 安全 | `storage/secrets.rs` | `secrets.json`、`intel_keys.json` 为 0600 明文 JSON | 同用户的其他进程可读 | 未改：迁到系统钥匙串后，ad-hoc 签名的应用每次更新都会触发钥匙串授权弹窗（见 ADR-0004）；保留 0600 与 AI 只读白名单，签名证书到位后再迁移 | 不修，有理由 |
| A06 | P2 | 发布 | `release-app.yml` | macOS 包未用 Developer ID 签名和公证，首次打开会触发 Gatekeeper 提示 | 从 Releases 下载后双击 | CI 已加入「有证书则签名并公证」的条件步骤；仓库目前没有 Apple 证书和公证凭据 | 待凭据 |
| A07 | P3 | 正确性 | `inbox.rs:122,133,145` | 认领文件改名回滚失败时结果被丢弃，文件会滞留为 `.claiming-*`，直到下次清理 | 只读文件系统下投递一个半写入文件 | 改名失败写入日志 | 已修 |
| A08 | P3 | 正确性 | `helper/src/service/{macos,windows}.rs`、`helper/src/kernel.rs:507` | 安装或启动时复制 geodata 失败被忽略，内核随后报出含糊的规则错误 | 安装目录只读 | 安装阶段失败即报错；启动阶段的复制保持尽力而为（内核自身会校验），但返回原因 | 已修 |
| A09 | P3 | 架构 | `types/telemetry.ts ↔ types/subscription.ts` | 唯一一处循环依赖（纯类型） | `madge --circular` | 共享类型下沉到 `types/telemetry.ts`，`lint-arch` 新增循环依赖检查 | 已修 |
| A10 | P3 | 架构 | 前端 `lib` / `hooks` / `components` / `views` | 分层只靠约定，没有机器检查 | 在 `lib/` 中 import 组件不会被拦 | `lint-arch` 新增 `LAYER_DIRECTION` 规则（见 ARCHITECTURE.md） | 已修 |
| A11 | P3 | 冗余 | knip | 4 个未用导出（`AiBridgePanel` 具名导出、`PILL`、`TONE_DOT`、`LinePickerContent`）、17 个只在本文件使用的导出类型 | `knip` | 删除或改为本地；knip 进 CI | 已修 |
| A12 | P3 | 工程 | 全前端 | 没有格式化与 JS lint 工具，花园静态能力 0/20 | — | 接入 Biome（lint + format，零警告）进门禁 | 已修 |
| A13 | P3 | 工程 | 仓库 | 不校验提交信息，没有 pre-commit | — | `scripts/hooks/` + `core.hooksPath`；CI 校验提交范围 | 已修 |
| A14 | P3 | 性能 | 前端首屏 | 侧栏 28 px 的标志引用了 256 px 的 `128x128@2x.png`，首屏多出 58 KB | `vite build` 产物 | 改为按需尺寸的小图标 | 已修 |
| A15 | P3 | 类型 | `tsconfig.json` | 未开启 `noUncheckedIndexedAccess`，开启后有 234 处报错，集中在图表与解析（大多已有长度判断） | `tsc --noUncheckedIndexedAccess` | 未改：逐处加判断或断言会大量改动热路径代码，且 `TS_ESCAPE_HATCH` 禁止用 `!` 绕过；已开启零报错的 `noImplicitOverride` 与 `noPropertyAccessFromIndexSignature`（后者修 8 处） | 部分修，有理由 |
| A16 | P3 | 架构 | `useTelemetry.ts` 682 行、`mihomo/ipc.rs` 679 行、`commands.rs` 673 行 | 已贴近 680 行上限，属于上帝文件 | `FILE_SIZE` 规则 | Wi-Fi 诊断拆为 `hooks/useWifiDiagnostics.ts`（useTelemetry 682 → 591 行）；`mihomo/ipc.rs` 平台传输下沉到 `platform/local_ipc.rs`（679 → 574 行）；`commands.rs` 未拆：它只是 IPC 命令的薄转发层，仍在上限内，拆开只是搬家，不降低耦合 | 部分修，有理由 |
| A17 | P3 | 发布 | 三处版本号 + 锁文件 | 版本号多处手改 | — | `app/package.json` 为唯一来源，`scripts/release.mjs` 同步其余位置，`VERSION_PARITY` 校验 | 已修 |
| A18 | P3 | 双平台 | `platform/power.rs` | Windows 未接入系统睡眠 / 唤醒通知，macOS 已接入 | 合盖睡眠后唤醒，首轮探测可能记一次超时 | 未改：接入 `RegisterSuspendResumeNotification` 需要 Windows 真机回归，本次无 Windows 真机；已写入 `docs/PARITY.md` 已知差距 | 不修，有理由 |
| A19 | P2 | 测试隔离 | `storage/mod.rs` `home_dir`、`storage/log.rs` 写日志线程 | 测试的临时 home 只对测试线程生效；日志由独立线程写入，测试中的日志行落进开发者真实的 `~/.config/clearpath/logs/clearpath.log`。`ssh` 的一个测试也因此依赖真实 home 路径够短 | v7.0.0 发版前跑门禁后，真实日志出现 `ui/stability.load-report_2: msg` | 测试构建下 `home_dir` 永不返回真实 home：未进入 `isolated_storage` 的线程使用短路径临时 home；先加跨线程断言的失败测试再修；门禁前后真实日志行数不变（实测） | 已修（v7.0.0 发布后发现，只影响开发者跑测试，不影响安装包；未发补丁版） |

## 已检查且没有问题

- **IPC 权限**：`capabilities/default.json` 只列出实际使用的权限；`IPC_CONTRACT_PARITY` 与 `IPC_DEAD_COMMAND` 保证命令两端一致。
- **CSP**：`default-src 'self'`，`connect-src` 仅允许 IPC，`object-src 'none'`，`frame-ancestors 'none'`。
- **自动更新**：Ed25519 验签；`release-manifest.mjs` 发布前逐包验签并在线复核（有 T2 负样本测试）。
- **依赖漏洞**：`check-advisories.sh` 对前端公告和 RustSec 警告均阻断。
- **计时器与轮询**：前端轮询均经 `useVisibleInterval` 或等效逻辑，窗口隐藏即暂停；空闲时主进程 CPU 实测 0.1 %。
- **持久化迁移**：`storage/schema.rs` 有版本号与单测，不允许降级；本次没有破坏性存储变化。
- **跨平台路径**：`NO_HARDCODED_OS_PATH` 与 `platform/` 适配层已隔离。
- **Rust 并发与 UTF-8**：`lint-garden` 已有负样本门禁。

## 没有检查的部分

- **Rust `let _ =`**：共 216 处，只逐一查看了数据写入类调用（`save_custom_config`、`write_private`、`fs::copy`、`rename`）。其余多为事件广播、窗口操作和通道发送，按类别抽查。
- **SSH 体检脚本与 3x-ui 解析**（`ssh_audit.rs`、`xui.rs`）：只运行了现有测试，未通读。
- **Windows 运行时**：资源占用与真机行为依赖 CI 冒烟测试，本机没有 Windows。
