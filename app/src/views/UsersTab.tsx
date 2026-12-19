import type React from "react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Check, ChevronRight, Copy, Download, Eye, EyeOff, Loader2, QrCode, Share2, LockKeyhole, Smartphone, Users } from "lucide-react";
import type { ClientQuota, NodeConfig } from "../types/telemetry";
import { SegmentedControl } from "../components/ui/Controls";
import { QrModal } from "../components/QrModal";
import { RegionMark } from "../components/ui/RegionMark";
import { daysUntilReset, forecastCycleUsage, formatBytes } from "../lib/format";
import { copyText } from "../lib/clipboard";
import { cleanLabel } from "../lib/display";
import { clientTotalBytes, isClientLinkCurrent, maskSubscriptionUrl, summarizeQuota } from "../lib/quota";
import { api, isTauriRuntime } from "../lib/tauri";
import { useTransientFlag } from "../hooks/useTransientFlag";

interface UsersTabProps {
  demo: boolean;
  node: NodeConfig;
  clients: ClientQuota[];
  onOpenProfiles: () => void;
  onToast: (msg: string) => void;
}

type SubFormat = "universal" | "mihomo";

const FORMAT_META: Record<SubFormat, { label: string; title: string; clientsHint: string }> = {
  universal: {
    label: "万能订阅",
    title: "按客户端 UA 自动识别下发 Clash YAML 或 Base64",
    clientsHint: "根据客户端自动选择订阅格式。",
  },
  mihomo: {
    label: "Clash / Mihomo",
    title: "使用主机配置的 Mihomo 订阅地址",
    clientsHint: "适用于 Clearpath 和其他支持 Mihomo 配置的客户端。",
  },
};

const InlineQr: React.FC<{ url: string; label: string; onExpand: () => void }> = ({ url, label, onExpand }) => {
  const [qr, setQr] = useState<{ url: string; dataUrl: string | null } | null>(null);

  useEffect(() => {
    let active = true;
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(url, { width: 180, margin: 1, color: { dark: "#0b0d14", light: "#ffffff" } }))
      .then((dataUrl) => {
        if (active) setQr({ url, dataUrl });
      })
      .catch(() => {
        if (active) setQr({ url, dataUrl: null });
      });
    return () => {
      active = false;
    };
  }, [url]);

  const ready = qr?.url === url ? qr : null;
  return (
    <button
      type="button"
      onClick={onExpand}
      title="点击放大二维码"
      className="group flex flex-col items-center gap-2.5 rounded-2xl border border-hairline bg-well p-4 transition hover:bg-hover"
    >
      <div className="flex h-[144px] w-[144px] items-center justify-center rounded-xl bg-white p-2 shadow-sm transition-transform duration-200 group-hover:scale-[1.02]">
        {ready?.dataUrl ? (
          <img src={ready.dataUrl} alt={`${label}二维码`} className="h-full w-full rounded" />
        ) : (
          <span role="status" className="text-[12px] text-zinc-600">
            {ready ? "生成失败" : "生成中…"}
          </span>
        )}
      </div>
      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-zinc-300">
        <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
        扫码导入 · {label}
      </span>
    </button>
  );
};

interface ClientQuotaCardProps {
  node: NodeConfig;
  nodeLabel: string;
  client: ClientQuota;
  importing: boolean;
  onCopy: (url: string, label: string) => void;
  onShowQr: (title: string, url: string) => void;
  onImport?: (url: string, label: string) => void;
}

