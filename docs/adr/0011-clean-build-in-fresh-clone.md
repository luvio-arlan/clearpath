# ADR-0011 · 用全新克隆代替就地 `git clean -xdf` 验证从零构建

- 状态：采纳（2026-12-13）
- 背景：阶段 9 要求清空所有未跟踪与忽略文件后从零构建。本机工作区的 `.claude/` 存放开发者本地设置与钩子，属于被忽略文件，就地 `git clean -xdf` 会把它删掉且无法恢复。
- 决定：在临时目录里 `git clone` 当前分支，它的状态与 `git clean -xdf` 之后一致；在其中依次执行 `pnpm install --frozen-lockfile`、`prepare-engine`、`tauri build`，不复用任何缓存与 `target/`。Windows 的从零构建由 CI 的全新虚拟机覆盖。
- 限制：pnpm 全局内容寻址存储与 Cargo 注册表下载缓存仍会复用，这只省下载，不影响构建是否可复现（版本由锁文件固定）。
