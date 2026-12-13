# 性能与质量基线

基线版本 v4.3.0（提交 `96c61bc`，2026-12-13）。每项都标明来源：**实测**、**CI 实测**或**估算**。

## 构建

| 项 | macOS | Windows | 来源 |
| --- | --- | --- | --- |
| 从零构建 + 打包（无 Rust 缓存） | 两个架构同机串行 20 分 49 秒，约 10.4 分钟/架构 | 11 分 49 秒 | CI 实测：v4.2.2 发布运行 `49066368717` 的「Build and stage bundles」步骤 |
| 包内容校验 | 4 分 02 秒（两个架构） | 4 分 02 秒 | 同上 |
| 发布端到端 | 28 分 02 秒 | 同一流水线 | 同上（受 macOS 串行构建限制） |
| v4.3.0 起拆分 Mac 架构并行后 | Apple Silicon 作业 7 分 20 秒 | — | CI 实测：运行 `49111682411` |

## 安装包体积（v4.2.2 发布资产）

| 包 | 字节 | MB |
| --- | ---: | ---: |
| `Clearpath_4.2.2_aarch64.dmg` | 37,184,251 | 35.5 |
| `Clearpath_4.2.2_x64.dmg` | 39,211,606 | 37.4 |
| `Clearpath_4.2.2_x64-setup.exe` | 25,764,260 | 24.6 |
| `Clearpath_aarch64.app.tar.gz`（更新包） | 36,666,032 | 35.0 |

## 前端 bundle（`vite build` + `scripts/check-budget.mjs`，实测）

| 场景 | 实际 | 预算 |
| --- | ---: | ---: |
| 主窗口首屏（CockpitApp + ProxyTab + LiquidTooltipLayer） | 562,220 B | 575,000 B |
| 托盘首屏（PopoverHud + HudPanel） | 429,602 B | 440,000 B |
| 全部产物 | 919,586 B | 1,000,000 B |

最大单块：共享入口 239 KB、CSS 93 KB、CockpitApp 59 KB、`128x128@2x.png` 58 KB（被打进前端）。

## 运行时资源（macOS，Apple Silicon，实测）

已运行 7 小时 52 分的正式版 v4.2.x，主窗口收起，代理开启。`top -l 7 -s 5` 采样 30 秒：

| 进程 | 内存（footprint） | CPU 平均 |
| --- | ---: | ---: |
| `native-isp-cockpit`（应用主进程） | 43 MB | 0.1 % |
| `mihomo`（代理内核） | 66 MB | 0.6 % |
| `clearpath-helper`（特权服务） | 2.1 MB | 0.0 % |

- 未计入 WebKit 的 WebContent 进程：macOS 不暴露它和宿主应用的归属关系，无法准确归属。
- Windows 未测：没有 Windows 真机。
- 冷启动未测：v4.x 没有启动打点，无法从外部可靠测到「界面可交互」。v7 在冒烟模式里加入启动打点（见阶段 8），以 CI 两个平台测得的数值作为首个冷启动基准。

## 测试与静态检查（实测，`bash scripts/check.sh`）

| 项 | 数值 |
| --- | ---: |
| 前端单元测试 | 166 / 166 通过 |
| 脚本测试 | 19 / 19 通过 |
| Rust 测试 | 274 / 274 通过（273 个 `#[test]`） |
| `tsc --noEmit` 错误 | 0 |
| `cargo clippy -D warnings` 警告 | 0 |
| 架构守卫 `lint-arch` + `lint-garden` 违规 | 0 |
| 格式化 / JS lint 工具 | 无（未配置） |
| 花园审计就绪度 | L1，30/100（未接入工作区 linter） |

## 依赖

| 项 | 数量 |
| --- | ---: |
| npm 直接依赖 | 8 运行时 + 9 开发 |
| npm 锁文件包总数 | 170 |
| Rust 直接依赖（主 crate） | 31 |
| Rust 锁文件包总数 | 598 |
