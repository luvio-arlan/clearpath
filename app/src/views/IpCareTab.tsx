import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle, Check, CheckCircle2, Clock, Copy, ExternalLink, Globe, HelpCircle,
  KeyRound, Radar, RefreshCw, Server, ShieldAlert, ShieldCheck, Sparkles, TrendingUp,
} from "lucide-react";
import type { IpCareNodeState, IpCareReport, IpIntelKeysStatus, NodeConfig } from "../types/telemetry";
import { GaugeRing } from "../components/GaugeRing";
import { SparklineChart } from "../components/SparklineChart";
import { AiBrandIcon, AiMark } from "../components/AiBrandIcon";
import { useTransientFlag } from "../hooks/useTransientFlag";
import { copyText } from "../lib/clipboard";
import { buildIpCareAppealSummary, buildIpCarePrompt, ipCareScore } from "../lib/diagnostic";
import { formatCheckedAt } from "../lib/format";
import { isTauriRuntime } from "../lib/tauri";

interface IpCareTabProps {
  node: NodeConfig;
  state: IpCareNodeState | null;
  intelKeysStatus: IpIntelKeysStatus;
  isRunning: boolean;
  onRunCheck: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}

const riskBadgeMeta = (report: IpCareReport | null) => {
  if (!report) return { label: "尚未体检", cls: "border-white/10 bg-white/5 text-zinc-400" };
  if (ipCareScore(report) === null) return { label: "评分不可用", cls: "border-white/10 bg-white/5 text-zinc-400" };
  if (report.riskLevel === "high" || report.googleRadar.status === "cn_locked" || report.dnsblListed > 0) {
    return { label: "高危需纠偏", cls: "border-rose-500/35 bg-rose-500/12 text-rose-300" };
  }
  if (report.riskLevel === "watch" || report.googleRadar.status === "drifted") {
    return { label: "关注波动", cls: "border-amber-500/35 bg-amber-500/12 text-amber-300" };
  }
  return { label: "纯净可用", cls: "border-emerald-500/30 bg-emerald-500/12 text-emerald-300" };
};

const probeModeLabel = (mode?: string | null) =>
  mode === "ssh+local"
    ? "SSH 出口实测"
    : mode === "proxy+local"
      ? "代理出口实测"
      : mode === "local-only"
        ? "本地情报"
        : "出口探测";

const ispHeadline = (report: IpCareReport | null) => {
  if (!report) return { label: "待检测", cls: "text-zinc-400" };
  if (report.isDualIsp === true) return { label: "原生双 ISP", cls: "text-emerald-300" };
  if (report.isDatacenter === true) return { label: "数据中心", cls: "text-amber-300" };
  if (report.isDatacenter === false) return { label: "原生 ISP", cls: "text-emerald-300" };
  if (report.asnType?.toLowerCase() === "isp" || report.companyType?.toLowerCase() === "isp") {
    return { label: "单 ISP", cls: "text-sky-300" };
  }
  return { label: "未知属性", cls: "text-zinc-300" };
};

const googleHeadline = (status?: string | null) => {
  if (status === "ok") return { label: "区域正常", cls: "text-emerald-300" };
  if (status === "drifted") return { label: "发生漂移", cls: "text-amber-300" };
  if (status === "cn_locked") return { label: "判定为 CN", cls: "text-rose-300" };
  return { label: "待出口探测", cls: "text-zinc-400" };
};

const aiStatusMeta = (status: string) => {
  if (status === "clean") return { label: "纯净", cls: "border-emerald-500/30 bg-emerald-500/12 text-emerald-300" };
  if (status === "challenge") return { label: "出盾", cls: "border-amber-500/35 bg-amber-500/12 text-amber-300" };
  if (status === "blocked") return { label: "受限", cls: "border-rose-500/35 bg-rose-500/12 text-rose-300" };
  return { label: "未测", cls: "border-white/10 bg-white/5 text-zinc-400" };
};

const severityCls = (sev: string) =>
  sev === "P0"
    ? "border-rose-500/35 bg-rose-500/12 text-rose-300"
    : sev === "P1"
      ? "border-amber-500/35 bg-amber-500/12 text-amber-300"
      : sev === "P2"
        ? "border-sky-500/30 bg-sky-500/12 text-sky-300"
        : "border-emerald-500/30 bg-emerald-500/12 text-emerald-300";

