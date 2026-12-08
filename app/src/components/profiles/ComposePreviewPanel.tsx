import React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Send,
} from "lucide-react";
import type { ComposedConfigResult, SubscriptionProfile } from "../../types/subscription";

interface ComposePreviewPanelProps {
  profiles: SubscriptionProfile[];
  composeProfileId: string;
  composed: ComposedConfigResult | null;
  composing: boolean;
  exporting: boolean;
  copiedYaml: boolean;
  mihomoConnected: boolean;
  lastSavedPath: string | null;
  onSelectProfile: (profileId: string) => void;
  onRecompose: () => void;
  onCopyYaml: () => void;
  onExport: (applyToMihomo: boolean) => void;
}

export const ComposePreviewPanel: React.FC<ComposePreviewPanelProps> = ({
  profiles,
  composeProfileId,
  composed,
  composing,
  exporting,
  copiedYaml,
  mihomoConnected,
  lastSavedPath,
  onSelectProfile,
  onRecompose,
  onCopyYaml,
  onExport,
}) => {
  const errorCount = composed?.issues.filter((i) => i.severity === "error").length ?? 0;

  return (
    <div className="space-y-4">
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex items-center gap-2 text-[12px] text-zinc-400">
            <span className="shrink-0">基础订阅</span>
            <select
              value={composeProfileId}
              onChange={(e) => onSelectProfile(e.target.value)}
              className="ui-field min-w-[200px] text-[12px]"
            >
              <option value="">仅生成自定义覆写模板（无节点）</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}（{p.nodeCount} 节点）
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={onRecompose}
            disabled={composing}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${composing ? "animate-spin" : ""}`} />
            重新合成
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyYaml}
            disabled={!composed}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-40"
          >
            {copiedYaml ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copiedYaml ? "已复制" : "复制 YAML"}
          </button>
          <button
            type="button"
            onClick={() => onExport(false)}
            disabled={!composed || exporting || errorCount > 0}
            className="lg-glass-pill inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            保存到本地
          </button>
          <button
            type="button"
            onClick={() => onExport(true)}
            disabled={!composed || exporting || errorCount > 0}
            title={
              mihomoConnected
                ? "保存配置并通过本地控制接口热加载到正在运行的 Mihomo"
                : "将尝试连接本机 Clash Verge / Mihomo 控制器并热加载配置"
            }
            className="lg-cta inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            {exporting ? "应用中..." : "保存并热加载 Mihomo"}
          </button>
        </div>
      </div>

      {composed && (
        <>
          <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
              {errorCount === 0 ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  配置校验通过
                </span>
              ) : (
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-medium text-rose-400">
                  <AlertTriangle className="h-4 w-4" />
                  发现 {errorCount} 项配置错误，请返回自定义配置修正
                </span>
              )}
              <span className="font-mono-num text-zinc-400">
                {composed.proxyCount} 节点 · {composed.ruleCount} 条规则
              </span>
            </div>
            {lastSavedPath && (
              <span
                className="max-w-[360px] select-text truncate font-mono-num text-[11px] text-zinc-400"
                title={lastSavedPath}
              >
                已保存：{lastSavedPath}
              </span>
            )}
          </div>

          {composed.issues.length > 0 && (
            <div className="space-y-1.5">
              {composed.issues.map((issue, idx) => (
                <div
                  key={`${issue.code}-${idx}`}
                  className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[12px] ${
                    issue.severity === "error"
                      ? "border-rose-500/25 bg-rose-500/10 text-rose-300"
                      : "border-amber-500/25 bg-amber-500/10 text-amber-300"
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{issue.message}</span>
                </div>
              ))}
            </div>
          )}

          <div className="glass-card overflow-hidden rounded-2xl">
            <pre className="max-h-[440px] select-text overflow-auto bg-well p-4 font-mono-num text-[11.5px] leading-relaxed text-zinc-200">
              {composed.yaml}
            </pre>
          </div>
        </>
      )}
    </div>
  );
};
