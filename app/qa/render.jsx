import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { buildBrowserPreviewData, buildPreviewCatalog, DEMO_NODE, buildPreviewExitProfile } from "../src/lib/preview";
import { buildPreviewSubscriptions } from "../src/lib/subscription";

const state = process.argv[2];
globalThis.window = { location: { search: `?sub=${state}` } };
globalThis.fetch = async () => {
  throw new Error("Unexpected network access in static render");
};

const { LineOverviewTab } = await import("../src/views/LineOverviewTab");
const { ExitProfilePanel } = await import("../src/components/engine/ExitProfilePanel");
const { LinePickerContent } = await import("../src/components/engine/LinePicker");
const { NetworkSummary } = await import("../src/components/engine/NetworkSummary");
const { SubscriptionListPanel } = await import("../src/components/profiles/SubscriptionListPanel");
const { TrayContextMenu } = await import("../src/views/TrayContextMenu");
const { HudPanel } = await import("../src/views/HudPanel");
const { TrayHoverCard } = await import("../src/views/TrayHoverCard");
const { ShieldTab } = await import("../src/views/ShieldTab");
const { ActivityPanel } = await import("../src/components/activity/ActivityPanel");
const { NodeRailList } = await import("../src/components/NodeRailList");
const { IpCareFindingList } = await import("../src/components/IpCareFindingList");
const { snapshot } = buildBrowserPreviewData();
const profiles = state === "empty" ? [] : buildPreviewSubscriptions();
const [profile] = profiles;
const common = { profile, snapshot, live: snapshot.subscription, activeNode: DEMO_NODE, isDemo: true };
const render = (node) => {
  const html = renderToStaticMarkup(node);
  assert.doesNotMatch(html, /(?:NaN|undefined|Infinity)|[\u{1F1E6}-\u{1F1FF}]/u);
  return html;
};
if (state === "on") {
  const catalog = buildPreviewCatalog();
  const lines = { catalog, groups: catalog.groups, activeGroup: catalog.groups[0] };
  const picker = render(<LinePickerContent primaryOnly lines={lines} />);
  assert.match(picker, /14 条/);
  assert.match(picker, /当前 东京 03 \| IPLC/);
  assert.doesNotMatch(picker, /正在使用|aria-label="策略组"/);
  assert.match(picker, /line-pair/);
  assert.match(picker, /优先低延迟/);
  assert.match(picker, /断线自动切换/);
  assert.match(picker, /role="group" aria-label="香港，3 条线路"/);
  assert.equal(picker.match(/role="option"/g)?.length, 16);
  assert.equal(picker.match(/aria-selected="true"/g)?.length, 1);
  const compact = render(<LinePickerContent lines={lines} />);
  assert.match(compact, /aria-label="策略组"/);
  assert.match(compact, /line-pair/);
  assert.doesNotMatch(compact, /正在使用/);
  const tray = render(<LinePickerContent lines={lines} onRequestClose={() => {}} />);
  assert.match(tray, /role="dialog"/);
  assert.match(tray, /line-pair/);
  assert.doesNotMatch(tray, /正在使用/);
  const custom = { ...lines.activeGroup, nodes: [...lines.activeGroup.nodes, { ...catalog.nodes[0], name: "自定义策略" }] };
  const many = render(<LinePickerContent lines={{ ...lines, activeGroup: custom }} />);
  assert.doesNotMatch(many, /line-pair/);
  assert.match(many, /自定义策略/);
  const single = render(<LinePickerContent primaryOnly lines={{ ...lines, activeGroup: catalog.groups[1] }} />);
  assert.match(single, /直连/);
  assert.doesNotMatch(single, /line-pair|搜索线路/);
}
const daily = render(<LineOverviewTab {...common} pro={false} />);
assert.doesNotMatch(daily, /出口与 AI 检测|VPS/);
if (state === "on") {
  assert.match(daily, /断开连接/);
  assert.match(daily, /实时流量/);
  assert.match(daily, /网络检测/);
} else if (state === "off") {
  assert.match(daily, /开启代理/);
  assert.doesNotMatch(daily, /断开连接|实时流量/);
} else {
  assert.match(daily, /导入第一份订阅/);
  assert.doesNotMatch(daily, /开启代理/);
}
const pro = render(<LineOverviewTab {...common} pro />);
assert.match(pro, /出口与 AI 检测/);
const exit = render(<ExitProfilePanel profile={buildPreviewExitProfile()} />);
assert.match(exit, /出口与 AI 检测/);
assert.doesNotMatch(exit, /服务可达/);
for (const label of ["ChatGPT", "Claude", "Gemini", "GitHub", "AI 出口", "重新检测"]) assert.ok(exit.includes(label), label);
assert.ok(pro.indexOf('aria-label="选择线路"') < pro.indexOf("出口与 AI 检测"));
assert.ok(pro.indexOf("出口与 AI 检测") < pro.indexOf('aria-label="实时流量"') || state !== "on");
const status = render(<NetworkSummary profile={buildPreviewExitProfile()} />);
assert.match(status, /重新检测/);
assert.match(render(<NetworkSummary profile={buildPreviewExitProfile()} direct />), /直连时不适用/);
const shield = render(<ShieldTab shield={snapshot.localShield} leakResult={null} nodeHost={null} />);
assert.doesNotMatch(shield, /所选 VPS|已阻断/);
assert.match(shield, state === "on" ? /未发现泄露/ : /不适用/);
const hud = render(<HudPanel {...common} />);
assert.match(hud, /打开概览/);
assert.doesNotMatch(hud, /VPS|主机健康/);
const hover = render(<TrayHoverCard snapshot={snapshot} />);
assert.doesNotMatch(hover, /button|VPS/);
if (state === "on") {
  assert.match(hud, /切换线路/);
  assert.match(hover, /68ms/);
} else {
  assert.doesNotMatch(hover, /68ms/);
  assert.doesNotMatch(hud, /切换线路/);
}
for (const mac of [true, false]) {
  const menu = render(<TrayContextMenu {...common} nodes={[]} theme="titanium" supportsTrayTitle={mac} />);
  assert.equal(menu.includes("状态栏显示"), mac);
  assert.match(menu, /订阅/);
  assert.match(menu, /退出澄径/);
  assert.doesNotMatch(menu, /复制 VPS/);
}
const hostMenu = render(<TrayContextMenu {...common} nodes={[DEMO_NODE]} isDemo={false} theme="obsidian" />);
assert.match(hostMenu, /复制 VPS/);
assert.doesNotMatch(hostMenu, /切换 VPS/);
const hosts = Array.from({ length: 8 }, (_, i) => ({ ...DEMO_NODE, id: String(i), city: `演示城市 ${i}` }));
const multiMenu = render(<TrayContextMenu {...common} activeNode={hosts[0]} nodes={hosts} isDemo={false} theme="titanium" />);
assert.match(multiMenu, /aria-label="切换 VPS"/);
assert.match(multiMenu, /演示城市 0/);
assert.doesNotMatch(multiMenu, /演示城市 7/);
assert.equal(multiMenu.match(/aria-label="复制 VPS 地址"/g)?.length, 1);
const railNoop = { onSelectNode: () => {}, onReorderNodes: () => {}, onRenameNode: () => {}, onRequestAdd: () => {}, onRequestDelete: () => {} };
const singleRail = render(<NodeRailList nodes={[hosts[0]]} activeNode={hosts[0]} isDemo={false} {...railNoop} />);
assert.match(singleRail, /演示城市 0/);
assert.doesNotMatch(singleRail, /aria-haspopup="dialog"/);
const multiRail = render(<NodeRailList nodes={hosts} activeNode={hosts[3]} isDemo={false} exitTags={{ 3: "AI 出口" }} {...railNoop} />);
assert.match(multiRail, /aria-haspopup="dialog"/);
assert.match(multiRail, /演示城市 3/);
assert.match(multiRail, /AI 出口/);
assert.doesNotMatch(multiRail, /演示城市 0/);
assert.doesNotMatch(multiRail, /演示城市 7/);
const findingsHtml = render(
  <IpCareFindingList
    findings={[
      { severity: "P1", code: "datacenter_ip", title: "机房数据中心属性 (非双 ISP)", evidence: "asn_type=-, company_type=-", action: "优先双 ISP 原生段" },
    ]}
  />,
);
assert.match(findingsHtml, /机房数据中心属性/);
assert.doesNotMatch(findingsHtml, /asn_type=|company_type=/);
const view = (pro) =>
  render(
    <SubscriptionListPanel
      profiles={profiles}
      activeProfile={profile}
      filteredNodes={profile?.nodes ?? []}
      pro={pro}
      selectedIndices={new Set()}
      nodeQuery=""
      availableProtos={["a", "b"]}
      protoFilter="all"
    />,
  );
assert.doesNotMatch(view(false), /加入监控|按协议筛选线路/);
if (profile) assert.match(view(true), /按协议筛选线路/);
else assert.match(view(false), /导入订阅/);
const activity = render(<ActivityPanel />);
assert.match(activity, /按应用/);
assert.match(activity, /全部断开/);
console.log(`Static demo render passed (${state})`);