const port25BadgeMeta = (status?: string | null) => {
  if (status === "open") {
    return {
      label: "发信端口未关",
      cls: "border-amber-500/35 bg-amber-500/12 text-amber-300 hover:bg-amber-500/20",
      dotCls: "bg-amber-400",
      heading: "邮件发信端口（SMTP 25）未关闭",
      detail:
        "服务器当前允许经 25 端口直接对外发邮件。若被误用发送垃圾邮件，容易连带 IP 进入反垃圾黑名单；独享节点可观察，或在防火墙禁 25 出站（不影响代理与正常收发邮件）。",
      note: "不扣纯净分 · 预防性提示",
    };
  }
  if (status === "blocked") {
    return {
      label: "发信探测不通",
      cls: "border-white/10 bg-white/6 text-zinc-400 hover:bg-white/10",
      dotCls: "bg-zinc-400",
      heading: "邮件发信端口（SMTP 25）探测不可达",
      detail:
        "未能连通探测目标的 25 端口；可能被过滤，也可能是目标或链路不可达。",
      note: "无法确认防火墙配置",
    };
  }
  return {
    label: "发信端口未测",
    cls: "border-white/10 bg-white/5 text-zinc-400 hover:bg-white/10",
    dotCls: "bg-zinc-400",
    heading: "邮件发信端口（SMTP 25）暂未探测",
    detail:
      "仅在 SSH 出口实测时检测服务器是否关闭 25 端口直连发信；关闭该端口可降低 IP 因垃圾邮件进入黑名单的风险。",
    note: null,
  };
};

