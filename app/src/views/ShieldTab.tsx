import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Globe2, Layers, Network, RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import { CardHeader, PillButton, TONE_TEXT, type Tone } from "../components/ui/Primitives";
import { useVisibleInterval } from "../hooks/useVisibleInterval";
import { formatCheckedAt, formatSpeedInline } from "../lib/format";
import { leakNeedsCheck, leakSummary } from "../lib/leak";
import { api, isTauriRuntime } from "../lib/tauri";
import type { LeakCheckResult, LocalShieldStatus } from "../types/telemetry";

let leakInFlight = false;
const leakListeners = new Set<() => void>();
const setLeakInFlight = (next: boolean) => {
  leakInFlight = next;
  for (const fn of leakListeners) fn();
};

interface ShieldTabProps {
  shield: LocalShieldStatus | null;
  leakResult: LeakCheckResult | null;
  nodeHost: string | null;
  onOpenConfig?: () => void;
}

const Reading: React.FC<{ label: string; icon: React.ReactNode; text: string; detail: string; tone: Tone }> = ({ label, icon, text, detail, tone }) => (
  <section className="glass-card flex min-w-0 flex-col gap-2 rounded-2xl p-5">
    <h2 className="flex items-center gap-2 text-[13px] font-medium text-zinc-300">
      {icon}
      {label}
    </h2>
    <div className={`truncate font-mono-num text-[20px] font-semibold ${TONE_TEXT[tone]}`}>{text}</div>
    <div className="truncate text-[12px] text-zinc-400" title={detail}>
      {detail}
    </div>
  </section>
);

const enabled = (flag: boolean | null | undefined) => (flag == null ? "未读取" : flag ? "已开启" : "已关闭");

