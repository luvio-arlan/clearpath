import test from "node:test";
import assert from "node:assert/strict";
import {
  canSwitchMode,
  describeEngine,
  ENGINE_MODE_OPTIONS,
  engineToggleSteps,
  errorAction,
  formatUptime,
  isEngineOn,
  normalizeMode,
  shortError,
  terminalProxyCommand,
} from "./engine.ts";
import type { EngineStatus } from "../types/engine.ts";

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const status = (patch: Partial<EngineStatus>): EngineStatus => ({
  phase: "stopped",
  mode: "rule",
  tunEnabled: true,
  systemProxy: false,
  mixedPort: 7897,
  composeMode: "merge",
  helperVersion: "1.7.0",
  updateAvailable: false,
  restarts: 0,
  lastError: null,
  startedAtMs: null,
  profileId: "home",
  profileName: "家宽",
  ...patch,
});

test("toggle plans install before the first start and never re-runs busy phases", () => {
  assert.deepEqual(engineToggleSteps("notInstalled", true), ["install", "start"]);
  assert.deepEqual(engineToggleSteps("needsUpdate", true), ["install", "start"]);
  assert.deepEqual(engineToggleSteps("stopped", true), ["start"]);
  assert.deepEqual(engineToggleSteps("stopped", true, true), ["install", "start"]);
  assert.deepEqual(engineToggleSteps("failed", true), ["start"]);
  assert.deepEqual(engineToggleSteps("failed", true, true), ["install", "start"]);
  assert.deepEqual(engineToggleSteps("running", true), []);
  assert.deepEqual(engineToggleSteps("running", true, true), []);
  assert.deepEqual(engineToggleSteps("running", false), ["stop"]);
  assert.deepEqual(engineToggleSteps("running", false, true), ["stop"]);
  assert.deepEqual(engineToggleSteps("recovering", false), ["stop"]);
  assert.deepEqual(engineToggleSteps("failed", false), ["stop"]);
  assert.deepEqual(engineToggleSteps("stopped", false), []);
  assert.deepEqual(engineToggleSteps("installing", true), []);
  assert.deepEqual(engineToggleSteps("unsupported", true), []);
  assert.ok(isEngineOn("recovering") && !isEngineOn("failed"));
});

test("uptime reads naturally at every scale", () => {
  assert.equal(formatUptime(null, NOW), "");
  assert.equal(formatUptime(NOW - 20_000, NOW), "刚刚");
  assert.equal(formatUptime(NOW - 12 * 60_000, NOW), "12 分钟");
  assert.equal(formatUptime(NOW - 125 * 60_000, NOW), "2 小时 5 分");
  assert.equal(formatUptime(NOW - 180 * 60_000, NOW), "3 小时");
  assert.equal(formatUptime(NOW - 50 * 3_600_000, NOW), "2 天");
});

test("running explains what the mode does in plain words and keeps uptime in the hint", () => {
  const v = describeEngine(status({ phase: "running", startedAtMs: NOW - 12 * 60_000 }), { now: NOW });
  assert.equal(v.tone, "ok");
  assert.equal(v.headline, "代理已开启");
  assert.ok(v.checked && v.showMode && !v.locked);
  assert.equal(v.detail, "按规则选择直连或代理");
  assert.match(v.hint, /家宽 · 已连接 12 分钟/);
  assert.equal(describeEngine(status({ phase: "running" }), { now: NOW, verifying: true }).detail, "正在检测网络出口…");
  assert.equal(describeEngine(status({ phase: "running", mode: "global" }), { now: NOW }).detail, "全局模式 · 由所选线路转发");

  const direct = describeEngine(status({ phase: "running", mode: "direct" }), { now: NOW });
  assert.equal(direct.tone, "warn");
  assert.equal(direct.headline, "直连模式");
  assert.match(direct.detail, /不经代理/);

  const sysOnly = describeEngine(status({ phase: "running", tunEnabled: false, systemProxy: true }), { now: NOW });
  assert.equal(sysOnly.detail, "系统代理 · 按规则选择直连或代理");
  const withBadge = describeEngine(status({ phase: "running", tunEnabled: false, systemProxy: true }), { now: NOW, captureBadge: true });
  assert.equal(withBadge.detail, "按规则选择直连或代理");

  const idle = describeEngine(status({ phase: "stopped" }), { now: NOW });
  assert.equal(idle.headline, "代理未开启");
  assert.equal(idle.detail, "开启后按规则选择直连或代理");

  const portOnly = describeEngine(status({ phase: "running", tunEnabled: false, systemProxy: false }), { now: NOW });
  assert.equal(portOnly.tone, "warn");
  assert.equal(portOnly.detail, "未接管系统流量 · 仅监听 :7897");

  const runningOutdated = describeEngine(status({ phase: "running", updateAvailable: true }), { now: NOW });
  assert.equal(runningOutdated.tone, "ok");
  assert.equal(runningOutdated.action, "update");
  assert.match(runningOutdated.detail, /同步更新/);

  const stoppedOutdated = describeEngine(status({ phase: "stopped", updateAvailable: true }), { now: NOW });
  assert.match(stoppedOutdated.detail, /自动同步/);
});

