import React from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Bot, ExternalLink, Router, ShieldCheck } from "lucide-react";
import type { LocalWifiReport } from "../types/telemetry";
import { isTauriRuntime } from "../lib/tauri";

interface WifiRouterGuideCardProps {
  report: LocalWifiReport;
  onCopyAiPrompt: () => void;
  onToast: (msg: string) => void;
}

function getBrandSteps(brand: string | null | undefined, recChannel: string | null | undefined): string[] {
  const target = recChannel ?? "52 (DFS · 160MHz) 或最干净 5GHz 信道";
  const b = (brand ?? "").toLowerCase();
  if (b.includes("tenda") || b.includes("腾达")) {
    return [
      `高级设置 → 无线设置 → 信道与频宽：5G 选 ${target}`,
      "高级设置 → 无线设置 → OFDMA：设为开启",
      "若开启双频合一且切换 DFS 信道，等待 60–90s 后点击「拉回 5GHz」",
    ];
  }
  if (b.includes("xiaomi") || b.includes("小米") || b.includes("redmi")) {
    return [
      `常用设置 → Wi-Fi 设置：5G 信道/频宽设为 ${target}`,
      "建议关闭「双频合一」彻底杜绝自动回落 2.4GHz",
      "高级设置 → QoS 智能限速：无需求请关闭以保留硬件 NAT",
    ];
  }
  if (b.includes("tp-link") || b.includes("水星")) {
    return [
      `路由设置 → 无线设置 → 5G 网络：锁定 ${target}`,
      "高级功能 → 开启 OFDMA / MU-MIMO，确认无单设备误限速",
      "若同频发现贴脸强信号，按光猫机身 WLAN 实体键关闭光猫 Wi-Fi",
    ];
  }
  if (b.includes("asus") || b.includes("merlin") || b.includes("华硕")) {
    return [
      `无线网络 → 一般设置 (5GHz)：锁定 ${target}`,
      "专业设置：开启 OFDMA、MU-MIMO 与波束成形",
      "若满载 RPM < 300，可在 QoS 开启 SQM CAKE（限速 90%–95%）",
    ];
  }
  if (b.includes("openwrt") || b.includes("luci")) {
    return [
      `网络 → 无线 (5GHz) → 高级设置：信道/频宽设为 ${target}`,
      "若满载存在缓冲膨胀，可启用 luci-app-sqm (CAKE + piece_of_cake)",
      "仅保存无线配置，勿修改 WAN/PPPoE 与 IPv6 设置",
    ];
  }
  return [
    `进入无线 5GHz 设置，将信道与频宽调整为 ${target}`,
    "开启 OFDMA / MU-MIMO；普通家用路由建议关闭传统软限速 QoS",
    "若发现同频贴脸强信号，请物理关闭运营商光猫自带 Wi-Fi",
  ];
}

export const WifiRouterGuideCard: React.FC<WifiRouterGuideCardProps> = ({
  report,
  onCopyAiPrompt,
  onToast,
}) => {
  const adminUrl = report.routerAdminUrl ?? (report.gatewayIp ? `http://${report.gatewayIp}` : null);
  const steps = getBrandSteps(report.routerBrand, report.recommendedChannel);

  const handleOpenAdmin = async () => {
    if (!adminUrl) {
      onToast("未检测到局域网路由器网关地址");
      return;
    }
    try {
      if (isTauriRuntime()) {
        await openUrl(adminUrl);
      } else {
        window.open(adminUrl, "_blank", "noopener,noreferrer");
      }
      onToast(`已在浏览器打开路由器后台：${adminUrl}`);
    } catch {
      onToast(`打开失败，请在浏览器手动访问 ${adminUrl}`);
    }
  };

  return (
    <div className="glass-card glass-card-hover rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
          <Router className="h-4 w-4 text-emerald-400" />
          路由器零风空调优助手
        </div>
        <span className="rounded-full border border-white/10 bg-white/6 px-2.5 py-0.5 font-mono-num text-[10.5px] text-zinc-300">
          {report.routerBrand ?? (report.gatewayIp ? `网关 ${report.gatewayIp}` : "家用路由器")}
        </span>
      </div>

      <div className="mt-3 space-y-1.5">
        {steps.map((text, idx) => (
          <div
            key={text}
            className="flex items-start gap-2 rounded-xl border border-white/6 bg-black/25 px-3 py-2 text-[11.5px] leading-relaxed text-zinc-300"
          >
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/18 font-mono-num text-[10px] font-semibold text-emerald-300">
              {idx + 1}
            </span>
            <span>{text}</span>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {adminUrl && (
          <button
            onClick={handleOpenAdmin}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500/18 px-3 py-2 text-[11.5px] font-medium text-emerald-200 transition hover:bg-emerald-500/28"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            打开路由器后台
          </button>
        )}
        <button
          onClick={onCopyAiPrompt}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/6 px-3 py-2 text-[11.5px] font-medium text-zinc-200 transition hover:bg-white/12"
        >
          <Bot className="h-3.5 w-3.5 text-sky-400" />
          让 AI 自动代调
        </button>
      </div>

      <div className="mt-2.5 flex items-center gap-1.5 text-[10.5px] text-zinc-500">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
        <span>安全红线：仅调无线信道/频宽/OFDMA，不改 WAN/密码/不重启，AI 出口 IP 100% 不变</span>
      </div>
    </div>
  );
};