export const ShieldTab: React.FC<ShieldTabProps> = ({ shield, leakResult, nodeHost, onOpenConfig }) => {
  const [checking, setChecking] = useState(() => leakInFlight);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const sync = () => setChecking(leakInFlight);
    leakListeners.add(sync);
    sync();
    return () => {
      leakListeners.delete(sync);
    };
  }, []);
  const check = useCallback(
    async (force = false) => {
      if (!isTauriRuntime() || leakInFlight || (!force && !leakNeedsCheck(leakResult, Date.now()))) return;
      setLeakInFlight(true);
      setFailed(false);
      try {
        await api.runLeakCheck();
      } catch {
        setFailed(true);
      } finally {
        setLeakInFlight(false);
      }
    },
    [leakResult],
  );
  useEffect(() => void check(), [check]);
  useVisibleInterval(() => void check(), 60_000);

  const connected = !!shield?.mihomoConnected;
  const device = connected ? shield : null;
  const direct = device?.mode?.toLowerCase() === "direct";
  const result = leakSummary(device, leakResult, nodeHost);
  const checked = formatCheckedAt(leakResult?.checkedAt);
  const total = (device?.proxyConnections ?? 0) + (device?.directConnections ?? 0);
  const pct = total ? Math.round(((device?.proxyConnections ?? 0) / total) * 100) : 0;
  const checks = [
    ["TUN 虚拟网卡", enabled(device?.tunEnabled)],
    ["TUN 协议栈", device?.tunEnabled ? device.tunStack || "未读取" : "—"],
    ["DNS 防泄露 (Fake-IP)", enabled(device?.fakeIpEnabled)],
    ["IPv6 防泄露", enabled(device?.ipv6Disabled)],
    ["QUIC 拦截", enabled(device?.quicBlocked)],
    ["TCP 并发建连", enabled(device?.tcpConcurrent)],
  ];
  const leak = result.ipv6Leak;
  const dnsLeak = result.dnsLeak;
  return (
    <div className="flex flex-col gap-4">
      <CardHeader
        title={direct ? "直连模式" : connected ? "本机代理运行中" : "本机代理未开启"}
        subtitle={failed ? "检测失败，请稍后重试" : checked ? `上次检测 · ${checked.label}` : undefined}
        accessory={
          isTauriRuntime() && (
            <PillButton
              disabled={checking}
              busy={checking}
              onClick={() => void check(true)}
              icon={<RefreshCw size={14} className={checking ? "animate-spin" : ""} />}
            >
              {checking ? "检测中" : "重新检测"}
            </PillButton>
          )
        }
      />

      <div className="grid grid-cols-3 gap-4">
        <Reading
          label="出口 IPv4"
          icon={<Globe2 size={16} />}
          tone="zinc"
          text={result.exitIpv4 || (checking ? "检测中…" : "未检测")}
          detail={result.matchesVps == null ? "目标网站看到的本机出口" : result.matchesVps ? "与所选 VPS 地址一致" : "与所选 VPS 地址不同"}
        />
        <Reading
          label="DNS 防泄露"
          icon={dnsLeak == null ? <Network size={16} /> : dnsLeak ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
          tone={direct || !connected || dnsLeak == null ? "zinc" : dnsLeak ? "rose" : "emerald"}
          text={direct || !connected ? "不适用" : dnsLeak == null ? (checking ? "检测中…" : "暂无法判断") : dnsLeak ? "检测到泄露" : "未发现泄露"}
          detail={
            direct || !connected
              ? "当前未通过代理线路"
              : result.dnsSummary
                ? result.dnsSummary
                : dnsLeak == null
                  ? "点击重新检测获取递归解析器结果"
                  : dnsLeak
                    ? "本地运营商 DNS 正在解析海外域名，请开启 DNS 防泄露"
                    : "海外域名由 Fake-IP 或加密海外 DNS 解析"
          }
        />
        <Reading
          label="IPv6 防泄露"
          icon={leak == null ? <ShieldQuestion size={16} /> : leak ? <ShieldAlert size={16} /> : <ShieldCheck size={16} />}
          tone={direct || !connected || leak == null ? "zinc" : leak ? "rose" : "emerald"}
          text={direct || !connected ? "不适用" : leak == null ? (checking ? "检测中…" : "暂无法判断") : leak ? "检测到泄露" : "未发现泄露"}
          detail={
            direct || !connected
              ? "当前未通过代理线路"
              : leak == null
                ? "尚未获得有效的 IPv6 结果"
                : leak
                  ? "检测到绕过代理的 IPv6 出口"
                  : "本次检测未发现绕行的 IPv6 出口"
          }
        />
      </div>

      {device && (
        <section className="glass-card flex flex-col gap-3 rounded-2xl px-5 py-4">
          <header className="flex items-center gap-2 text-[13px] font-medium">
            <Layers size={16} />
            活动连接 · {device.activeConnections}
            <span className="ml-auto font-mono-num text-[12px] text-zinc-400">
              ↓ {formatSpeedInline(device.localDownBps)} · ↑ {formatSpeedInline(device.localUpBps)}
            </span>
          </header>
          <div className="flex h-[6px] overflow-hidden rounded-full bg-track">
            <div className="bg-emerald-500" style={{ width: `${pct}%` }} />
            <div className="bg-sky-500" style={{ width: `${total ? 100 - pct : 0}%` }} />
          </div>
          <div className="flex gap-2 font-mono-num text-[12px]">
            <span className="text-emerald-300">代理 {device.proxyConnections}</span>
            <span className="ml-auto text-sky-300">直连 {device.directConnections}</span>
          </div>
        </section>
      )}

      <section className="glass-card flex flex-col gap-2 rounded-2xl px-5 py-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold">内核防泄露策略</h2>
          {onOpenConfig && (
            <button
              type="button"
              onClick={onOpenConfig}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-sky-400 transition hover:opacity-80"
            >
              配置防泄露与 Fake-IP 白名单
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-6">
          {checks.map(([key, text]) => (
            <div key={key} className="flex h-11 min-w-0 items-center gap-2 border-t border-hairline text-[13px]">
              <dt className="shrink-0 text-zinc-400">{key}</dt>
              <dd className="ml-auto truncate font-medium">{text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
};
