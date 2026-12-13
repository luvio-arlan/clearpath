# v7.0.0 进度清单

分支 `release/v7.0`。上下文中断后先读本文件，再从第一个未勾选项继续。决定记在 `docs/adr/`。

## 阶段 0 · 侦察与基线
- [x] 通读结构、依赖、构建、CI、文档与 AGENTS.md
- [x] 阅读 AI 花园技能（ai-native-garden + garden-audit/review/transform）
- [x] 写入花园棘轮基线 `.garden-baseline.json`
- [x] 基线数据写入 `docs/baseline.md`

## 阶段 1 · 审计 `docs/AUDIT.md`
- [x] 正确性 / 安全 / 架构 / 性能四类逐项排查并分级

## 阶段 2 · 目标架构 `docs/ARCHITECTURE.md`
- [x] 分层、依赖规则、模块图、迁移步骤

## 阶段 3 · 修复 bug（先写失败测试）
- [x] P0 / P1 全部修复
- [x] P2 / P3 修复或在 AUDIT.md 说明不修理由

## 阶段 4 · 重构与删冗余
- [x] 按迁移步骤落地分层
- [x] 删除死代码、未用依赖与导出、无人引用资源

## 阶段 5–6 · AI 友好 + 机器规则
- [x] 统一入口命令（dev / build / test / lint / release）
- [x] lint + 格式化零警告、分层与循环依赖、复杂度上限、未用代码检测
- [x] 提交信息校验 + pre-commit 钩子
- [x] 根目录唯一 AGENTS.md ≤ 30 行

## 阶段 7 · 双平台统一
- [x] `docs/PARITY.md` 功能对等矩阵与截图对比

## 阶段 8 · 性能
- [x] 性能预算进 CI（冷启动、空闲内存、空闲 CPU、安装包、首屏 bundle）
- [ ] 优化并在 `docs/baseline.md` 补 v7 数据

## 阶段 9 · 干净构建
- [x] .gitignore 补全、移除误提交产物、锁定工具链
- [x] 从零构建验证（全新克隆，等同 `git clean -xdf` 后状态，见 ADR-0011）

## 阶段 10 · 发版流程
- [x] 单一版本来源、一条命令发版、草稿 → 冒烟 → 正式、`docs/RELEASE.md` 含回滚

## 阶段 11 · v7.0.0
- [x] 版本号、CHANGELOG、中文更新说明
- [x] 全部门禁通过并合入 main
- [x] 本机构建、覆盖安装、旧数据迁移验证
- [x] 发版、盯 CI、下载核对校验和

## 阶段 12 · 最终报告
- [ ] 中文汇报
