import type React from "react";
import { useEffect, useState } from "react";
import { Check, ChevronRight, Copy, Download, Eye, EyeOff, Loader2, QrCode, Share2, ShieldCheck, Smartphone, Users } from "lucide-react";
import type { ClientQuota, NodeConfig } from "../types/telemetry";
import { SegmentedControl } from "../components/ui/Controls";
import { RegionMark } from "../components/ui/RegionMark";
import { daysUntilReset, forecastCycleUsage, formatBytes } from "../lib/format";
import { copyText } from "../lib/clipboard";
import { cleanLabel } from "../lib/display";
import { clientTotalBytes, maskSubscriptionUrl, summarizeQuota } from "../lib/quota";
import { api, isTauriRuntime } from "../lib/tauri";
import { useTransientFlag } from "../hooks/useTransientFlag";

interface UsersTabProps {
  node: NodeConfig;
  clients: ClientQuota[];
  onShowQr: (title: string, url: string) => void;
  onOpenProfiles: () => void;
  onToast: (msg: string) => void;
}

type SubFormat = "universal" | "mihomo";

const FORMAT_META: Record<SubFormat, { label: string; title: string; clientsHint: string }> = {
  universal: {
    label: "万能订阅",
    title: "按客户端 UA 自动识别下发 Clash YAML 或 Base64",
    clientsHint: "适配 Shadowrocket、v2rayN、Surge、Stash 与 Clash，一条链接全端通用",
  },
  mihomo: {
    label: "Clash / Mihomo",
    title: "直接下发带防 DNS 泄露策略的 Mihomo YAML 配置",
    clientsHint: "适配 Clearpath、Clash Verge 与 Mihomo 内核，内置 DNS 防泄露与分流",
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
  onImport: (url: string, label: string) => void;
}

const ClientQuotaCard: React.FC<ClientQuotaCardProps> = ({ node, nodeLabel, client, importing, onCopy, onShowQr, onImport }) => {
  const used = client.upBytes + client.downBytes;
  const total = clientTotalBytes(node, client);
  const fc = forecastCycleUsage(used, total, client.resetDay > 0 ? client.resetDay : node.resetDay);
  const subUrl = client.subUrl || node.subUrl;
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
            fc.willExceed ? "border-amber-500/30 bg-amber-500/12 text-amber-300" : "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {fc.willExceed ? "预计偏紧" : "配额充裕"}
        </span>
      </div>

      <div className="mt-4 flex items-baseline justify-between font-mono-num">
        <span className="text-[20px] font-semibold text-zinc-100">{formatBytes(used)}</span>
        <span className="text-[12px] text-zinc-400">
          / {formatBytes(total)} ({fc.pct.toFixed(1)}%)
        </span>
      </div>

      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-track">
        <div
          className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-sky-400 transition-all duration-500"
          style={{ width: `${Math.max(2, fc.pct)}%` }}
        />
      </div>

      <div className="mt-2.5 flex items-center justify-between font-mono-num text-[11.5px] text-zinc-500">
        <span>
          ↑ {formatBytes(client.upBytes)} · ↓ {formatBytes(client.downBytes)}
        </span>
        <span>预计月耗 {formatBytes(fc.projectedBytes)}</span>
      </div>

      {subUrl && (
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
          <button
            type="button"
            disabled={importing}
            onClick={() => onImport(subUrl, label)}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-hairline bg-fill px-3.5 py-2 text-[12px] font-medium text-zinc-200 transition hover:bg-hover disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5 text-zinc-300" />
            导入本机
          </button>
        </div>
      )}
    </div>
  );
};

interface DistributeBodyProps {
  activeFormat: SubFormat;
  activeUrl: string;
  nodeLabel: string;
  formatOptions: Array<{ id: SubFormat; label: string; title: string; disabled: boolean }>;
  revealUrl: boolean;
  importing: boolean;
  copied: boolean;
  onFormatChange: (fmt: SubFormat) => void;
  onToggleReveal: () => void;
  onImport: () => void;
  onCopy: () => void;
  onExpandQr: () => void;
}

