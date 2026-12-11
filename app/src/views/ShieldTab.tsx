import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Globe2, HelpCircle, Layers, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { LeakCheckResult, LocalShieldStatus } from "../types/telemetry";
import { formatSpeedInline } from "../lib/format";
import { api, isTauriRuntime } from "../lib/tauri";
import { leakNeedsCheck } from "../lib/leak";
import { useVisibleInterval } from "../hooks/useVisibleInterval";

let leakInFlight = false;

interface ShieldTabProps {
  shield: LocalShieldStatus | null;
  leakResult: LeakCheckResult | null;
  nodeHost: string;
}

export const ShieldTab: React.FC<ShieldTabProps> = ({ shield, leakResult, nodeHost }) => {
  const [checking, setChecking] = useState(false);
  const autoCheck = useCallback(() => {
    if (!isTauriRuntime() || leakInFlight || !leakNeedsCheck(leakResult, Date.now())) return;
    leakInFlight = true;
    setChecking(true);
    // 结果经 cockpit://leak-updated 回到 useTelemetry，这里只负责触发。
    api.runLeakCheck().catch(() => {}).finally(() => {
      leakInFlight = false;
      setChecking(false);
    });
  }, [leakResult]);
  useEffect(autoCheck, [autoCheck]);
  useVisibleInterval(autoCheck, 60_000);
  const exitIpv4 = leakResult?.exitIpv4 ?? shield?.exitIpv4;
  const ipv6Leak = leakResult ? leakResult.ipv6Leak : shield?.ipv6Leak;
  const matchesVps = leakResult?.matchesVpsIp ?? shield?.matchesVpsIp ?? (exitIpv4 ? exitIpv4 === nodeHost : null);
  const totalConns = (shield?.proxyConnections ?? 0) + (shield?.directConnections ?? 0);
  const proxyPct = totalConns > 0 ? Math.round(((shield?.proxyConnections ?? 0) / totalConns) * 100) : 0;
  const directPct = totalConns > 0 ? 100 - proxyPct : 0;

  const checks: Array<{
    title: string;
    state: boolean | null | undefined;
    detail: string;
  }> = [
    {
      title: "TUN 虚拟网卡",
      state: shield?.tunEnabled,
      detail: shield?.tunEnabled ? `已开启 (${shield.tunStack ?? "mixed"})` : "未开启",
    },
    {
      title: "TUN 协议栈",
      state: shield?.tunStack ? shield.tunStack.toLowerCase() === "mixed" : null,
      detail: shield?.tunStack ?? "未检测",
    },
    {
      title: "Fake-IP DNS",
      state: shield?.fakeIpEnabled,
      detail: shield?.fakeIpEnabled ? "已启用" : "未启用",
    },
    {
      title: "禁用 IPv6",
      state: shield?.ipv6Disabled,
      detail: shield?.ipv6Disabled ? "ipv6: false" : "未关闭",
    },
    {
      title: "拦截 QUIC",
      state: shield?.quicBlocked,
      detail: shield?.quicBlocked ? "REJECT UDP/443" : "未生效",
    },
    {
      title: "TCP 并发建连",
      state: shield?.tcpConcurrent,
      detail: shield?.tcpConcurrent ? "tcp-concurrent: true" : "未开启",
    },
  ];

  const isDirect = Boolean(shield?.mihomoConnected && shield.mode === "direct");

  return (
    <div className="space-y-4">
      {isDirect && (
        <div className="glass-card flex items-center gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-[12.5px] text-amber-300">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            当前内核处于<strong>全局直连模式（direct）</strong>：本机全部流量直接通过本地宽带出站，未经过代理节点。
          </span>
        </div>
      )}
      <div className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          本机防泄露盾
        </div>

        <div className="flex items-center gap-2.5 font-mono-num text-[12px]">
          <span
            className={`rounded-full border px-3 py-1 ${
              shield?.mihomoConnected
                ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-300"
                : "border-hairline bg-fill text-zinc-400"
            }`}
          >
            {shield?.mihomoConnected
              ? `● 已连接 (${shield.mihomoSource})`
              : "○ 未连接"}
          </span>
          <span className="rounded-full border border-hairline bg-fill px-3 py-1 text-zinc-200">
            ↓ {formatSpeedInline(shield?.localDownBps ?? 0)} · ↑ {formatSpeedInline(shield?.localUpBps ?? 0)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3.5">
        <div className="glass-card rounded-xl p-4" title="经代理访问公网时对端看到的出口 IPv4">
          <div className="flex items-center gap-2 text-[12px] text-zinc-400">
            <Globe2 className="h-4 w-4 text-sky-400" />
            出口 IPv4
          </div>
          <div className="mt-2 font-mono-num text-[18px] font-semibold text-zinc-100">
            {exitIpv4 || (checking ? "检测中…" : "未检测")}
          </div>
          {exitIpv4 && (
            <div className={`mt-1 text-[12px] ${matchesVps ? "text-emerald-300" : "text-amber-300"}`}>
              {matchesVps ? "与节点 IP 一致" : `节点 IP：${nodeHost}`}
            </div>
          )}
        </div>
        <div className="glass-card rounded-xl p-4" title="本机是否存在绕过代理的 IPv6 出口">
          <div className="flex items-center gap-2 text-[12px] text-zinc-400">
            {ipv6Leak ? (
              <ShieldAlert className="h-4 w-4 text-rose-400" />
            ) : ipv6Leak === false ? (
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
            ) : <HelpCircle className="h-4 w-4 text-zinc-400" />}
            IPv6 状态
          </div>
          <div
            className={`mt-2 text-[18px] font-semibold ${ipv6Leak ? "text-rose-300" : ipv6Leak === false ? "text-emerald-300" : "text-zinc-400"}`}
          >
            {ipv6Leak ? "检测到泄露" : ipv6Leak === false ? "已阻断" : checking ? "检测中…" : "未检测"}
          </div>
        </div>
      </div>

      <div className="glass-card rounded-2xl p-5">
        <div className="mb-2.5 flex items-center justify-between text-[12px]">
          <span className="flex items-center gap-2 font-medium text-zinc-200">
            <Layers className="h-4 w-4 text-sky-400" />
            活跃连接（{shield?.activeConnections ?? 0}）
          </span>
          <span className="font-mono-num text-zinc-400">
            代理 {shield?.proxyConnections ?? 0} ({proxyPct}%) · 直连 {shield?.directConnections ?? 0} ({directPct}%)
          </span>
        </div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-track">
          <div
            className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-500"
            style={{ width: `${proxyPct}%` }}
          />
          <div
            className="h-full bg-sky-500/70 transition-all duration-500"
            style={{ width: `${directPct}%` }}
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3.5">
        {checks.map((item) => (
          <div key={item.title} className="glass-card rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-medium text-zinc-100">{item.title}</div>
              {item.state === true ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : item.state === false ? (
                <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
              ) : (
                <HelpCircle className="h-4 w-4 shrink-0 text-zinc-500" />
              )}
            </div>
            <div className="mt-2 font-mono-num text-[11.5px] text-zinc-400">{item.detail}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
