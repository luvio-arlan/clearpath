import React from "react";
import { Server, Sparkles, Waypoints } from "lucide-react";

interface WelcomeCardProps {
  onImport: () => void;
  onAddHost: () => void;
}

/** First run with nothing configured: two honest ways in, the demo stays visible underneath. */
export const WelcomeCard: React.FC<WelcomeCardProps> = ({ onImport, onAddHost }) => (
  <section className="glass-card mb-3 flex items-center gap-3.5 rounded-2xl px-4 py-3.5">
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sky-500/14 text-sky-300">
      <Sparkles className="h-5 w-5" />
    </span>
    <div className="min-w-0 flex-1">
      <div className="truncate text-[14px] font-semibold tracking-tight text-zinc-100">从这里开始 · 当前为演示数据</div>
      <div className="truncate text-[12px] text-zinc-400">导入你自己的订阅即可一键接管全部流量；有自建主机也可接入监控</div>
    </div>
    <button
      type="button"
      onClick={onAddHost}
      className="lg-glass-pill inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 text-[12.5px] font-medium text-zinc-200"
    >
      <Server className="h-3.5 w-3.5 text-zinc-400" />
      接入主机
    </button>
    <button
      type="button"
      onClick={onImport}
      className="lg-cta inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 text-[12.5px] font-medium"
    >
      <Waypoints className="h-3.5 w-3.5" />
      导入订阅
    </button>
  </section>
);
