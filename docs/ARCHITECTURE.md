# 架构

Clearpath 是 Tauri v2 桌面应用：React 前端运行在系统 WebView 里，Rust 后端负责网络探测、代理内核与存储，特权 helper 负责需要 root / 管理员权限的内核和 TUN 操作。

## 模块图

```text
┌──────────── 前端 app/src ─────────────┐      ┌──────────── 后端 app/src-tauri/src ────────────┐
│ UI         views/ → components/       │      │ 接口      commands.rs · window_commands.rs ·   │
│              │                         │      │           ai_bridge/（MCP） · deep_link.rs     │
│ 应用服务   hooks/（状态、订阅、编排）   │      │ 应用服务  engine/ · jobs.rs · poller.rs ·      │
│              │                         │ IPC  │           inbox.rs · stability/ · ip_care/ ·   │
│ 领域       lib/*（纯函数）              │◀────▶│           exit_profile/ · subscription/mod.rs  │
│ 基础设施   lib/tauri.ts（唯一 invoke）  │      │ 领域      models.rs · validate.rs ·            │
│ 类型       types/（全层可用）           │      │           subscription/{parser,uri} · stability│
└────────────────────────────────────────┘      │ 基础设施  storage/ · mihomo/ · ssh.rs · xui.rs │
                                                │           webdav.rs                            │
                                                │ 平台适配  platform/ · tray/                    │
                                                └────────────────────────────────────────────────┘
                                                          │ 本机 socket / 命名管道
                                                ┌──────── app/helper（特权服务） ────────┐
                                                │ kernel.rs · service/{macos,windows}.rs │
                                                └─────────────────────────────────────────┘
```

## 依赖规则（全部由 `scripts/lint-arch.mjs` 机械执行）

| 规则 | 内容 |
| --- | --- |
| `LAYER_DIRECTION` | 前端只能向下依赖：`views → components → hooks → lib`，`types` 全层可用；`lib` 不得引用 `hooks` / `components` / `views`，`hooks` 不得引用 `components` / `views`，`components` 不得引用 `views` |
| `NO_IMPORT_CYCLE` | 前端模块之间不得出现循环 import（含纯类型 import） |
| `IPC_BOUNDARY` | 只有 `lib/tauri.ts` 可以调用 `invoke`；命令两端由 `IPC_CONTRACT_PARITY` 对齐 |
| `PLATFORM_CFG_RATCHET` | 平台分支 `#[cfg(target_os/windows/unix)]`（不含测试段）只在 `app/src-tauri/src/platform/` 里不受限；其他文件（含 `tray/`、`wifi/`、helper）按 `scripts/platform-cfg-ratchet.json` 冻结现有数量，只降不升，降了也要同步改小 |
| `FILE_SIZE` | 单文件上限 680 行 |
| Biome | 前端 lint + 格式化零警告；认知复杂度上限按现状冻结 |
| knip | 未用文件、导出、依赖为零 |

## 状态与数据

- 持久化位于 `~/.config/clearpath/`，结构版本由 `storage/schema.rs` 的 `SCHEMA_VERSION` 管理。破坏性变化必须追加 `MIGRATIONS` 和迁移单测，禁止降级。
- 日志写入 `~/.config/clearpath/logs/clearpath.log`（512 KB 轮转，写入前脱敏）；前端异常经 `reportError` → `record_ui_error` 写入同一文件。

## 特权服务与内核

- `app/helper` 只接受 `protocol.rs` 白名单命令（`HELPER_COMMAND_ALLOWLIST`），内核只能由 helper 启动（`NO_CORE_SPAWN_OUTSIDE_HELPER`），二者由 `scripts/lint-engine.mjs` 检查。
- helper 净化后再拷贝配置：控制器强制为回环 TCP + 随机端口 + 随机 secret（mihomo 的 unix controller 不校验 secret 且会改成 `0666`），删除 `external-ui` 与越出运行目录的 provider，日志级别封顶 `warning`；只启动安装目录下 SHA-256 匹配的内核，配置先 `mihomo -t` 通过才替换。
- 内核异常退出时先还原路由与 DNS，再按 1s/2s/4s… 退避重启（封顶 32s，连续 5 次失败停在「异常」）。内核版本跟随应用锁定在 `scripts/engine-lock.json`，不在线升级。

