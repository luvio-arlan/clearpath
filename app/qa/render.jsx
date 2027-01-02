import assert from "node:assert/strict";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { buildBrowserPreviewData, buildPreviewCatalog, DEMO_NODE, buildPreviewExitProfile } from "../src/lib/preview";
import { buildPreviewSubscriptions } from "../src/lib/preview";

const state = process.argv[2];
globalThis.window = { location: { search: `?sub=${state}` } };
globalThis.fetch = async () => {
  throw new Error("Unexpected network access in static render");
};

const { LineOverviewTab } = await import("../src/views/LineOverviewTab");
const { CockpitApp } = await import("../src/views/CockpitApp");
const { OverviewTab } = await import("../src/views/OverviewTab");
const { UsersTab } = await import("../src/views/UsersTab");
const { ExitProfilePanel } = await import("../src/components/engine/ExitProfilePanel");
const { LinePickerContent } = await import("../src/components/engine/LinePicker");
const { SubscriptionListPanel } = await import("../src/components/profiles/SubscriptionListPanel");
const { TrayContextMenu } = await import("../src/views/TrayContextMenu");
const { HudPanel } = await import("../src/views/HudPanel");
const { TrayHoverCard } = await import("../src/views/TrayHoverCard");
const { ShieldTab } = await import("../src/views/ShieldTab");
const { SoftwareUpdateSection } = await import("../src/components/settings/SoftwareUpdateSection");
const { WifiTuneDiffCard } = await import("../src/components/wifi/WifiTuneDiffCard");
const { ActivityPanel } = await import("../src/components/activity/ActivityPanel");
const { NodeRailList } = await import("../src/components/NodeRailList");
const { CarrierQualityCard } = await import("../src/components/CarrierQualityCard");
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
  const { wifiReport } = buildBrowserPreviewData();
  const retest = (report) =>
    render(
      <WifiTuneDiffCard
        lastFix={{ ok: false, steps: [{ title: "服务顺序", status: "failed", detail: "系统未授权" }] }}
        prevReport={wifiReport}
        report={report}
      />,
    );
  const quick = retest({ ...wifiReport, bufferbloat: null });
  assert.match(quick, /前后测速项目不同/);
  assert.match(quick, /未完成 · 系统未授权/);
  assert.doesNotMatch(quick, /评分 100/);
  assert.match(retest(wifiReport), /评分 100/);
  assert.match(retest({ ...wifiReport, score: null }), /评分样本不足/);
  const card = (quality) => render(<CarrierQualityCard quality={quality} isProbing={false} onProbe={() => {}} />);
  assert.doesNotMatch(card(null), /0\.0%|超时/);
  assert.doesNotMatch(card(null), /ICMP 回包/);
  const { carrierQuality } = buildBrowserPreviewData();
  assert.match(card(carrierQuality), /ICMP 回包/);
  assert.doesNotMatch(card({ ...carrierQuality, carriers: carrierQuality.carriers.map((line) => ({ ...line, lossPct: 0 })) }), /ICMP 回包/);
  assert.match(card(carrierQuality), /本轮 0\.0%/);
  const stale = card({ ...carrierQuality, updatedAt: carrierQuality.updatedAt + 1, error: "采样失败" });
  assert.match(stale, /本轮缺样/);
  assert.doesNotMatch(stale, /本轮 0\.0%|>127</);
  const noPanel = render(<OverviewTab node={DEMO_NODE} snapshot={null} />);
  assert.ok(!/需要排查|丢包 0%|预计 0|0%|未开启/.test(noPanel.replace(/<[^>]+>/g, "")), "waiting for telemetry must not report zeros or a failure");
  const disconnected = render(<OverviewTab node={DEMO_NODE} snapshot={{ ...snapshot, xui: { ...snapshot.xui, connected: false } }} />);
  assert.ok(!disconnected.includes("负载"), "offline panels cannot provide live load");
  const observed = render(<OverviewTab node={DEMO_NODE} snapshot={snapshot} />);
  assert.ok(observed.includes("负载"), "show live metrics for connected panels");
}
if (state === "off") {
  const client = snapshot.clients[0];
  const clients = [client, { ...client, email: "missing", subUrl: null }, { ...client, email: "disabled", enable: false }];
  const distribution = render(<UsersTab node={{ ...DEMO_NODE, mihomoSubUrl: null }} clients={clients} />);
  assert.equal(distribution.match(/复制订阅/g)?.length, 1, "only an enabled client with its own URL can be shared");
  assert.ok(distribution.includes('aria-haspopup="dialog"') && !distribution.includes("VLESS"), "QR opens in a dialog without protocol metadata");
  assert.ok(!distribution.includes("生成中"), "do not expose a QR code until requested");
  assert.ok(/role="radio"[^>]*disabled=""[^>]*>Clash \/ Mihomo/.test(distribution), "missing format cannot be selected");
  const noDefault = render(<UsersTab node={{ ...DEMO_NODE, subUrl: null, mihomoSubUrl: null }} clients={clients} />);
  assert.ok(!noDefault.includes("复制链接"), "the first client must not become the default link");
  window.__TAURI_INTERNALS__ = {};
  const sample = render(<UsersTab demo node={DEMO_NODE} clients={[client]} />);
  const live = render(<UsersTab demo={false} node={DEMO_NODE} clients={[client]} />);
  delete window.__TAURI_INTERNALS__;
  assert.ok(!sample.includes("导入本机"), "desktop demo data cannot be imported");
  assert.ok(live.match(/导入本机/g)?.length === 2, "desktop imports stay available with live data");
}
if (state === "on") {
  const catalog = buildPreviewCatalog();
  assert.equal(snapshot.subscription.profileName, profile.name);
  assert.equal(snapshot.subscription.nodeCount, profile.nodes.length);
  assert.deepEqual(snapshot.subscription.userInfo, profile.userInfo);
  assert.deepEqual(new Set(catalog.nodes.filter((n) => n.region).map((n) => n.name)), new Set(profile.nodes.map((n) => n.name)));
  const lines = { catalog, groups: catalog.groups, activeGroup: catalog.groups[0] };
  const picker = render(<LinePickerContent lines={lines} />);
  assert.match(picker, /14 条/);
  assert.doesNotMatch(picker, /data-short-list/);
  assert.match(render(<LinePickerContent lines={{ ...lines, activeGroup: catalog.groups[1] }} />), /data-short-list/);
  assert.match(picker, /东京 03 \| IPLC/);
  assert.doesNotMatch(picker, /正在使用/);
  assert.match(picker, /line-pair/);
  assert.match(picker, /title="优先低延迟"/);
  assert.match(picker, /title="断线自动切换"/);
  assert.match(picker, /role="group" aria-label="香港，3 条线路"/);
  assert.equal(picker.match(/role="option"/g)?.length, 16);
  assert.equal(picker.match(/aria-selected="true"/g)?.length, 1);
  assert.equal(picker.match(/<button[^>]*role="option"[^>]*tabindex="-1"/g)?.length, 16, "lines are reached through the listbox, not one tab stop each");
  assert.equal(picker.match(/data-cursor=""/g)?.length, 1);
  const activeOption = picker.match(/aria-activedescendant="([^"]+)"/)?.[1];
  assert.ok(
    activeOption && new RegExp(`id="${activeOption}"[^>]*data-cursor=""[^>]*aria-selected="true"`).test(picker),
    "the cursor starts on the selected line",
  );
  const directPicker = render(<LinePickerContent direct lines={lines} />);
  assert.doesNotMatch(directPicker, /使用中/);
  assert.match(directPicker, /直连/);
  const directGroup = { ...catalog.groups[1], now: "DIRECT", leaf: "DIRECT" };
  assert.doesNotMatch(render(<LinePickerContent lines={{ ...lines, activeGroup: directGroup }} />), /DIRECT/);
  const compact = render(<LinePickerContent lines={lines} />);
  assert.match(compact, /aria-label="策略组"/);
  assert.match(compact, /line-pair/);
  assert.doesNotMatch(compact, /正在使用/);
  const tray = render(<LinePickerContent lines={lines} onRequestClose={() => {}} />);
  assert.match(tray, /role="dialog"/);
  assert.match(tray, /aria-modal="true"/);
  assert.doesNotMatch(picker, /aria-modal|role="dialog"/);
  const leaving = render(<LinePickerContent lines={lines} closing onRequestClose={() => {}} />);
  assert.match(leaving, /data-state="closing"/);
  assert.match(leaving, /inert=""/);
  assert.doesNotMatch(leaving, /aria-modal="true"/);
  assert.match(tray, /line-pair/);
  assert.doesNotMatch(tray, /正在使用/);
  const custom = { ...lines.activeGroup, nodes: [...lines.activeGroup.nodes, { ...catalog.nodes[0], name: "自定义策略" }] };
  const many = render(<LinePickerContent lines={{ ...lines, activeGroup: custom }} />);
  assert.doesNotMatch(many, /line-pair/);
  assert.match(many, /自定义策略/);
  const single = render(<LinePickerContent lines={{ ...lines, activeGroup: catalog.groups[1] }} />);
  assert.match(single, /直连/);
  assert.doesNotMatch(single, /line-pair|搜索线路/);
}
if (state === "on") {
  const { ToastLayer } = await import("../src/components/ToastLayer");
  const { ErrorBoundary } = await import("../src/components/ErrorBoundary");
  assert.equal(render(<ToastLayer toast={null} />), "");
  assert.match(render(<ToastLayer toast="已完成检测" />), /已完成检测/);
  const healthy = render(
    <ErrorBoundary>
      <span>正常内容</span>
    </ErrorBoundary>,
  );
  assert.equal(healthy, "<span>正常内容</span>");
}
const stream = await renderToReadableStream(<LineOverviewTab {...common} />);
await stream.allReady;
const overview = await new Response(stream).text();
assert.doesNotMatch(overview, /(?:NaN|undefined|Infinity)|[\u{1F1E6}-\u{1F1FF}]/u);
if (state === "empty") {
  assert.equal(overview.match(/导入订阅/g)?.length, 1, "first run has one import action");
  assert.doesNotMatch(overview, /开启代理|选择线路|exit-panel/);
} else if (state === "off") {
  assert.match(overview, /连接设置/);
  assert.match(overview, /开启代理/);
  assert.doesNotMatch(overview, /实时流量|exit-panel/);
} else {
  assert.match(overview, /exit-panel/);
  assert.ok(overview.indexOf('aria-label="选择线路"') < overview.indexOf("exit-panel"));
  assert.ok(overview.indexOf("exit-panel") < overview.indexOf('aria-label="实时流量"'));
  assert.ok(overview.replace(/<[^>]+>/g, "").includes("TUN"), "running status identifies the active capture method without hover");
}
const exit = render(<ExitProfilePanel profile={buildPreviewExitProfile()} />);
assert.doesNotMatch(exit, /服务可达/);
assert.match(exit, /延迟偏慢/);
assert.match(exit, /延迟流畅/);
for (const label of ["ChatGPT", "Claude", "Gemini", "GitHub 可达", "AI 出口", "重新检测"]) assert.ok(exit.includes(label), label);
assert.match(exit, /检测于 \d{2}:\d{2}/);
assert.match(render(<ExitProfilePanel profile={buildPreviewExitProfile()} error="请求超时" />), /更新失败 · 显示上次结果/);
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
assert.match(findingsHtml, /aria-expanded="false"/);
assert.match(findingsHtml, /aria-controls="([^"]+)"[\s\S]*id="\1" hidden/);
assert.doesNotMatch(findingsHtml, /asn_type=|company_type=/);
const view = render(
  <SubscriptionListPanel
    profiles={profiles}
    activeProfile={profile}
    filteredNodes={profile?.nodes ?? []}
    selectedIndices={new Set()}
    nodeQuery=""
    availableProtos={["a", "b"]}
    protoFilter="all"
  />,
);
if (profile) {
  assert.match(view, /按协议筛选线路/);
  const many = Array.from({ length: 5000 }, (_, index) => ({ ...profile.nodes[0], name: `演示 ${index}`, index, alreadyInFleet: false }));
  const large = { ...profile, nodes: many, nodeCount: many.length };
  const paged = render(
    <SubscriptionListPanel
      profiles={[large]}
      activeProfile={large}
      filteredNodes={many}
      nodeQuery=""
      protoFilter="all"
      availableProtos={[]}
      selectedIndices={new Set([4500])}
    />,
  );
  assert.equal(paged.match(/type="checkbox"/g)?.length, 100);
  assert.match(paged, /aria-label="末页"/);
  assert.match(paged, /加入监控 · 1/);
  assert.doesNotMatch(paged, /演示 4500/);
  const browsing = render(
    <SubscriptionListPanel
      profiles={[profile, { ...profile, id: "running", name: "当前订阅" }]}
      engineRunning
      activeEngineProfileId="running"
      activeProfile={profile}
      filteredNodes={[]}
      nodeQuery=""
      availableProtos={[]}
      selectedIndices={new Set()}
    />,
  );
  assert.match(browsing, /查看 当前订阅 的线路.*使用中.*aria-pressed="true"/);
  assert.equal(browsing.match(/ring-inset/g)?.length, 1);
  const filtered = render(
    <SubscriptionListPanel
      profiles={profiles}
      activeProfile={profile}
      filteredNodes={[]}
      nodeQuery="nomatch"
      selectedIndices={new Set([1])}
      protoFilter="all"
      availableProtos={[]}
    />,
  );
  assert.match(filtered, /筛选外.*1/);
  assert.match(filtered, /加入监控/);
} else assert.match(view, /导入订阅/);
if (state === "empty") {
  const start = (search) => {
    window.location.search = search;
    return render(<CockpitApp />);
  };
  const vps = start("?workspace=vps");
  assert.ok(vps.includes("节点总览") && !vps.includes("连接概览"), "restore the VPS workspace without a tab override");
  assert.ok(!vps.includes("Los Angeles"), "never show a fictional host during initial loading");
  const local = start("?workspace=vps&tab=profiles");
  assert.ok(local.includes("我的订阅") && !local.includes("节点总览"), "deep links take precedence over the remembered workspace");
  window.location.search = "?sub=empty";
}
const activity = render(<ActivityPanel />);
assert.match(activity, /按应用/);
assert.match(activity, /请求/);
const { default: RequestInspector } = await import("../src/components/activity/RequestInspector");
const inspector = render(<RequestInspector onPane={() => {}} onToast={() => {}} />);
assert.match(inspector, /未采集流量/);
assert.match(inspector, /导入 HAR/);
assert.doesNotMatch(inspector, /已采集|停止测试/);
assert.match(activity, /全部断开/);
assert.match(activity, /aria-keyshortcuts="Meta\+F Control\+F"/);
assert.match(activity, /aria-label="按连接类型筛选"/);
assert.doesNotMatch(activity, /断开匹配项/);
if (state === "on") {
  const { useLines } = await import("../src/hooks/useLines");
  const { api } = await import("../src/lib/tauri");
  let lines;
  function Capture() {
    lines = useLines();
    return null;
  }
  window.__TAURI_INTERNALS__ = {};
  const catalog = buildPreviewCatalog();
  let tests = 0;
  api.proxyCatalog = async () => catalog;
  api.proxyTest = async () => {
    tests++;
    return catalog;
  };
  render(<Capture />);
  await lines.refresh();
  render(<Capture />);
  const name = catalog.leaf;
  const pending = Promise.withResolvers();
  api.proxySelect = () => pending.promise;
  const switching = lines.select(name);
  assert.equal(await lines.select(name), false);
  pending.resolve({ ...catalog, now: name, groups: [{ ...catalog.groups[0], now: name }] });
  assert.equal(await switching, true);
  assert.equal(tests, 1, "a fresh group test survives a line change");
  render(<Capture />);
  assert.equal(await lines.select(catalog.now), false, "a mismatched kernel reply cannot confirm the switch");
  api.proxySelect = async () => {
    throw new Error("切换已提交，无法确认当前线路，请刷新");
  };
  assert.equal(await lines.select(catalog.now), true, "a lost acknowledgement is resolved by re-reading the kernel");
  render(<Capture />);
  assert.equal(lines.activeGroup.now, catalog.now);
  api.proxyCatalog = async () => ({ ...catalog, groups: [{ ...catalog.groups[0], selectable: false }] });
  await lines.refresh();
  render(<Capture />);
  assert.equal(await lines.select(name), false, "automatic groups cannot be changed manually");
  delete window.__TAURI_INTERNALS__;
}
if (state === "on") {
  const release = (updaterReady) =>
    render(
      <SoftwareUpdateSection
        stage="available"
        releaseInfo={{ hasUpdate: true, latestVersion: "99.0.1", updaterReady }}
        autoCheck={true}
        totalBytes={0}
        progressPct={0}
        downloadedBytes={0}
        bytesPerSec={0}
      />,
    );
  for (const ready of [undefined, false]) {
    const unavailable = release(ready);
    assert.doesNotMatch(unavailable, /立即更新/);
    assert.match(unavailable, /查看发布页/);
  }
  assert.match(release(true), /立即更新/);
}
console.log(`Static demo render passed (${state})`);
