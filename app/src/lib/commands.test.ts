import { test } from "node:test";
import assert from "node:assert/strict";
import { movePaletteCursor, pageCommand, rankCommands, type PaletteCommand } from "./commands.ts";

const COMMANDS: PaletteCommand[] = [
  { id: "proxy", title: "连接概览", group: "页面", keywords: "overview home dashboard" },
  { id: "profiles", title: "我的订阅", group: "页面", keywords: "subscription subs" },
  { id: "shield", title: "泄露检测 · 防泄露", group: "页面", keywords: "dns ipv6 leak" },
  { id: "settings", title: "Settings 系统设置", group: "页面", keywords: "preferences" },
];

test("empty query keeps the original order", () => {
  assert.deepEqual(
    rankCommands(COMMANDS, "   ").map((c) => c.id),
    ["proxy", "profiles", "shield", "settings"],
  );
});

test("real page commands search by task and only show shortcuts for the current workspace", () => {
  const pages = ["proxy", "profiles", "rules", "activity", "config", "shield", "wifi"] as const;
  const commands = [
    pageCommand("profiles", "我的订阅", pages),
    pageCommand("overview", "节点总览", pages),
    pageCommand("settings", "系统设置", pages),
    pageCommand("shield", "泄露检测", pages),
  ];
  assert.equal(rankCommands(commands, "导入 订阅")[0]?.shortcut, "⌘2");
  assert.equal(rankCommands(commands, "DNS ipv6")[0]?.shortcut, "⌘6");
  assert.equal(rankCommands(commands, "VPS")[0]?.shortcut, undefined);
  assert.equal(rankCommands(commands, "备份")[0]?.shortcut, "⌘,");
  assert.equal(pageCommand("overview", "节点总览", ["overview"]).shortcut, "⌘1");
});

test("title prefix beats substring and keyword hits", () => {
  assert.deepEqual(
    rankCommands(COMMANDS, "泄露").map((c) => c.id),
    ["shield"],
  );
  const ids = rankCommands(COMMANDS, "s").map((c) => c.id);
  assert.equal(ids[0], "settings", "title prefix ranks first");
  assert.ok(ids.includes("shield") && ids.includes("profiles"), "keyword and substring hits stay included");
  assert.deepEqual(
    rankCommands(COMMANDS, "sett").map((c) => c.id),
    ["settings"],
  );
  assert.equal(rankCommands(COMMANDS, "dns")[0]?.id, "shield", "keyword match works");
});

test("every token must hit and unmatched queries return nothing", () => {
  assert.deepEqual(
    rankCommands(COMMANDS, "订阅 subs").map((c) => c.id),
    ["profiles"],
  );
  assert.deepEqual(rankCommands(COMMANDS, "泄露 不存在"), []);
  assert.deepEqual(rankCommands(COMMANDS, "xyz"), []);
});

test("cursor navigation clamps at both ends", () => {
  assert.equal(movePaletteCursor("ArrowDown", -1, 3), 0);
  assert.equal(movePaletteCursor("ArrowDown", 2, 3), 2);
  assert.equal(movePaletteCursor("ArrowUp", 2, 3), 1);
  assert.equal(movePaletteCursor("ArrowUp", 0, 3), 0);
  assert.equal(movePaletteCursor("Home", 2, 3), 0);
  assert.equal(movePaletteCursor("End", 0, 3), 2);
  assert.equal(movePaletteCursor("ArrowDown", 0, 0), null);
  assert.equal(movePaletteCursor("Enter", 0, 3), null);
});
