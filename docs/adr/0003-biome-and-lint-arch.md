# ADR-0003 · 用 Biome 做 lint 与格式化，分层规则放在 lint-arch

- 状态：采纳（2026-12-13）
- 决定：前端 lint 和格式化只用 Biome（一个依赖，替代 ESLint + Prettier 加十几个插件）。分层方向、循环依赖和平台 cfg 棘轮写进现有的 `scripts/lint-arch.mjs`，不引入 dependency-cruiser。knip 负责未用代码。
- 理由：花园要求优先接入已有工具、最小规则；lint-arch 已有约 50 条带 Why / Fix 的规则和负样本测试，放在一起只需维护一个入口。
- 格式化取 `lineWidth: 160`、双引号、两空格，贴合现有代码，避免一次性大面积重排。
