import type { ExitIpDetail, ExitProfileSnapshot } from "../types/engine.ts";

export interface ToneBadge {
  label: string;
  tone: "emerald" | "sky" | "amber" | "rose" | "zinc";
  title?: string;
}

export function describePurity(score: number | null | undefined, level: string | undefined): ToneBadge {
  if (level === "pending") return { label: "核验中", tone: "sky" };
  if (score == null || level === "unknown") return { label: "待核验", tone: "zinc" };
  if (level === "high" || score < 55) return { label: "高危", tone: "rose" };
  if (level === "watch" || score < 80) return { label: "注意", tone: "amber" };
  return { label: score >= 92 ? "极净" : "纯净", tone: "emerald" };
}

export function describeIpKind(detail: ExitIpDetail | null | undefined): ToneBadge {
  if (!detail) return { label: "未知出口", tone: "zinc" };
  if (detail.ipKind === "dual_isp") return { label: detail.ipKindLabel || "原生双 ISP", tone: "emerald" };
  if (detail.ipKind === "isp") return { label: detail.ipKindLabel || "原生 ISP", tone: "sky" };
  if (detail.ipKind === "datacenter") return { label: detail.ipKindLabel || "机房 IP", tone: "amber" };
  return { label: detail.ipKindLabel || "常规出口", tone: "zinc" };
}

export function describeAiStatus(status: string): ToneBadge {
  if (status === "clean") return { label: "可用", tone: "emerald" };
  if (status === "challenge") return { label: "需验证", tone: "amber" };
  if (status === "blocked") return { label: "受限", tone: "rose" };
  return { label: "未测", tone: "zinc" };
}

export function buildRiskBadges(detail: ExitIpDetail, ipv6Leak: boolean | null, ipv6Status?: string | null, ipv6Summary?: string | null): ToneBadge[] {
  const badges: ToneBadge[] = [];
  if (detail.dnsblChecked > 0) {
    badges.push(
      detail.dnsblListed === 0
        ? { label: `DNSBL 0/${detail.dnsblChecked}`, tone: "emerald" }
        : { label: `黑名单 ${detail.dnsblListed}/${detail.dnsblChecked}`, tone: "rose" },
    );
  }
  const flags: string[] = [];
  if (detail.isTor === true) flags.push("Tor");
  if (detail.isAbuser === true) flags.push("历史滥用");
  if (detail.isProxy === true) flags.push("Proxy");
  if (detail.isVpn === true) flags.push("VPN");
  if (flags.length > 0) {
    badges.push({
      label: flags.join(" · "),
      tone: detail.isTor || detail.isAbuser ? "rose" : "amber",
    });
  } else if (detail.isProxy === false && detail.isVpn === false && detail.isTor === false && detail.isAbuser === false) {
    badges.push({ label: "未发现风险标记", tone: "emerald" });
  }
  if (ipv6Status === "leaked" || ipv6Leak === true) {
    badges.push({ label: "IPv6 泄露", tone: "rose", ...(ipv6Summary ? { title: ipv6Summary } : {}) });
  } else if (ipv6Status === "region_mismatch") {
    badges.push({ label: "IPv6 地区待核实", tone: "amber", title: ipv6Summary || "请复核双栈分流" });
  } else if (ipv6Status === "proxy_ipv6") {
    badges.push({ label: "代理 IPv6 出站", tone: "amber", title: ipv6Summary || "流量经代理节点的 IPv6 出站（未泄露本机）" });
  } else if (ipv6Status === "clean" || ipv6Leak === false) {
    badges.push({ label: "未发现 IPv6 泄露", tone: "emerald", ...(ipv6Summary ? { title: ipv6Summary } : {}) });
  }
  return badges;
}

export function summarizeWeb(checks: ReadonlyArray<{ ok: boolean }>): ToneBadge {
  if (!checks.length) return { label: "未检测", tone: "zinc" };
  const ok = checks.filter((check) => check.ok).length;
  return { label: `${ok} / ${checks.length} 可达`, tone: !ok ? "rose" : ok === checks.length ? "emerald" : "amber" };
}

export function describeOverseasWeb(profile: ExitProfileSnapshot): ToneBadge {
  if (profile.googleStatus === "cn_locked") return { label: "CN 锁区", tone: "rose" };
  if (profile.googleStatus === "drifted") return { label: "区域漂移", tone: "amber" };
  const okCount = profile.webChecks.filter((w) => w.ok).length;
  if (okCount > 0) return { label: "畅通", tone: "emerald" };
  return { label: "异常", tone: "rose" };
}