const formatShortDate = (ts: number) => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const IpCareTab: React.FC<IpCareTabProps> = ({
  node,
  state,
  intelKeysStatus,
  isRunning,
  onRunCheck,
  onOpenSettings,
  onToast,
}) => {
  const [copiedPrompt, flashCopiedPrompt] = useTransientFlag(2000);
  const [copiedAppeal, flashCopiedAppeal] = useTransientFlag();
  const [port25Hovered, setPort25Hovered] = useState(false);
  const [port25Pinned, setPort25Pinned] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const appealSectionRef = useRef<HTMLDivElement | null>(null);
  const port25WrapRef = useRef<HTMLDivElement | null>(null);

  const port25HelpId = useId();
  const port25PopoverOpen = port25Hovered || port25Pinned;

  useEffect(() => {
    if (!port25PopoverOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (port25WrapRef.current && !port25WrapRef.current.contains(ev.target as Node)) {
        setPort25Pinned(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setPort25Pinned(false);
        setPort25Hovered(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [port25PopoverOpen]);

  const report = state?.latest ?? null;
  const history = state?.history ?? [];
  const port25Meta = port25BadgeMeta(report?.port25Outbound);

  useEffect(() => {
    if (!report?.checkedAt) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [report?.checkedAt]);

  const checkedTime = formatCheckedAt(report?.checkedAt, new Date(nowTick));
  const riskBadge = riskBadgeMeta(report);
  const score = ipCareScore(report);
  const geoVerified = report && report.geoChecks.filter((g) => g.ok && g.countryCode).length >= 2;
  const isp = ispHeadline(report);
  const google = googleHeadline(report?.googleRadar.status);
  const targetIp = report?.ip || node.host;
  const encodedIp = encodeURIComponent(targetIp);

  const recentHistory = useMemo(() => history.slice(-30), [history]);
  const trendSeries = useMemo(
    () => recentHistory.map((pt) => ({ ts: pt.checkedAtMs, primary: pt.score })),
    [recentHistory]
  );
  const avgScore = useMemo(
    () =>
      recentHistory.length > 0
        ? Math.round(recentHistory.reduce((acc, item) => acc + item.score, 0) / recentHistory.length)
        : null,
    [recentHistory]
  );
  const abnormalFindings = useMemo(
    () => (report ? report.findings.filter((f) => f.severity !== "OK") : []),
    [report]
  );
  const showAlertBanner = Boolean(
    report && (report.driftAlerts.length > 0 || report.googleRadar.status === "cn_locked" || report.dnsblListed > 0)
  );
  const proxyFlags = report
    ? [
        { label: report.isProxy == null ? "代理未知" : report.isProxy ? "Proxy" : "非代理", warn: Boolean(report.isProxy) },
        { label: report.isVpn == null ? "VPN 未知" : report.isVpn ? "VPN" : "非 VPN", warn: Boolean(report.isVpn) },
        { label: report.isTor == null ? "Tor 未知" : report.isTor ? "Tor" : "非 Tor", warn: Boolean(report.isTor) },
      ]
    : [];
  const geoTooltip = report?.geoChecks.length
    ? report.geoChecks.map((g) => `${g.provider}: ${g.ok ? `${g.countryCode ?? "--"} ${g.city ?? ""}`.trim() : "失败"}`).join("\n")
    : undefined;
  const dnsblTooltip = report?.dnsblItems.length
    ? report.dnsblItems
        .map((d) => `${d.label}: ${d.listed ? `命中 (${d.returnCode ?? "listed"})` : d.error ? `异常 (${d.error})` : "正常"}`)
        .join("\n")
    : undefined;

  const handleOpenExternal = async (url: string, label: string) => {
    try {
      if (isTauriRuntime()) await openUrl(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch {
      onToast(`无法打开 ${label}，请检查默认浏览器设置`);
    }
  };

  const copyWithFeedback = async (text: string, okMsg: string, flash: () => void) => {
    if (!(await copyText(text))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    flash();
    onToast(okMsg);
  };

  const appealLinks: Array<{ label: string; url: string; title?: string }> = [
    { label: "Google 位置纠偏表单", url: "https://support.google.com/websearch/workflow/9308722" },
    { label: "Scamalytics 图谱", url: `https://scamalytics.com/ip/${encodedIp}` },
    {
      label: "Spamhaus 核查",
      url: `https://check.spamhaus.org/listed/?searchterm=${encodedIp}`,
      title: "Spamhaus 限制公共 DoH 解析器，点击直达官网核查",
    },
    { label: "AbuseIPDB 记录", url: `https://www.abuseipdb.com/check/${encodedIp}` },
  ];

  return (
    <div className="space-y-3.5">
      {/* Row 1: Hero Card */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div className="flex min-w-0 items-center gap-4">
          <GaugeRing value={score} label="IP 纯净分" size={84} invertColor />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15.5px] font-semibold tracking-tight text-zinc-100">IP 养护雷达</h3>
              <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${riskBadge.cls}`}>
                {riskBadge.label}
              </span>
              <span className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-black/30 px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
                {targetIp}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {checkedTime ? (
                <span
                  title={`检测时间：${checkedTime.full}`}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-black/30 px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300"
                >
                  <Clock className="h-3 w-3 text-zinc-400" />
                  {checkedTime.label} · {checkedTime.relative}
                </span>
              ) : (
                <span className="text-[12px] text-zinc-400">
                  公网属性 · Google 地区判定 · 5 大黑名单 · AI 服务可用性
                </span>
              )}
              {report && (
                <span
                  title={`探测模式：${report.probeMode}`}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-0.5 text-[11px] text-sky-300"
                >
                  <Radar className="h-3 w-3" />
                  {probeModeLabel(report.probeMode)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            onClick={() =>
              copyWithFeedback(
                buildIpCarePrompt(node, report),
                "已复制脱敏 IP 养护诊断包，可直接发给 AI",
                flashCopiedPrompt
              )
            }
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-3.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-white/12"
          >
            {copiedPrompt ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <AiMark className="text-sky-400" />}
            {copiedPrompt ? "已复制" : "复制诊断包"}
          </button>
          <button
            onClick={onRunCheck}
            disabled={isRunning}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-4 py-2 text-[12px] font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRunning ? "animate-spin" : ""}`} />
            {isRunning ? "体检中..." : report ? "再次体检" : "开始体检"}
          </button>
        </div>
      </div>

      {/* Drift / High-Risk Alert Banner */}
      {showAlertBanner && report && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-[12px]">
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0 space-y-0.5">
              <div className="font-semibold text-rose-200">
                {report.googleRadar.status === "cn_locked"
                  ? "检测到 Google / YouTube 地区判定为 CN"
                  : report.dnsblListed > 0
                    ? `检测到命中 ${report.dnsblListed} 项 DNSBL 黑名单`
                    : "检测到 IP 纯净度或区域漂移预警"}
              </div>
              <div
                className="truncate text-[11.5px] text-rose-200/85"
                title={report.driftAlerts.length > 0 ? report.driftAlerts.join("\n") : report.googleRadar.summary}
              >
                {report.driftAlerts.length > 0 ? report.driftAlerts.join(" · ") : report.googleRadar.summary}
              </div>
            </div>
          </div>
          <button
            onClick={() => appealSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })}
            className="shrink-0 whitespace-nowrap rounded-lg border border-rose-400/35 bg-rose-500/15 px-3 py-1.5 text-[11.5px] font-medium text-rose-200 transition hover:bg-rose-500/25"
          >
            前往官方纠偏
          </button>
        </div>
      )}

      {report?.error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[12px] text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div className="min-w-0 truncate" title={report.error}>
            部分探测项未完整返回：{report.error}
          </div>
        </div>
      )}

      {/* Row 2: 3 Symmetric Core Metric Cards */}
      <div className="grid grid-cols-3 gap-3.5">
        <div className="glass-card glass-card-hover flex flex-col justify-between rounded-2xl p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
              <Server className="h-3.5 w-3.5 text-emerald-400" />
              物理属性
            </span>
            <span
              title={geoTooltip}
              className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                !geoVerified
                  ? "border-white/10 bg-white/5 text-zinc-400"
                  : report.geoConsistent
                    ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                    : "border-amber-500/35 bg-amber-500/12 text-amber-300"
              }`}
            >
              {!geoVerified ? "未核验" : report.geoConsistent ? "多源一致" : "Geo 存在分歧"}
            </span>
          </div>
          <div className="my-2.5">
            <div className={`text-[21px] font-semibold tracking-tight ${isp.cls}`}>{isp.label}</div>
            <div
              className="mt-1 truncate font-mono-num text-[11.5px] text-zinc-300"
              title={report ? `${report.asn ?? "--"} · ${report.org ?? "--"}` : undefined}
            >
              {report ? `${report.asn ?? "--"} · ${report.org ?? "未知运营商"}` : "点击右上角开始体检"}
            </div>
            <div
              className="mt-0.5 truncate font-mono-num text-[11px] text-zinc-400"
              title={report ? [report.countryCode, report.city].filter(Boolean).join(" · ") || undefined : undefined}
            >
              {report ? [report.countryCode, report.city].filter(Boolean).join(" · ") || "--" : "--"}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-white/6 pt-2.5 text-[11px]">
            {proxyFlags.length > 0 ? (
              proxyFlags.map((flag) => (
                <span
                  key={flag.label}
                  className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                    flag.warn ? "border-rose-500/35 bg-rose-500/12 text-rose-300" : "border-white/8 bg-black/25 text-zinc-400"
                  }`}
                >
                  {flag.label}
                </span>
              ))
            ) : (
              <span className="text-zinc-500">--</span>
            )}
          </div>
        </div>

        <div className="glass-card glass-card-hover flex flex-col justify-between rounded-2xl p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
              <Globe className="h-3.5 w-3.5 text-sky-400" />
              Google 地区判定
            </span>
            <span className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-black/25 px-2 py-0.5 font-mono-num text-[10.5px] text-zinc-400">
              期望 {report?.expectedCountry ?? "--"}
            </span>
          </div>
          <div className="my-2.5">
            <div className={`text-[21px] font-semibold tracking-tight ${google.cls}`}>{google.label}</div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {[
                { label: "Jump", gl: report?.googleRadar.googleJumpGl },
                { label: "YT Prem", gl: report?.googleRadar.youtubePremiumGl },
                { label: "YT Music", gl: report?.googleRadar.youtubeMusicGl },
              ].map((pill) => {
                const isCn = pill.gl?.toUpperCase() === "CN";
                const mismatch =
                  Boolean(pill.gl && report?.expectedCountry) &&
                  pill.gl?.toUpperCase() !== report?.expectedCountry?.toUpperCase();
                const isJumpDirect = pill.label === "Jump" && pill.gl == null && report?.googleRadar.status === "ok";
                return (
                  <span
                    key={pill.label}
                    title={isJumpDirect ? "Google HTTP 200 直达，未重定向至其他国家域" : undefined}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-0.5 font-mono-num text-[10.5px] font-medium ${
                      isCn
                        ? "border-rose-500/35 bg-rose-500/12 text-rose-300"
                        : mismatch
                          ? "border-amber-500/35 bg-amber-500/12 text-amber-300"
                          : "border-white/10 bg-black/25 text-zinc-200"
                    }`}
                  >
                    <span className="text-zinc-400">{pill.label}</span>
                    <span>{isJumpDirect ? "直达" : (pill.gl ?? "--")}</span>
                  </span>
                );
              })}
            </div>
          </div>
          <div className="truncate border-t border-white/6 pt-2.5 text-[11px] text-zinc-400" title={report?.googleRadar.summary}>
            {report?.googleRadar.summary || "支持 SSH / 代理出口直测三核区域"}
          </div>
        </div>

        <div className="glass-card glass-card-hover flex flex-col justify-between rounded-2xl p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-400">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
              风险库与黑名单
            </span>
            <div
              ref={port25WrapRef}
              className="relative shrink-0"
              onMouseEnter={() => setPort25Hovered(true)}
              onMouseLeave={() => setPort25Hovered(false)}
            >
              <button
                type="button"
                aria-expanded={port25PopoverOpen}
                aria-controls={port25HelpId}
                aria-label={`${port25Meta.heading}：点击查看说明`}
                onClick={() => setPort25Pinned((v) => !v)}
                className={`inline-flex shrink-0 cursor-help items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition ${port25Meta.cls}`}
              >
                <span>{port25Meta.label}</span>
                <HelpCircle className="h-3 w-3 shrink-0 opacity-75" />
              </button>
                <div id={port25HelpId} hidden={!port25PopoverOpen} className="absolute right-0 top-full z-30 pt-2">
                  <div
                    role="tooltip"
                    style={{
                      background: "var(--tooltip-bg)",
                      borderColor: "var(--tooltip-border)",
                    }}
                    className="w-[272px] rounded-xl border p-3 text-left shadow-xl backdrop-blur-md"
                  >
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-100">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${port25Meta.dotCls}`} />
                      <span>{port25Meta.heading}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-300">
                      {port25Meta.detail}
                    </p>
                    {port25Meta.note && (
                      <div className="mt-2 inline-flex items-center rounded-md border border-white/10 bg-white/6 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                        {port25Meta.note}
                      </div>
                    )}
                  </div>
                </div>
            </div>
          </div>
          <div className="my-2.5" title={dnsblTooltip}>
            <div className={`font-mono-num text-[21px] font-semibold tracking-tight ${!report?.dnsblChecked ? "text-zinc-400" : report.dnsblListed > 0 ? "text-rose-300" : "text-emerald-300"}`}>
              {!report || !report.dnsblChecked ? "黑名单未核验" : report.dnsblListed > 0 ? `命中 ${report.dnsblListed} 项` : `黑名单 0/${report.dnsblChecked}`}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-num text-[11px] text-zinc-300">
              <span className="shrink-0 whitespace-nowrap">
                风险分 {report?.ipapiAbuserScore != null ? `${Math.round(report.ipapiAbuserScore * 100)}%` : "--"}
              </span>
              <span className="shrink-0 whitespace-nowrap">
                AbuseIPDB {report?.abuseipdbScore != null ? `${report.abuseipdbScore}%` : intelKeysStatus.abuseipdbConfigured ? "--" : "未配"}
              </span>
              <span className="shrink-0 whitespace-nowrap">
                IPQS {report?.ipqsScore != null ? report.ipqsScore : intelKeysStatus.ipqsConfigured ? "--" : "未配"}
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-white/6 pt-2.5 text-[11px] text-zinc-400">
            <span className="truncate">
              {intelKeysStatus.abuseipdbConfigured && intelKeysStatus.ipqsConfigured ? "三源威胁情报均已启用" : "免 Key 可用 · 可选补充深度分"}
            </span>
            {(!intelKeysStatus.abuseipdbConfigured || !intelKeysStatus.ipqsConfigured) && (
              <button
                onClick={onOpenSettings}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-white/10 bg-white/6 px-2 py-0.5 text-[10.5px] font-medium text-zinc-200 transition hover:bg-white/12"
              >
                <KeyRound className="h-3 w-3 text-sky-400" />
                配置 Key
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: AI Risk Matrix (6) + 30-Day Trend (6) */}
      <div className="grid grid-cols-12 gap-3.5">
        <div className="glass-card glass-card-hover col-span-6 flex flex-col justify-between rounded-2xl p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
              <Sparkles className="h-4 w-4 text-sky-400" />
              AI 服务可用性
            </span>
            <span className="shrink-0 whitespace-nowrap font-mono-num text-[11px] text-zinc-400">
              {report?.aiRisks.some((a) => a.status !== "unavailable") ? `${report.aiRisks.filter((a) => a.status === "clean").length}/${report.aiRisks.length} 纯净` : "未测"}
            </span>
          </div>
          {report && report.aiRisks.length > 0 ? (
            <div className="space-y-2">
              {report.aiRisks.map((item) => {
                const badge = aiStatusMeta(item.status);
                return (
                  <div
                    key={item.key}
                    title={item.detail}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/7 bg-black/25 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AiBrandIcon brand={item.key} className="h-[18px] w-[18px] shrink-0" />
                      <span className="truncate text-[12.5px] font-medium text-zinc-100">{item.name}</span>
                    </div>
                    <span className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-white/6 bg-black/25 py-8 text-[12px] text-zinc-400">
              运行体检后展示 Claude / ChatGPT / Gemini 可用性
            </div>
          )}
        </div>

        <div className="glass-card glass-card-hover col-span-6 flex flex-col justify-between rounded-2xl p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
              <TrendingUp className="h-4 w-4 text-emerald-400" />
              纯净度趋势（近 30 次）
            </span>
            <div className="flex shrink-0 items-center gap-2 font-mono-num text-[11px] text-zinc-400">
              <span className="whitespace-nowrap">均分 {avgScore != null ? avgScore : "--"}</span>
              <span className="whitespace-nowrap">· 累计 {recentHistory.length} 次</span>
            </div>
          </div>
          {trendSeries.length >= 2 ? (
            <div className="my-1">
              <SparklineChart
                data={trendSeries}
                height={138}
                primaryColor="#10b981"
                primaryLabel="纯净分"
                formatValue={(v) => `${Math.round(v)} 分`}
                formatTime={formatShortDate}
                compact
              />
            </div>
          ) : trendSeries.length === 1 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-white/6 bg-black/25 py-8 text-center">
              <div className="font-mono-num text-[22px] font-semibold text-emerald-300">{trendSeries[0].primary} 分</div>
              <div className="mt-1 text-[11.5px] text-zinc-400">已记录首条基线，第 2 次体检后自动绘制趋势曲线</div>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-xl border border-white/6 bg-black/25 py-8 text-[12px] text-zinc-400">
              尚无历史记录，开启每日静默巡检可自动追踪 IP 漂移
            </div>
          )}
        </div>
      </div>

      {/* Row 4: Findings & Official Compliance Appeal Links */}
      <div ref={appealSectionRef} className="glass-card rounded-2xl p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            异常发现与官方合规纠偏
          </span>
          <button
            onClick={() =>
              copyWithFeedback(
                buildIpCareAppealSummary(node, report),
                "已复制纠偏申诉信息，可直接粘贴到官方表单或工单",
                flashCopiedAppeal
              )
            }
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/10 bg-white/6 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/12"
          >
            {copiedAppeal ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5 text-sky-400" />}
            {copiedAppeal ? "已复制申诉信息" : "复制申诉信息"}
          </button>
        </div>

        {abnormalFindings.length > 0 ? (
          <div className="mb-3.5 space-y-2">
            {abnormalFindings.map((item) => (
              <div
                key={`${item.code}-${item.title}`}
                title={`${item.evidence}\n建议：${item.action}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/7 bg-black/25 px-3.5 py-2.5 text-[12px]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono-num text-[10.5px] font-semibold ${severityCls(item.severity)}`}>
                    {item.severity}
                  </span>
                  <span className="truncate font-medium text-zinc-100" title={item.title}>{item.title}</span>
                </div>
                <span className="truncate text-[11.5px] text-zinc-400" title={item.action}>{item.action}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="mb-3.5 flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 text-[12px] text-zinc-300">
            {score === null ? <Radar className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
            <span>
              {!report ? "执行首次 IP 体检后将在此列出异常发现与修复建议" : score === null ? "检测证据不足，无法判断风险" : "本次报告未列出异常项"}
            </span>
          </div>
        )}

        <div className="grid grid-cols-4 gap-2.5">
          {appealLinks.map((link) => (
            <button
              key={link.label}
              title={link.title}
              onClick={() => handleOpenExternal(link.url, link.label)}
              className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-black/25 px-3 py-2 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/10"
            >
              <span className="truncate">{link.label}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
