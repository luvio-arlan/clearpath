import React from "react";
import { ArrowDown, ArrowUp, ShieldAlert, ShieldCheck, ShieldOff } from "lucide-react";
import { RegionMark } from "../components/ui/RegionMark";
import { StatusBadge } from "../components/StatusBadge";
import { formatSpeedInline } from "../lib/format";
import { lineHeadline } from "../lib/lines";
import type { NodeConfig, TelemetrySnapshot } from "../types/telemetry";

interface TrayHoverCardProps {
  activeNode: NodeConfig;
  isDemo: boolean;
  snapshot: TelemetrySnapshot | null;
}

function rttToneClass(rttMs: number | null | undefined): string {
  if (rttMs == null) return "text-zinc-400";
  if (rttMs <= 160) return "text-emerald-400";
  if (rttMs <= 260) return "text-sky-400";
  if (rttMs <= 380) return "text-amber-400";
  return "text-rose-400";
}

export const TrayHoverCard: React.FC<TrayHoverCardProps> = ({
  activeNode,
  isDemo,
  snapshot,
}) => {
  const mihomoUp = Boolean(snapshot?.localShield.mihomoConnected);
  const downBps = mihomoUp
    ? snapshot?.localShield.localDownBps ?? 0
    : snapshot?.xui.netDownBps ?? 0;
  const upBps = mihomoUp
    ? snapshot?.localShield.localUpBps ?? 0
    : snapshot?.xui.netUpBps ?? 0;

  const shield = snapshot?.localShield;
  const live = snapshot?.subscription ?? null;
  const hostless = activeNode.id === "__demo__" && Boolean(live);
  const head = hostless && live ? lineHeadline(live) : null;
  const isDirect = Boolean(shield?.mihomoConnected && shield.mode === "direct");
  const badgeLabel = isDirect
    ? "直连模式"
    : hostless && live
      ? live.mihomoConnected ? `${snapshot?.healthScore ?? "--"}分` : "未开启"
      : isDemo ? `演示 ${snapshot?.healthScore ?? 98}` : `${snapshot?.healthScore ?? "--"}分`;
  const shieldOk = !isDirect && shield?.ipv6Leak === false && shield.tunEnabled === true;
  const shieldAlert =
    shield?.ipv6Leak === true || (shield?.ipv6Leak === false && shield.tunEnabled === false);

  return (
    <div className="flex h-full w-full flex-col gap-2 p-3 text-zinc-100">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {head ? <RegionMark cc={head.cc} /> : <RegionMark flag={activeNode.flag} />}
          <span className="truncate text-[13px] font-semibold tracking-tight text-zinc-100">
            {head?.title ?? activeNode.city}
          </span>
          {!head && activeNode.ispTag && (
            <span className="shrink-0 truncate rounded-md border border-hairline bg-fill px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
              {activeNode.ispTag}
            </span>
          )}
        </div>
        <span className="shrink-0 whitespace-nowrap">
          <StatusBadge
            status={isDirect ? "degraded" : hostless && live && !live.mihomoConnected ? "idle" : snapshot?.healthStatus ?? "demo"}
            label={badgeLabel}
          />
        </span>
      </div>

      <div className="grid grid-cols-[0.86fr_1.26fr_0.96fr] gap-1.5">
        <div className="lg-hover-tile rounded-xl px-2.5 py-2">
          <div className="text-[11px] text-zinc-400">延迟</div>
          <div
            className={`mt-0.5 font-mono-num text-[14px] font-semibold leading-tight ${rttToneClass(snapshot?.rttMs)}`}
          >
            {snapshot?.rttMs != null ? `${Math.round(snapshot.rttMs)}ms` : "离线"}
          </div>
          <div className="mt-0.5 truncate font-mono-num text-[11px] text-zinc-400">
            ±{Math.round(snapshot?.jitterMs ?? 0)}ms
          </div>
        </div>

        <div className="lg-hover-tile rounded-xl px-2.5 py-2">
          <div className="text-[11px] text-zinc-400">实时网速</div>
          <div className="mt-0.5 flex items-center gap-0.5 truncate font-mono-num text-[12.5px] font-semibold leading-tight text-zinc-100">
            <ArrowDown className="h-3 w-3 shrink-0 text-emerald-400" />
            <span className="truncate">{formatSpeedInline(downBps)}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-0.5 truncate font-mono-num text-[11px] text-zinc-400">
            <ArrowUp className="h-2.5 w-2.5 shrink-0 text-sky-400" />
            <span className="truncate">{formatSpeedInline(upBps)}</span>
          </div>
        </div>

        <div className="lg-hover-tile rounded-xl px-2.5 py-2">
          <div className="text-[11px] text-zinc-400">防泄露盾</div>
          <div className="mt-0.5 flex items-center gap-1 text-[12.5px] font-semibold leading-tight">
            {isDirect ? (
              <>
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="text-amber-300">直连中</span>
              </>
            ) : shieldOk ? (
              <>
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="text-emerald-300">安全</span>
              </>
            ) : shieldAlert ? (
              <>
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span className="text-rose-300">告警</span>
              </>
            ) : (
              <>
                <ShieldOff className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                <span className="text-zinc-400">待机</span>
              </>
            )}
          </div>
          <div className="mt-0.5 truncate font-mono-num text-[11px] text-zinc-400">
            {isDirect
              ? "未经过代理"
              : mihomoUp
                ? shield?.tunEnabled
                  ? `TUN ${shield.tunStack ?? "mixed"}`
                  : "本地代理"
                : "直连观测"}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-hairline pt-1.5 text-[11px] text-zinc-400">
        <span className="truncate font-medium text-zinc-300">Clearpath</span>
        <span className="shrink-0 whitespace-nowrap font-mono-num">左键面板 · 右键菜单</span>
      </div>
    </div>
  );
};
