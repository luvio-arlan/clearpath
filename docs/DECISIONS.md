# 工程决定

仍然生效的取舍，按编号引用（代码注释里的 `ADR-000N` 指向这里）。决定作废时直接删掉对应条目，编号不复用。

## ADR-0001 · 大仓按切片演进

新规则只在零违规状态下接入；存量（平台 cfg、未开启的严格类型）用只降不升的棘轮冻结，剩余迁移写在 [ARCHITECTURE.md](./ARCHITECTURE.md#待办迁移) 逐版执行。重构与行为修改不混在同一个提交里。

## ADR-0002 · tag 由发布流水线在验证后创建

`pnpm release` 推送 `main` 后从 `main` 触发流水线：先建草稿 Release，三平台冒烟通过才转正，转正时 GitHub 才创建 `vX.Y.Z` tag。失败的发版不留下需要删除或改写的 tag；Actions 缓存按 ref 隔离，从 `main` 触发才能复用 Rust 缓存。推 tag 触发仍保留为兼容入口。

## ADR-0003 · Biome 负责 lint 与格式化，分层规则放在 lint-arch

前端只用 Biome（`lineWidth: 160`、双引号、两空格），不引入 ESLint + Prettier。分层方向、循环依赖与平台 cfg 棘轮写进 `scripts/lint-arch.mjs`，不引入 dependency-cruiser；knip 负责未用代码。一个入口、带 Why / Fix、有负样本测试。

## ADR-0004 · 凭据暂不迁入系统钥匙串

`secrets.json` / `intel_keys.json` 保持 0600 文件 + AI 只读白名单。macOS 钥匙串按代码签名授权，ad-hoc 签名每次更新都会变，用户每次升级都会被弹窗打断。拿到 Developer ID 证书（ADR-0005）后，用可回滚的迁移把凭据迁入钥匙串。

## ADR-0005 · macOS 签名与公证按凭据条件执行

存在 `APPLE_CERTIFICATE`、`APPLE_ID`、`APPLE_TEAM_ID`、`APPLE_PASSWORD` 时签名、公证并用 `spctl` 校验；缺任一项则沿用 ad-hoc 签名，发布页标注「未公证」。自动更新的完整性由 Ed25519 验签保证，与公证无关。

## ADR-0006 · 版本号以 `app/package.json` 为唯一来源

`pnpm release` 同步 `tauri.conf.json`、`Cargo.toml` 工作区版本与 `Cargo.lock` 中的工作区成员，`VERSION_PARITY` 阻断不一致。Tauri 与 Cargo 都要求字面版本号，脚本同步 + 规则兜底是最小方案。

## ADR-0007 · 暂不开启 `noUncheckedIndexedAccess`

开启后约 234 处报错，集中在图表几何与解析代码，且 `TS_ESCAPE_HATCH` 禁止用 `!` 绕过。已开启零报错的 `noImplicitOverride` 与 `noPropertyAccessFromIndexSignature`；`noUncheckedIndexedAccess` 按模块逐步清零。

## ADR-0008 · 用冒烟启动模式卡运行时预算

应用支持 `--smoke [--smoke-out <file>]`：数据目录重定向到临时目录，首屏渲染后等 5 秒，再采样 10 秒空闲 CPU，把首屏耗时、常驻内存、空闲 CPU 写成 JSON 后退出（写文件是因为 Windows GUI 进程没有控制台）；90 秒无首屏即失败。`scripts/smoke.mjs` 负责安装、校验 `SHA256SUMS.txt` 并对照 `app/budget.json`。

- 同一安装连续启动三次，任一失败即失败，按中位数比预算；第一次记为 `coldFirstPaintMs` 仅供观察。
- GitHub 共享虚拟机读数波动大，预算按目标单独设定（`budget.json` 的 `byTarget`）：Apple Silicon 首屏 5000 ms，Intel（Rosetta）12000 ms 且空闲 CPU 5 %，Windows 7000 ms。本机 M 系列真机首屏中位数约 0.7 秒，真实回归会在本机与 CI 的大幅跳变上暴露。

## ADR-0009 · AGENTS.md 只做入口

根目录只保留一份 AGENTS.md（`CLAUDE.md` 是软链接），≤ 30 行，由 `AGENTS_PROSE_BUDGET` 卡住。能机器检查的规则编进 lint-arch；设计判断放 `docs/design/workspace.md`；合规与凭据边界放 `docs/policy.md`；面向用户的运维技能放 `SKILL.md`。

## ADR-0010 · 根目录 `package.json` 提供统一入口

只含 `scripts`，提供 `pnpm dev` / `build` / `test` / `lint` / `check` / `release`，转发到 `app/` 与 `scripts/`。Windows 没有 make，pnpm 已是必需工具。