const ClientQuotaCard: React.FC<ClientQuotaCardProps> = ({ node, nodeLabel, client, importing, onCopy, onShowQr, onImport }) => {
  const used = client.upBytes + client.downBytes;
  const total = clientTotalBytes(node, client);
  const fc = forecastCycleUsage(used, total, client.resetDay > 0 ? client.resetDay : node.resetDay);
  const subUrl = client.enable ? client.subUrl?.trim() : null;
  const label = `${nodeLabel} · ${client.email}`;

  return (
    <div className="glass-card glass-card-hover rounded-2xl p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${client.online ? "bg-emerald-400 shadow-[0_0_8px_#10b981]" : "bg-zinc-600"}`} />
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold text-zinc-100">{client.email}</div>
            <div className="text-[12px] text-zinc-400">
              {client.online ? "在线" : "空闲"}
              {!client.enable && " · 已禁用"}
            </div>
          </div>
        </div>

        <span
          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
            total <= 0
              ? "border-hairline bg-fill text-zinc-400"
              : used >= total || fc.willExceed
                ? "border-amber-500/30 bg-amber-500/12 text-amber-300"
                : "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {total <= 0 ? "配额未知" : used >= total ? "已用尽" : fc.willExceed ? "预计偏紧" : "配额充裕"}
        </span>
      </div>

      <div className="mt-4 flex items-baseline justify-between font-mono-num">
        <span className="text-[20px] font-semibold text-zinc-100">{formatBytes(used)}</span>
        <span className="text-[12px] text-zinc-400">{total > 0 ? `/ ${formatBytes(total)} (${fc.pct.toFixed(1)}%)` : "未提供上限"}</span>
      </div>

      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-track">
        <div className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-500" style={{ width: `${fc.pct}%` }} />
      </div>

      <div className="mt-2.5 flex items-center justify-between font-mono-num text-[11.5px] text-zinc-500">
        <span>
          ↑ {formatBytes(client.upBytes)} · ↓ {formatBytes(client.downBytes)}
        </span>
        <span>预计月耗 {formatBytes(fc.projectedBytes)}</span>
      </div>

      {subUrl ? (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-hairline pt-3.5">
          <button
            type="button"
            onClick={() => onCopy(subUrl, `${client.email} 专属订阅`)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-hairline bg-fill py-2 text-[12px] font-medium text-zinc-100 transition hover:bg-hover"
          >
            <Copy className="h-3.5 w-3.5 text-sky-400" />
            复制订阅
          </button>
          <button
            type="button"
            onClick={() => onShowQr(`${client.email} · 扫码导入`, subUrl)}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-hairline bg-fill px-3.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-hover"
          >
            <QrCode className="h-3.5 w-3.5 text-emerald-400" />
            扫码
          </button>
          {onImport && (
            <button
              type="button"
              disabled={importing}
              onClick={() => onImport(subUrl, label)}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-hairline bg-fill px-3.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-hover disabled:opacity-60"
            >
              <Download className="h-3.5 w-3.5 text-zinc-300" />
              导入本机
            </button>
          )}
        </div>
      ) : (
        <p className="mt-4 border-t border-hairline pt-3.5 text-[12px] text-zinc-400">
          {client.enable ? "未获取到专属链接，请核对面板中的订阅 ID 和主机订阅地址。" : "客户端已禁用，暂不可分发。"}
        </p>
      )}
    </div>
  );
};

interface DistributeBodyProps {
  activeFormat: SubFormat;
  activeUrl: string;
  formatOptions: Array<{ id: SubFormat; label: string; title: string; disabled: boolean }>;
  revealUrl: boolean;
  revealQr: boolean;
  onToggleQr: () => void;
  importing: boolean;
  copied: boolean;
  onFormatChange: (fmt: SubFormat) => void;
  onToggleReveal: () => void;
  onImport?: () => void;
  onCopy: () => void;
  onExpandQr: () => void;
}

const DistributeBody: React.FC<DistributeBodyProps> = ({
  activeFormat,
  activeUrl,
  formatOptions,
  revealUrl,
  revealQr,
  onToggleQr,
  importing,
  copied,
  onFormatChange,
  onToggleReveal,
  onImport,
  onCopy,
  onExpandQr,
}) => (
  <div className="mt-4 grid grid-cols-1 gap-4 border-t border-hairline pt-4 min-[860px]:grid-cols-12 min-[860px]:items-center">
    <div className="flex min-w-0 flex-col gap-3.5 min-[860px]:col-span-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-[240px]">
          <SegmentedControl label="订阅格式" value={activeFormat} options={formatOptions} onChange={onFormatChange} />
        </div>
        <span className="inline-flex items-center gap-1.5 text-[12px] text-zinc-400">
          <LockKeyhole className="h-3.5 w-3.5" />
          {revealUrl || revealQr ? "请勿分享屏幕" : "已隐藏凭据"}
        </span>
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-hairline bg-well px-3.5 py-2.5">
        <code className="max-h-24 min-w-0 flex-1 select-text overflow-y-auto break-all font-mono-num text-[12.5px] text-zinc-200">
          {revealUrl ? activeUrl : maskSubscriptionUrl(activeUrl)}
        </code>
        <button
          type="button"
          onClick={onToggleReveal}
          aria-label={revealUrl ? "隐藏完整链接" : "显示完整链接"}
          title={revealUrl ? "隐藏完整链接" : "显示完整链接"}
          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
        >
          {revealUrl ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>

      <p className="text-[12.5px] leading-relaxed text-zinc-400">{FORMAT_META[activeFormat].clientsHint}</p>

      <div className="flex flex-wrap items-center gap-2.5">
        {onImport && (
          <button
            type="button"
            disabled={importing}
            onClick={onImport}
            className="lg-cta inline-flex h-9 items-center justify-center gap-2 rounded-full px-4 text-[13px] font-medium disabled:opacity-60"
          >
            {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {importing ? "正在导入…" : "一键导入本机订阅"}
          </button>
        )}
        <button
          type="button"
          onClick={onCopy}
          className="lg-glass-pill inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium text-zinc-100"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制" : "复制链接"}
        </button>
      </div>
    </div>

    <div className="flex flex-col items-center justify-center gap-1 min-[860px]:col-span-4">
      {revealQr ? (
        <>
          <InlineQr url={activeUrl} label={FORMAT_META[activeFormat].label} onExpand={onExpandQr} />
          <button type="button" className="rounded-lg px-3 py-1 text-[12px] text-zinc-300 hover:bg-hover" onClick={onToggleQr}>
            隐藏二维码
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={onToggleQr}
          className="flex h-[178px] w-[178px] flex-col items-center justify-center gap-3 rounded-2xl border border-hairline bg-well text-[13px] font-medium text-zinc-200 transition hover:bg-hover"
        >
          <QrCode size={30} strokeWidth={1.6} />
          显示二维码
        </button>
      )}
    </div>
  </div>
);

export const UsersTab: React.FC<UsersTabProps> = ({ demo, node, clients, onOpenProfiles, onToast }) => {
  const canImport = !demo && isTauriRuntime();
  const { resetDay } = summarizeQuota(node, clients);
  const universalUrl = node.subUrl?.trim() || null;
  const mihomoUrl = node.mihomoSubUrl?.trim() || null;
  const [format, setFormat] = useState<SubFormat>(() => (universalUrl ? "universal" : "mihomo"));
  const [reveal, setReveal] = useState<"url" | "qr" | null>(null);
  const [qr, setQr] = useState<{ title: string; url: string; owner?: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importedOnce, setImportedOnce] = useState(false);

  const activeFormat: SubFormat = format === "mihomo" && mihomoUrl ? "mihomo" : universalUrl ? "universal" : "mihomo";
  const activeUrl = activeFormat === "mihomo" ? mihomoUrl : universalUrl;
  const [copiedMain, flashCopiedMain] = useTransientFlag(1800, activeUrl);
  const revoked = qr?.owner !== undefined && !isClientLinkCurrent(clients, { owner: qr.owner, url: qr.url });
  useLayoutEffect(() => {
    if (revoked) setQr(null);
  }, [revoked]);
  // 切换格式或窗口退到后台后，需要用户再次主动显示凭据。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 即使地址相同，切换格式也要重新隐藏
  useLayoutEffect(() => {
    const hide = () => {
      setReveal(null);
      setQr(null);
    };
    hide();
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [activeFormat, activeUrl]);
  const nodeLabel = cleanLabel(node.name);
  const formatOptions = [
    { id: "universal" as const, label: FORMAT_META.universal.label, title: FORMAT_META.universal.title, disabled: !universalUrl },
    { id: "mihomo" as const, label: FORMAT_META.mihomo.label, title: FORMAT_META.mihomo.title, disabled: !mihomoUrl },
  ];

  const handleCopy = async (url: string, label: string, markMain = false) => {
    if (!(await copyText(url))) {
      onToast("复制失败，请先点击窗口后重试");
      return;
    }
    if (markMain) flashCopiedMain();
    onToast(`已复制 ${label}`);
  };

  const handleImportLocal = async (url: string, label: string) => {
    setImporting(true);
    try {
      const profile = await api.importSubscription({ name: label, url });
      setImportedOnce(true);
      onToast(`已导入「${profile.name}」到我的订阅（${profile.nodes.length} 条线路）`);
    } catch (err) {
      onToast(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <QrModal title={qr?.title ?? ""} url={qr?.url ?? null} onClose={() => setQr(null)} />
      <section className="glass-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <RegionMark flag={node.flag} size="md" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
                <span className="truncate">{nodeLabel}</span>
                <span className="rounded-md bg-fill px-2 py-0.5 font-mono-num text-[11px] font-medium text-zinc-400">VLESS · :{node.vlessPort}</span>
              </div>
              <div className="mt-0.5 truncate text-[12px] text-zinc-400">
                {node.realityTarget ? `Reality SNI ${node.realityTarget} · ` : ""}月配额 {node.monthlyTotalGb} GB · 每月 {resetDay} 日重置（剩余{" "}
                {daysUntilReset(resetDay)} 天）
              </div>
            </div>
          </div>

          {importedOnce && (
            <button
              type="button"
              onClick={onOpenProfiles}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-3 py-1.5 text-[12px] font-medium text-emerald-300 transition hover:bg-emerald-500/20"
            >
              前往我的订阅启用
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {activeUrl ? (
          <DistributeBody
            activeFormat={activeFormat}
            activeUrl={activeUrl}
            formatOptions={formatOptions}
            revealUrl={reveal === "url"}
            revealQr={reveal === "qr"}
            onToggleQr={() => setReveal((v) => (v === "qr" ? null : "qr"))}
            importing={importing}
            copied={copiedMain}
            onFormatChange={setFormat}
            onToggleReveal={() => setReveal((v) => (v === "url" ? null : "url"))}
            onImport={canImport ? () => void handleImportLocal(activeUrl, nodeLabel) : undefined}
            onCopy={() => void handleCopy(activeUrl, `${FORMAT_META[activeFormat].label}链接`, true)}
            onExpandQr={() => setQr({ title: `${nodeLabel} · ${FORMAT_META[activeFormat].label}`, url: activeUrl })}
          />
        ) : (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-dashed border-hairline bg-well px-4 py-5 text-[13px] text-zinc-400">
            <Share2 className="h-4 w-4 shrink-0 text-zinc-500" />
            <span>当前主机未配置订阅地址。可在接入主机时填写。</span>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-zinc-100">
            <Users className="h-4 w-4 text-sky-400" />
            面板客户端与配额分发
          </div>
          <span className="font-mono-num text-[12px] text-zinc-400">{clients.length} 个客户端</span>
        </div>

        {clients.length === 0 ? (
          <div className="glass-card rounded-2xl p-6 text-center text-[13px] text-zinc-400">暂未读取到客户端配额。请检查主机面板的连接状态。</div>
        ) : (
          <div className={clients.length === 1 ? "grid grid-cols-1 gap-3.5" : "grid grid-cols-1 gap-3.5 min-[1060px]:grid-cols-2"}>
            {clients.map((client, index) => (
              <ClientQuotaCard
                // biome-ignore lint/suspicious/noArrayIndexKey: 按位置渲染（时间槽、日志行、可重复的输入），位置就是身份
                key={`${client.subId ?? client.email}:${index}`}
                node={node}
                nodeLabel={nodeLabel}
                client={client}
                importing={importing}
                onCopy={(url, lbl) => void handleCopy(url, lbl)}
                onShowQr={(title, url) => setQr({ title, url, owner: client.email })}
                onImport={canImport ? handleImportLocal : undefined}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