const DistributeBody: React.FC<DistributeBodyProps> = ({
  activeFormat,
  activeUrl,
  formatOptions,
  revealUrl,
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
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          {activeFormat === "mihomo" ? "含源头 DNS 与嗅探" : "多客户端自适应"}
        </span>
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-hairline bg-well px-3.5 py-2.5">
        <code className="min-w-0 flex-1 truncate font-mono-num text-[12.5px] text-zinc-200" title={revealUrl ? activeUrl : "点击右侧眼睛查看完整地址"}>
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
        <button
          type="button"
          disabled={importing}
          onClick={onImport}
          className="lg-cta inline-flex h-9 items-center justify-center gap-2 rounded-full px-4 text-[13px] font-medium disabled:opacity-60"
        >
          {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {importing ? "正在导入…" : "一键导入本机订阅"}
        </button>
        <button
          type="button"
          onClick={onCopy}
          className="lg-glass-pill inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium text-zinc-100"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "已复制" : "复制链接"}
        </button>
        <button
          type="button"
          onClick={onExpandQr}
          className="lg-glass-pill inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium text-zinc-200"
        >
          <QrCode className="h-3.5 w-3.5" />
          放大扫码
        </button>
      </div>
    </div>

    <div className="flex justify-center min-[860px]:col-span-4 min-[860px]:justify-end">
      <InlineQr url={activeUrl} label={FORMAT_META[activeFormat].label} onExpand={onExpandQr} />
    </div>
  </div>
);

export const UsersTab: React.FC<UsersTabProps> = ({ node, clients, onShowQr, onOpenProfiles, onToast }) => {
  const { resetDay } = summarizeQuota(node, clients);
  const universalUrl = clients[0]?.subUrl || node.subUrl || null;
  const mihomoUrl = node.mihomoSubUrl || null;
  const [format, setFormat] = useState<SubFormat>(() => (universalUrl ? "universal" : "mihomo"));
  const [revealUrl, setRevealUrl] = useState(false);
  const [importingUrl, setImportingUrl] = useState<string | null>(null);
  const [importedOnce, setImportedOnce] = useState(false);
  const [copiedMain, flashCopiedMain] = useTransientFlag(1800, `${node.id}:${format}`);

  const activeFormat: SubFormat = format === "mihomo" && mihomoUrl ? "mihomo" : universalUrl ? "universal" : "mihomo";
  const activeUrl = activeFormat === "mihomo" ? mihomoUrl : universalUrl;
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
    if (!isTauriRuntime()) {
      onToast("预览模式下不支持写入本机订阅，请在桌面端使用");
      return;
    }
    setImportingUrl(url);
    try {
      const profile = await api.importSubscription({ name: label, url });
      setImportedOnce(true);
      onToast(`已导入「${profile.name}」到我的订阅（${profile.nodes.length} 条线路）`);
    } catch (err) {
      onToast(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImportingUrl(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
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
            nodeLabel={nodeLabel}
            formatOptions={formatOptions}
            revealUrl={revealUrl}
            importing={importingUrl !== null}
            copied={copiedMain}
            onFormatChange={setFormat}
            onToggleReveal={() => setRevealUrl((v) => !v)}
            onImport={() => void handleImportLocal(activeUrl, nodeLabel)}
            onCopy={() => void handleCopy(activeUrl, `${FORMAT_META[activeFormat].label}链接`, true)}
            onExpandQr={() => onShowQr(`${nodeLabel} · ${FORMAT_META[activeFormat].label}`, activeUrl)}
          />
        ) : (
          <div className="mt-4 flex items-center gap-3 rounded-xl border border-dashed border-hairline bg-well px-4 py-5 text-[13px] text-zinc-400">
            <Share2 className="h-4 w-4 shrink-0 text-zinc-500" />
            <span>当前节点未配置对外订阅链接（适合作为纯 AI 落地机，或通过接入节点补齐 3x-ui 订阅地址）。</span>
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
          <div className="glass-card rounded-2xl p-6 text-center text-[13px] text-zinc-400">
            暂未读取到面板客户端配额；若当前节点已配置订阅链接，仍可直接使用上方链接导入或扫码。
          </div>
        ) : (
          <div className={clients.length === 1 ? "grid grid-cols-1 gap-3.5" : "grid grid-cols-2 gap-3.5"}>
            {clients.map((client, index) => (
              <ClientQuotaCard
                // biome-ignore lint/suspicious/noArrayIndexKey: 按位置渲染（时间槽、日志行、可重复的输入），位置就是身份
                key={`${client.subId ?? client.email}:${index}`}
                node={node}
                nodeLabel={nodeLabel}
                client={client}
                importing={importingUrl !== null}
                onCopy={(url, lbl) => void handleCopy(url, lbl)}
                onShowQr={onShowQr}
                onImport={(url, lbl) => void handleImportLocal(url, lbl)}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
