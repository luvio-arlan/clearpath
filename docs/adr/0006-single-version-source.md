# ADR-0006 · 版本号以 app/package.json 为唯一来源

- 状态：采纳（2026-12-13）
- 决定：`app/package.json` 的 `version` 是唯一手改的位置。`pnpm release` 同步 `tauri.conf.json`、`Cargo.toml` 工作区版本与 `Cargo.lock` 中的工作区成员，`VERSION_PARITY` 规则阻断不一致。
- 理由：Tauri 和 Cargo 都要求各自文件里有字面版本号，无法在运行时引用；用脚本同步、规则兜底是最小方案。
