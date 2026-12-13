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

- 本机视角与 VPS 视角的数据分开：代理页只读本机 1 Hz 流量与当前出站线路，不读按节点存储的 `snapshot.history` / `rttMs`。
- `useEngine`、`useLines`、`useExitProfile`、`useLiveTraffic` 是模块级共享缓存，组件不另起探测。
- 持久化位于 `~/.config/clearpath/`，结构版本由 `storage/schema.rs` 的 `SCHEMA_VERSION` 管理。破坏性变化必须追加 `MIGRATIONS` 和迁移单测，禁止降级。
- 日志写入 `~/.config/clearpath/logs/clearpath.log`（512 KB 轮转，写入前脱敏）；前端异常经 `reportError` → `record_ui_error` 写入同一文件。

## 从现状到目标的迁移步骤

| 步骤 | 内容 | v7.0.0 |
| --- | --- | --- |
| 1 | 规则在零违规状态下接入：分层方向、循环依赖、平台 cfg 棘轮、Biome、knip | 完成 |
| 2 | 打破 `types/telemetry ↔ types/subscription` 循环 | 完成 |
| 3 | 拆分 `hooks/useTelemetry.ts`：Wi-Fi 诊断成为独立的 `useWifiDiagnostics` | 完成 |
| 4 | `mihomo/ipc.rs` 的 Unix socket / 命名管道传输下沉到 `platform/local_ipc.rs` | 完成 |
| 5 | `engine/install.rs` 的平台分支下沉到 `platform/` | 后续版本，棘轮已冻结 |
| 6 | `tray/mod.rs` 的平台分支迁到 `platform/tray_*.rs`。macOS 非激活 NSPanel 行为易碎，单独一个版本做并真机回归 | 后续版本，棘轮已冻结 |
| 7 | 开启 `noUncheckedIndexedAccess`：先图表与解析模块，逐模块清零 | 后续版本（见 ADR-0007） |

每一步单独提交，重构与行为修改不混在同一个提交里。
