# ADR-0007 · 暂不开启 noUncheckedIndexedAccess

- 状态：采纳（2026-12-13）
- 背景：开启后有 234 处报错，集中在图表几何与解析代码，绝大多数已有长度判断。`TS_ESCAPE_HATCH` 禁止用 `!` 绕过。
- 决定：v7 开启零报错的 `noImplicitOverride` 与 `noPropertyAccessFromIndexSignature`（修 8 处）。`noUncheckedIndexedAccess` 按模块逐步清零，作为 ARCHITECTURE.md 迁移步骤 7。
- 理由：一次性改 234 处热路径代码，回归风险高于收益。
