import test from "node:test";
import assert from "node:assert/strict";
import { ccToFlag, cleanLabel, flagToCc, groupIntent, normalizeCc, stripPictos } from "./display.ts";

test("flagToCc decodes regional indicator pairs and ignores non-flags", () => {
  assert.equal(flagToCc("🇭🇰"), "HK");
  assert.equal(flagToCc("🇺🇸 洛杉矶 01"), "US");
  assert.equal(flagToCc("🌐"), null);
  assert.equal(flagToCc(""), null);
  assert.equal(flagToCc(undefined), null);
});

test("normalizeCc only accepts two-letter codes", () => {
  assert.equal(normalizeCc(" jp "), "JP");
  assert.equal(normalizeCc("USA"), null);
  assert.equal(normalizeCc(null), null);
});

test("cleanLabel strips flags, pictographs and dangling separators", () => {
  assert.equal(cleanLabel("🚀 节点选择"), "节点选择");
  assert.equal(cleanLabel("♻️ 故障转移"), "故障转移");
  assert.equal(cleanLabel("🇯🇵 东京 03 | IPLC"), "东京 03 | IPLC");
  assert.equal(cleanLabel("🇺🇸|圣何塞 02"), "圣何塞 02");
  assert.equal(cleanLabel("👨‍💻 开发者 🧑🏽 节点"), "开发者 节点");
  assert.equal(cleanLabel("DIRECT"), "DIRECT");
  assert.equal(cleanLabel("🌐"), "🌐", "keeps original when nothing readable remains");
});

test("groupIntent maps common subscription group names to icon intents", () => {
  assert.equal(groupIntent("🚀 节点选择"), "select");
  assert.equal(groupIntent("⚡ 自动测速"), "auto");
  assert.equal(groupIntent("♻️ 故障转移"), "fallback");
  assert.equal(groupIntent("🤖 AI 专线"), "ai");
  assert.equal(groupIntent("🎯 全球直连"), "direct");
  assert.equal(groupIntent("🛑 广告拦截"), "reject");
  assert.equal(groupIntent("📺 Netflix"), "media");
  assert.equal(groupIntent("Mainland"), "other");
});

test("ccToFlag round-trips region codes and leaves other input alone", () => {
  assert.equal(ccToFlag("jp"), "🇯🇵");
  assert.equal(flagToCc(ccToFlag("SG")), "SG");
  assert.equal(ccToFlag(" 🇭🇰 "), "🇭🇰");
  assert.equal(ccToFlag(""), "");
});

test("stripPictos removes emoji inside free text such as kernel logs", () => {
  assert.equal(stripPictos("using 🎬 流媒体[🇭🇰 香港 01 | IPLC]"), "using 流媒体[香港 01 | IPLC]");
  assert.equal(stripPictos("dial 🚀 节点选择 (match Match/) error"), "dial 节点选择 (match Match/) error");
  assert.equal(stripPictos("plain text"), "plain text");
});
