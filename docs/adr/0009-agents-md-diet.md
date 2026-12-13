# ADR-0009 · AGENTS.md 精简到 30 行

- 状态：采纳（2026-12-13）
- 决定：根目录只保留一份 AGENTS.md（`CLAUDE.md` 是它的软链接），只写入口命令、架构文档链接和「规则以 CI 为准」。原有段落按花园的三分法处理：能机器检查的编进 lint-arch 后删除；属于设计判断的移到 `docs/design/workspace.md`；合规边界与凭据边界移到 `docs/policy.md`。
- 例外：`SKILL.md` 是面向用户的运维技能，不属于给 agent 的规则，保留。
