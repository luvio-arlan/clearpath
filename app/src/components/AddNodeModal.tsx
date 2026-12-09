import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  KeyRound,
  Layers,
  Radar,
  RefreshCw,
  Server,
  Sparkles,
  X,
} from "lucide-react";
import { RegionMark } from "./ui/RegionMark";
import { ccToFlag } from "../lib/display";
import type { DetectedExitNode, HandoffPayload } from "../types/telemetry";
import { parseNodeInput, validateNodeInput } from "../lib/nodeInput";
import { buildAiDeployPrompt } from "../lib/diagnostic";
import { api, isTauriRuntime } from "../lib/tauri";
import { AnimatedModal } from "./AnimatedModal";
import { AiMark } from "./AiBrandIcon";
import { copyText } from "../lib/clipboard";
import { useTransientFlag } from "../hooks/useTransientFlag";

interface AddNodeModalProps {
  open: boolean;
  inboxDir: string;
  platform?: string;
  onClose: () => void;
  onOpenProfiles?: () => void;
  onSubmit: (payload: HandoffPayload) => Promise<void>;
}

const PREVIEW_DETECTED_NODE: DetectedExitNode = {
  host: "203.0.113.88",
  vlessPort: 443,
  flag: "🇺🇸",
  city: "Los Angeles",
  countryCode: "US",
  ispTag: "ISP",
  asn: "AS174",
  org: "Cogent Communications",
  proxyName: "🇺🇸 LA-01",
  mihomoConnected: true,
  mihomoMode: "rule",
  alreadyExists: false,
};

