# ADR-0010 · 根目录 package.json 提供统一入口

- 状态：采纳（2026-12-13）
- 决定：根目录新增只含 `scripts` 的 `package.json`，提供 `pnpm dev` / `build` / `test` / `lint` / `check` / `release`，分别转发到 `app/` 与 `scripts/`。
- 理由：Windows 没有 make；pnpm 已是必需工具，根 `package.json` 不引入新依赖，人和 agent 只需记住这几条。
