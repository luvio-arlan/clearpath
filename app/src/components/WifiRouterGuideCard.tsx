import React from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, Router } from "lucide-react";
import type { LocalWifiReport } from "../types/telemetry";
import { isTauriRuntime } from "../lib/tauri";
import { AiMark } from "./AiBrandIcon";

interface WifiRouterGuideCardProps {
  report: LocalWifiReport;
  onCopyAiPrompt: () => void;
  onToast: (msg: string) => void;
}

function getBrandPath(brand: string | null | undefined): string {
  const b = (brand ?? "").toLowerCase();
  if (b.includes("tenda") || b.includes("腾达")) return "高级设置 → 无线设置 → 信道与频宽 / OFDMA";
  if (b.includes("xiaomi") || b.includes("小米") || b.includes("redmi"))
    return "常用设置 → Wi-Fi 设置（5G 信道/频宽，关闭双频合一）";
  if (b.includes("tp-link") || b.includes("水星")) return "路由设置 → 无线设置 (5G) / 高级功能 → OFDMA";
  if (b.includes("asus") || b.includes("merlin") || b.includes("华硕"))
    return "无线网络 → 一般设置 (5GHz) / 专业设置";
  if (b.includes("openwrt") || b.includes("luci")) return "网络 → 无线 (5GHz) → 高级设置";
  return "无线设置 → 5GHz 信道与频宽 / 开启 OFDMA";
}

function parseRecTarget(rec?: string | null) {
  const channel = rec?.match(/\d+/)?.[0];
  const width = rec?.match(/(\d+)\s*MHz/i)?.[1];
  return channel ? { channel: `CH ${channel}`, width: width ? `${width} MHz` : "未测" } : null;
}

export const WifiRouterGuideCard: React.FC<WifiRouterGuideCardProps> = ({
  report,
  onCopyAiPrompt,
  onToast,
}) => {
  const adminUrl = report.routerAdminUrl ?? (report.gatewayIp ? `http://${report.gatewayIp}` : null);
  const advice = parseRecTarget(report.recommendedChannel);
  const menuPath = getBrandPath(report.routerBrand);

  const handleOpenAdmin = async () => {
    if (!adminUrl) {
      onToast("未检测到路由器网关地址");
      return;
    }
    try {
      if (isTauriRuntime()) await openUrl(adminUrl);
      else window.open(adminUrl, "_blank", "noopener,noreferrer");
      onToast(`已打开路由器后台：${adminUrl}`);
    } catch {
      onToast(`请手动访问 ${adminUrl}`);
    }
  };

  return (
    <div className="glass-card glass-card-hover flex h-full flex-col justify-between rounded-2xl p-4">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
            <Router className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>路由器推荐配置</span>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-full border border-white/10 bg-white/6 px-2.5 py-0.5 font-mono-num text-[11px] text-zinc-300">
            {report.routerBrand ?? report.gatewayIp ?? "局域网路由"}
          </span>
        </div>

        {advice ? <>
        <div className="mt-3 grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-white/7 bg-black/25 p-3">
            <div className="text-[11px] text-zinc-500">5G 信道</div>
            <div className="mt-1 font-mono-num text-[15px] font-semibold text-emerald-300">
              {advice.channel}
            </div>
          </div>
          <div className="rounded-xl border border-white/7 bg-black/25 p-3">
            <div className="text-[11px] text-zinc-500">目标频宽</div>
            <div className="mt-1 font-mono-num text-[15px] font-semibold text-sky-300">
              {advice.width}
            </div>
          </div>
          <div className="rounded-xl border border-white/7 bg-black/25 p-3">
            <div className="text-[11px] text-zinc-500">无线加速</div>
            <div className="mt-1 font-mono-num text-[15px] font-semibold text-zinc-100">
              OFDMA
            </div>
          </div>
        </div>

        <div
          className="mt-3 truncate rounded-xl border border-white/6 bg-black/25 px-3 py-2 text-[12px] text-zinc-300"
          title={`${menuPath}（仅调无线参数，不改 WAN/密码/不重启，AI 出口 IP 不变）`}
        >
          {menuPath}
        </div>
        </> : <p className="mt-3 text-[12px] text-zinc-400">暂无信道建议</p>}
      </div>

      <div className="mt-3.5 flex items-center gap-2">
        {adminUrl && (
          <button
            onClick={handleOpenAdmin}
            className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500/18 px-3 py-2 text-[12px] font-medium text-emerald-200 transition hover:bg-emerald-500/28"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            打开后台
          </button>
        )}
        <button
          onClick={onCopyAiPrompt}
          className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-white/12"
          title="复制含路由器品牌、信道基线与安全红线的诊断包，粘贴给 AI 自动代调"
        >
          <AiMark className="text-sky-400" />
          让 AI 代调
        </button>
      </div>
    </div>
  );
};