## 待办迁移

存量已由棘轮冻结（ADR-0001），每完成一步就从表中删除。

| 内容 | 前提 |
| --- | --- |
| `engine/install.rs` 的平台分支下沉到 `platform/` | 无 |
| `tray/mod.rs` 的平台分支迁到 `platform/tray_*.rs` | macOS 非激活 NSPanel 行为易碎，单独一个版本做并真机回归 |
| 开启 `noUncheckedIndexedAccess`，先图表与解析模块，逐模块清零 | 见 ADR-0007 |
| Windows 接入睡眠 / 唤醒通知（`RegisterSuspendResumeNotification`） | 需要 Windows 真机回归，见 [PARITY.md](./PARITY.md#已知差距) |

## 防踩坑约束

- **本机与 VPS 数据不串**：代理页只展示本机视角（1Hz `cockpit://live-traffic` + `get_live_traffic_history`，延迟取当前出站线路），不得读取按 VPS 节点存储的 `snapshot.history` / `rttMs`；`useEngine`、`useLines`、`useExitProfile`、`useLiveTraffic` 为模块级共享缓存，勿在组件内另起探测。
- **复用既有原语与最小 diff**：优先复用既有组件与工具（`Controls.tsx`、`Select.tsx`、`Primitives.tsx`、`RegionMark.tsx`、`charts/TimeSeriesChart`、`lib/display.ts`、`lib/floating.ts`、`ssh::run_output_bounded`、`storage::SaveGate`），实现文件注释占比保持精简（仅留防踩坑约束）。
- **设计、音效与目测**：界面遵循 [桌面端设计规范](./design/workspace.md)（大号核心数值 + 简短标签、零重复入口、零死控件、界面零 emoji 经 `lib/display.ts` 剥离并换 `RegionMark`）；可点击控件自动由 `lib/sound.ts` 发声，静音区加 `data-sound="off"`；改 UI 后在 `pnpm --dir app dev` 复核 `1140×780` 与 `940×640` 两档窗口及双主题。
- **平台暗坑**：特权 helper 更新只比对 `helper/fingerprint.rs` 指纹（源码 + 内核 sha），不比版本号；macOS 托盘浮窗必须在 `platform/window.rs` 中先转非激活 `NSPanel` 再挂液态玻璃（否则 `set_class` 会冲掉 KVO 子类导致切主题闪退），刘海屏菜单栏挤压排查用 `log show --predicate 'process == "MenuBarAgent"'`。

## 常见改动入口

| 任务 | 入口 |
| --- | --- |
| 新增 / 修改 IPC 命令 | `commands.rs` → `lib.rs` `generate_handler![]` → `app/src/lib/tauri.ts` → `app/src/types/telemetry.ts` |
| 新增远端体检项 | `ssh_audit.rs`（`AUDIT_SCRIPT` + `build_items` + 单测） |
| 内核默认值 / 一键安心 | Rust `CustomConfig::default` 与前端 `DEFAULT_CUSTOM_CONFIG` 同步修改（`tests/invariants.rs` 逐字段校验），保留字段见 `lib/configPresets.ts` `restoreSafeMode` |
| 持久化结构变更 | `storage/schema.rs` 递增 `SCHEMA_VERSION` 并追加 `MIGRATIONS` + 迁移单测 |
| 运维脚本与文档（SSOT） | 幂等脚本放 `scripts/vps-*.sh`；调优笔记放 `references/`；`SKILL.md` 只做意图路由 |
| 发版 | 先写 `CHANGELOG.md` 的 `## vX.Y.Z` 段 → `pnpm release X.Y.Z`（校验干净 → 改版本号 → 完整门禁 → 推 main → 草稿 → 冒烟 → 转正；回滚见 [docs/RELEASE.md](./RELEASE.md)） |