export function describeShieldTile(opts: {
  connected: boolean;
  isDirect: boolean;
  tunEnabled: boolean | null | undefined;
  tunStack: string | null | undefined;
  systemProxy: boolean;
  mixedPort: number;
  ipv6Leak: boolean | null | undefined;
  ipv6Status?: string | null | undefined;
  ipv6Summary?: string | null | undefined;
  fakeIpEnabled: boolean | null | undefined;
}): { title: string; tone: ToneBadge["tone"]; detail: string } {
  if (opts.isDirect) {
    return { title: "直连中", tone: "amber", detail: "流量直接出站" };
  }
  if (!opts.connected) {
    return { title: "未开启", tone: "zinc", detail: "开启代理后自动守护" };
  }
  if (opts.ipv6Status === "leaked" || opts.ipv6Leak === true) {
    return { title: "IPv6 泄露", tone: "rose", detail: opts.ipv6Summary || "请检查 IPv6 和 DNS 设置" };
  }
  if (opts.ipv6Status === "region_mismatch") {
    return { title: "IPv6 地区待核实", tone: "amber", detail: opts.ipv6Summary || "请复核双栈分流" };
  }
  if (opts.ipv6Status === "proxy_ipv6") {
    return { title: "代理 IPv6 出站", tone: "amber", detail: opts.ipv6Summary || "经代理节点 IPv6 出站，未泄露本机" };
  }
  if (opts.tunEnabled) {
    const stack = opts.tunStack || "mixed";
    const sub = opts.fakeIpEnabled ? `TUN · Fake-IP` : `TUN · ${stack}`;
    return {
      title: opts.ipv6Leak === false ? "未发现 IPv6 泄露" : "TUN 已开启",
      tone: "emerald",
      detail: sub,
    };
  }
  if (opts.systemProxy) {
    return { title: "系统代理", tone: "sky", detail: `127.0.0.1:${opts.mixedPort}` };
  }
  return { title: "仅端口", tone: "amber", detail: `未接管 :${opts.mixedPort}` };
}

export function describeExitSource(source: string | null | undefined, exitIp: string | null): string {
  if (!exitIp) return "该服务未回显出口 IP";
  if (source === "google") {
    return exitIp.includes("/") ? "Google 实测出口网段（仅回显 /24）" : "Google 实测出口（/24 网段与已知出口吻合）";
  }
  return "服务端 Cloudflare 实测回显";
}

export function summarizeAi(services: ExitProfileSnapshot["aiServices"]): ToneBadge {
  if (services.length === 0) return { label: "未检测", tone: "zinc" };
  const ok = services.filter((s) => s.status === "clean").length;
  if (services.some((s) => s.status === "blocked")) return { label: `${ok}/${services.length} 可用 · 有受限`, tone: "rose" };
  if (ok === services.length) return { label: "全部可用", tone: "emerald" };
  return { label: `${ok}/${services.length} 可用`, tone: "amber" };
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * 检测结果的采样说明。复测抛错时旧结果会留在画面上，此时必须写明它不是最新的；
 * `profile.error` 与 `error` 相同说明错误就来自这份结果本身，属于检测没做完。
 */
export function describeSampling(profile: ExitProfileSnapshot | null, loading: boolean, error: string | null): { text: string; warn: boolean } | null {
  if (!profile) return null;
  const at = clock(profile.checkedAtMs);
  if (loading) return { text: `上次检测 ${at}`, warn: false };
  if (profile.partial || profile.error) return { text: `检测未完成 · ${at}`, warn: true };
  if (error) return { text: `更新失败 · 显示上次结果 ${at}`, warn: true };
  return { text: `检测于 ${at}`, warn: false };
}

export function isUsableProfile(p: ExitProfileSnapshot | null, now = Date.now()): boolean {
  if (!p || p.error || p.partial || !(now >= p.checkedAtMs && now - p.checkedAtMs < 600_000)) return false;
  if (p.mode !== "direct" && p.overseas && p.aiServices.length > 0 && p.aiServices.every((s) => s.latencyMs == null)) {
    return false;
  }
  return true;
}