export const AddNodeModal: React.FC<AddNodeModalProps> = ({
  open,
  inboxDir,
  platform,
  onClose,
  onOpenProfiles,
  onSubmit,
}) => {
  const [tab, setTab] = useState<"auto" | "ai" | "manual">("auto");
  const [manualMode, setManualMode] = useState<"form" | "json">("form");
  const [copiedPrompt, flashCopiedPrompt] = useTransientFlag(2000, open);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const detectingRef = useRef(false);
  const sessionRef = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [detected, setDetected] = useState<DetectedExitNode | null>(null);
  const [autoCity, setAutoCity] = useState("");
  const [autoIspTag, setAutoIspTag] = useState("");

  const [host, setHost] = useState("");
  const [city, setCity] = useState("");
  const [flag, setFlag] = useState("");
  const [ispTag, setIspTag] = useState("Dual ISP");
  const [panelUrl, setPanelUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [panelUsername, setPanelUsername] = useState("");
  const [panelPassword, setPanelPassword] = useState("");
  const [subUrl, setSubUrl] = useState("");
  const [monthlyTotalGb, setMonthlyTotalGb] = useState("2000");
  const [resetDay, setResetDay] = useState("25");
  const [sshKeyPath, setSshKeyPath] = useState("");

  const [rawJson, setRawJson] = useState("");

  const resetForm = useCallback(() => {
    setError(null);
    setDetectError(null);
    setDetected(null);
    setAutoCity("");
    setAutoIspTag("");
    setHost("");
    setCity("");
    setFlag("");
    setIspTag("Dual ISP");
    setPanelUrl("");
    setApiToken("");
    setPanelUsername("");
    setPanelPassword("");
    setSubUrl("");
    setMonthlyTotalGb("2000");
    setResetDay("25");
    setSshKeyPath("");
    setRawJson("");
  }, []);

  const runDetect = useCallback(async () => {
    if (detectingRef.current) return;
    detectingRef.current = true;
    const session = sessionRef.current;
    setDetecting(true);
    setDetectError(null);
    try {
      const result = isTauriRuntime()
        ? await api.detectCurrentExitNode()
        : PREVIEW_DETECTED_NODE;
      if (session !== sessionRef.current) return;
      setDetected(result);
      setAutoCity(result.city);
      setAutoIspTag(result.ispTag);
    } catch (err) {
      if (session !== sessionRef.current) return;
      setDetected(null);
      setDetectError(err instanceof Error ? err.message : String(err));
    } finally {
      if (session === sessionRef.current) {
        detectingRef.current = false;
        setDetecting(false);
      }
    }
  }, []);

  const handleClose = useCallback(() => {
    sessionRef.current++;
    resetForm();
    onClose();
  }, [onClose, resetForm]);

  useLayoutEffect(() => {
    sessionRef.current++;
    submittingRef.current = false;
    detectingRef.current = false;
    setSubmitting(false);
    setDetecting(false);
    if (!open) {
      resetForm();
    } else {
      setError(null);
      setTab("auto");
      void runDetect();
    }
    return () => { sessionRef.current++; };
  }, [open, resetForm, runDetect]);

  const deployPrompt = buildAiDeployPrompt(platform);

  const handleCopyPrompt = async () => {
    const session = sessionRef.current;
    const success = await copyText(deployPrompt);
    if (session !== sessionRef.current) return;
    if (!success) {
      setError("复制失败，请手动选中文本复制");
      return;
    }
    flashCopiedPrompt();
  };

  const submit = async (payload: HandoffPayload) => {
    if (!open || submittingRef.current) return;
    submittingRef.current = true;
    const session = sessionRef.current;
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(validateNodeInput(payload));
      if (session === sessionRef.current) handleClose();
    } catch (err) {
      if (session === sessionRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (session === sessionRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  };

  const handleAutoSubmit = () => {
    if (!detected) return;
    void submit({
      host: detected.host,
      vlessPort: detected.vlessPort,
      flag: detected.flag,
      city: autoCity.trim() || detected.city,
      ispTag: autoIspTag.trim() || detected.ispTag,
      panelUrl: "",
      source: "auto-detect",
    });
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    if (!host.trim()) {
      setError("请填写节点公网 IP 或域名");
      return;
    }
    void submit({
      host: host.trim(),
      city: city.trim() || host.trim(),
      flag: ccToFlag(flag) || "🌐",
      ispTag: ispTag.trim() || "Dual ISP",
      panelUrl: panelUrl.trim(),
      apiToken: apiToken.trim() || undefined,
      panelUsername: panelUsername.trim() || undefined,
      panelPassword: panelPassword.trim() || undefined,
      subUrl: subUrl.trim() || undefined,
      monthlyTotalGb: Number(monthlyTotalGb),
      resetDay: resetDay.trim() ? Number(resetDay) : NaN,
      sshKeyPath: sshKeyPath.trim() || undefined,
      source: "manual",
    });
  };

  const handleJsonSubmit = () => {
    if (submittingRef.current) return;
    try {
      void submit(parseNodeInput(rawJson));
    } catch (err) {
      setError(`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <AnimatedModal open={open} onClose={handleClose} aria-label="接入观测节点" panelClassName="max-w-xl">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[16px] font-semibold text-zinc-100">接入观测节点</h2>
        <button
          onClick={handleClose}
          aria-label="关闭"
          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mb-3 grid grid-cols-3 gap-1.5 rounded-xl bg-well p-1">
        {[
          { id: "auto", label: "自动识别", icon: Radar },
          { id: "ai", label: "AI 托管", icon: Sparkles },
          { id: "manual", label: "手动 / JSON", icon: Server },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id as "auto" | "ai" | "manual");
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] font-medium transition ${
                active
                  ? "bg-thumb text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {onOpenProfiles && (
        <button
          type="button"
          onClick={onOpenProfiles}
          className="mb-3.5 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] px-3.5 py-2 text-left text-[12px] text-emerald-300 transition hover:bg-emerald-500/[0.12]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Layers className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">导入 Clash / Sing-box / V2Ray / Surge 订阅或自定义配置</span>
          </span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
        </button>
      )}

      {tab === "auto" && (
        <div key="tab-auto" className="animate-modal-tab space-y-3.5">
          <p className="text-[12px] text-zinc-400">
            自动读取当前本机网络出口，无需面板或 SSH 即可开始延迟测速、防泄露与 IP 纯净度监测。
          </p>

          {detecting ? (
            <div className="flex items-center justify-center gap-2.5 rounded-xl border border-hairline bg-well px-4 py-8 text-[12px] text-zinc-300">
              <RefreshCw className="h-4 w-4 animate-spin text-emerald-400" />
              正在识别当前网络出口与本地链路状态...
            </div>
          ) : detectError ? (
            <div className="space-y-3 rounded-xl border border-rose-500/25 bg-rose-500/10 p-4">
              <div className="text-[12px] text-rose-300">{detectError}</div>
              <button
                type="button"
                onClick={runDetect}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-well px-3 py-1.5 text-[12px] font-medium text-zinc-200 transition hover:bg-hover"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重新识别
              </button>
            </div>
          ) : detected ? (
            <div className="space-y-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <RegionMark flag={detected.flag} size="md" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-semibold text-zinc-100">
                        {detected.city}
                      </span>
                      {detected.mihomoConnected && detected.proxyName && (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          本机代理：{detected.proxyName}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono-num text-[11.5px] text-zinc-400">
                      {detected.host}
                      {detected.asn ? ` · ${detected.asn}` : ""}
                      {detected.org ? ` · ${detected.org}` : ""}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={runDetect}
                  title="重新识别"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-hairline bg-well px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-hover"
                >
                  <RefreshCw className="h-3 w-3" />
                  重新识别
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 border-t border-hairline pt-3">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">城市名称</span>
                  <input
                    value={autoCity}
                    onChange={(e) => setAutoCity(e.target.value)}
                    placeholder={detected.city}
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-1.5 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">属性标签</span>
                  <input
                    value={autoIspTag}
                    onChange={(e) => setAutoIspTag(e.target.value)}
                    placeholder={detected.ispTag}
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-1.5 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
              </div>
            </div>
          ) : null}

          {error && (
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-hairline px-4 py-2 text-[12px] text-zinc-300 hover:bg-hover"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleAutoSubmit}
              disabled={!detected || detecting || submitting}
              className="rounded-lg lg-cta px-4 py-2 text-[12px] font-medium transition disabled:opacity-50"
            >
              {submitting
                ? "接入中..."
                : detected?.alreadyExists
                  ? "更新已有节点"
                  : "一键接入此节点"}
            </button>
          </div>
        </div>
      )}

      {tab === "ai" && (
        <div key="tab-ai" className="animate-modal-tab space-y-3.5">
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-3.5">
            <div className="flex items-center gap-2 text-[12px] font-medium text-emerald-300">
              <AiMark className="text-emerald-400" />
              Zero-Touch 自动收件箱正在后台实时监听
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-zinc-300">
              将下方指令发给装有 <code className="rounded bg-fill px-1 py-0.5 text-emerald-300">clearpath</code> Skill 的 AI Agent，部署后自动写入本地 <code className="font-mono-num text-zinc-300">0600</code> 凭据并接入看板。
            </p>
            <div className="mt-2.5 rounded-lg bg-well px-3 py-2 font-mono-num text-[11px] text-zinc-400">
              监听路径：{inboxDir}
            </div>
          </div>

          <div className="rounded-xl border border-hairline bg-well p-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">一键发给 AI 的标准部署指令</span>
              <button
                onClick={handleCopyPrompt}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25"
              >
                {copiedPrompt ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedPrompt ? "已复制" : "复制指令"}
              </button>
            </div>
            <p className="select-text text-[12px] leading-relaxed text-zinc-200">{deployPrompt}</p>
            {error && <p role="status" className="mt-2 text-[12px] text-rose-300">{error}</p>}
          </div>
        </div>
      )}

      {tab === "manual" && (
        <div key="tab-manual" className="animate-modal-tab space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] text-zinc-400">
              支持仅填公网 IP 进行轻量化观测，或补充面板与 SSH 配置
            </span>
            <div className="flex rounded-lg bg-well p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setManualMode("form");
                  setError(null);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  manualMode === "form"
                    ? "bg-thumb text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                表单录入
              </button>
              <button
                type="button"
                onClick={() => {
                  setManualMode("json");
                  setError(null);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  manualMode === "json"
                    ? "bg-thumb text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                粘贴 JSON
              </button>
            </div>
          </div>

          {manualMode === "form" ? (
            <form onSubmit={handleManualSubmit} className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5">
                <label className="col-span-2 block">
                  <span className="mb-1 block text-[11px] text-zinc-400">节点公网 IP / 域名 *</span>
                  <input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="例如 203.0.113.88"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">城市 / 标签</span>
                  <div className="flex gap-1.5">
                    <input
                      value={flag}
                      onChange={(e) => setFlag(e.target.value)}
                      placeholder="US"
                      maxLength={2}
                      aria-label="地区代码"
                      title="两位地区代码，如 US、JP、HK"
                      className="w-11 rounded-lg border border-hairline bg-well px-2 py-2 text-center text-[12px] uppercase text-zinc-100 outline-none focus:border-emerald-500/50"
                    />
                    <input
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder="Los Angeles"
                      className="w-full rounded-lg border border-hairline bg-well px-2.5 py-2 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                    />
                  </div>
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-[11px] text-zinc-400">3x-ui 面板地址（可选）</span>
                <input
                  value={panelUrl}
                  onChange={(e) => setPanelUrl(e.target.value)}
                  placeholder="http://203.0.113.88:2053/yourpath"
                  className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                />
              </label>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="mb-1 flex items-center gap-1 text-[11px] text-zinc-400">
                    <KeyRound className="h-3 w-3 text-emerald-400" />
                    3x-ui API Token（可选）
                  </span>
                  <input
                    type="password"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    placeholder="Bearer Token"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">线路属性标签</span>
                  <input
                    value={ispTag}
                    onChange={(e) => setIspTag(e.target.value)}
                    placeholder="Dual ISP / CN2 GIA"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">面板用户名（可选）</span>
                  <input
                    value={panelUsername}
                    onChange={(e) => setPanelUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">面板密码（可选）</span>
                  <input
                    type="password"
                    value={panelPassword}
                    onChange={(e) => setPanelPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                  />
                </label>
              </div>

              <label className="block">
                <span className="mb-1 block text-[11px] text-zinc-400">订阅链接（可选）</span>
                <input
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  placeholder="http://203.0.113.88:2096/sub/xxxxxxxx"
                  className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none focus:border-emerald-500/50"
                />
              </label>

              <div className="grid grid-cols-3 gap-2.5">
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">月总流量 (GB)</span>
                  <input
                    value={monthlyTotalGb}
                    onChange={(e) => setMonthlyTotalGb(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">每月重置日</span>
                  <input
                    value={resetDay}
                    onChange={(e) => setResetDay(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-zinc-400">SSH 私钥路径</span>
                  <input
                    value={sshKeyPath}
                    onChange={(e) => setSshKeyPath(e.target.value)}
                    placeholder="~/.ssh/id_ed25519"
                    className="w-full rounded-lg border border-hairline bg-well px-3 py-2 font-mono-num text-[12px] text-zinc-100 outline-none"
                  />
                </label>
              </div>

              {error && (
                <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                  {error}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-hairline px-4 py-2 text-[12px] text-zinc-300 hover:bg-hover"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg lg-cta px-4 py-2 text-[12px] font-medium transition disabled:opacity-50"
                >
                  {submitting ? "保存接入中..." : "保存并接入"}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              <textarea
                rows={8}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
                placeholder={`{\n  "host": "203.0.113.88",\n  "flag": "🇺🇸",\n  "city": "Los Angeles",\n  "ispTag": "Dual ISP",\n  "panelUrl": "",\n  "monthlyTotalGb": 2000,\n  "resetDay": 25\n}`}
                className="w-full rounded-xl border border-hairline bg-well p-3 font-mono-num text-[11.5px] text-zinc-200 outline-none focus:border-emerald-500/50"
              />
              {error && (
                <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                  {error}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="rounded-lg border border-hairline px-4 py-2 text-[12px] text-zinc-300 hover:bg-hover"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleJsonSubmit}
                  disabled={submitting || !rawJson.trim()}
                  className="rounded-lg lg-cta px-4 py-2 text-[12px] font-medium disabled:opacity-50"
                >
                  导入并保存凭据
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatedModal>
  );
};