test("DNS pending is visible while connected and after stopping without flipping the switch", () => {
  const active = status({ phase: "running", tunEnabled: true, dnsPending: true });
  const takingOver = describeEngine(active, { now: NOW });
  assert.equal(takingOver.tone, "warn");
  assert.match(takingOver.headline, /DNS 接管/);
  assert.equal(takingOver.checked, true);
  const restoring = describeEngine({ ...active, tunEnabled: false }, { now: NOW });
  assert.match(restoring.headline, /DNS 恢复/);
  assert.equal(restoring.checked, true);
  const stopped = describeEngine({ ...active, phase: "stopped" }, { now: NOW });
  assert.match(stopped.headline, /DNS 恢复/);
  assert.equal(stopped.checked, false);
  assert.equal(describeEngine(active, { now: NOW, pending: "stop" }).tone, "busy");
  assert.equal(describeEngine({ ...active, dnsPending: false }, { now: NOW }).tone, "ok");
});

test("pending operations are optimistic and lock the switch", () => {
  const install = describeEngine(status({ phase: "notInstalled" }), { now: NOW, pending: "install" });
  assert.ok(install.checked && install.busy && install.locked);
  assert.equal(install.detail, "等待系统授权…");
  const stop = describeEngine(status({ phase: "running" }), { now: NOW, pending: "stop" });
  assert.ok(!stop.checked && stop.locked && !stop.showMode);
  assert.equal(stop.headline, "正在断开…");
  const start = describeEngine(status({ phase: "stopped" }), { now: NOW, pending: "start" });
  assert.equal(start.detail, "正在启动内核…");
});

test("recovery stays operable and failures point to the fix", () => {
  const rec = describeEngine(status({ phase: "recovering", restarts: 2, lastError: "内核异常退出（code 1）" }), { now: NOW });
  assert.ok(rec.checked && rec.busy && !rec.locked && rec.showMode);
  assert.equal(rec.tone, "warn");
  assert.match(rec.detail, /第 2 次/);

  const failed = describeEngine(status({ phase: "failed", lastError: "还没有可用的订阅：请先在「配置」中导入订阅" }), { now: NOW });
  assert.equal(failed.tone, "error");
  assert.equal(failed.action, "profiles");
  assert.equal(failed.detail, "还没有可用的订阅");
  assert.equal(failed.headline, "连接失败");

  const local = describeEngine(status({ phase: "stopped" }), { now: NOW, error: "已取消授权" });
  assert.equal(local.detail, "已取消授权");
  assert.equal(local.action, null);
});

test("helpers normalize inputs, keep actionable conflict messages, and build shell proxy cmds", () => {
  assert.equal(normalizeMode("global"), "global");
  assert.equal(normalizeMode("script"), "rule");
  assert.equal(errorAction("订阅「x」中没有可用节点"), "profiles");
  assert.equal(errorAction(null), null);
  assert.equal(shortError("内核拒绝了该配置：line 3 ..."), "内核拒绝了该配置");
  assert.equal(shortError("本地端口 7897 已被 Clash Verge 占用"), "本地端口 7897 已被 Clash Verge 占用");
  const portBusy = "请先关闭其他代理软件（端口 7897 正被「verge-mihomo」占用）";
  assert.equal(shortError(portBusy), portBusy);
  assert.equal(errorAction(portBusy), null);
  assert.equal(shortError("x".repeat(60)), `${"x".repeat(43)}…`);
  assert.match(terminalProxyCommand(7897, "macos"), /^export https_proxy=http:\/\/127\.0\.0\.1:7897/);
  assert.match(terminalProxyCommand(7898, "windows"), /^\$env:HTTPS_PROXY="http:\/\/127\.0\.0\.1:7898"/);
});

test("mode can be pre-selected while stopped but not during install or stop", () => {
  assert.ok(canSwitchMode("stopped", null));
  assert.ok(canSwitchMode("notInstalled", null));
  assert.ok(canSwitchMode("running", "start"));
  assert.ok(!canSwitchMode("installing", null));
  assert.ok(!canSwitchMode("unsupported", null));
  assert.ok(!canSwitchMode("running", "stop"));
  assert.ok(ENGINE_MODE_OPTIONS.map((o) => o.label).join("/") === "规则/全局/直连");
});

test("installing over an existing helper reads as a service update, first install as authorization", () => {
  const update = describeEngine(status({ phase: "installing" }), { now: NOW });
  assert.equal(update.headline, "正在更新服务");
  assert.ok(update.busy && update.locked);
  const first = describeEngine(status({ phase: "installing", helperVersion: null }), { now: NOW });
  assert.equal(first.headline, "等待授权");
});

test("a failed setting change does not imply that the engine disconnected", () => {
  const view = describeEngine(status({ phase: "running" }), { now: NOW, error: "模式修改失败" });
  assert.equal(view.headline, "操作未完成");
  assert.equal(view.checked, true);
});

test("running kernel reports unconfirmed system proxy without hiding disconnect", () => {
  const lastError = "无法确认系统代理状态：读取失败";
  const current = status({ phase: "running", lastError });
  const view = describeEngine(current, { now: NOW });
  assert.equal(view.tone, "warn");
  assert.equal(view.checked, true);
  assert.equal(view.locked, false);
  assert.equal(view.hint, lastError);
  assert.equal(view.detail, "无法确认系统代理状态");
  assert.equal(describeEngine(current, { now: NOW, pending: "stop" }).tone, "busy");
  assert.equal(describeEngine(current, { now: NOW, error: "停止失败" }).tone, "error");
});
