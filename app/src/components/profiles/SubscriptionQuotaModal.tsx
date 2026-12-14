import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import type { SubscriptionProfile, UpdateSubscriptionQuotaRequest } from "../../types/subscription";
import { cleanLabel } from "../../lib/display";
import { formatBytes } from "../../lib/format";
import { describeQuota, expireLabel } from "../../lib/lines";
import {
  applyQuotaOverridePreview,
  dateInputToExpireTs,
  expireTsToDateInput,
  formatGbInput,
  formatRatio,
  isQuotaOverrideEmpty,
  parseGbInput,
  resolveQuotaOverride,
} from "../../lib/subscription";
import { AnimatedModal } from "../AnimatedModal";
import { SegmentedControl } from "../ui/Controls";
import { IconButton } from "../ui/Primitives";

interface SubscriptionQuotaModalProps {
  profile: SubscriptionProfile | null;
  onClose: () => void;
  onSave: (req: UpdateSubscriptionQuotaRequest) => Promise<void>;
}

const BILLING_MODES = [
  { id: "1", label: "单向 1×", title: "按订阅原始上报流量统计" },
  { id: "2", label: "双向 2×", title: "适用于入站+出站双向计费的 VPS，新增流量按 2 倍折算" },
  { id: "auto", label: "自动", title: "对照 VPS 面板校准两次后，按实际系数折算（含双向计费与协议开销）" },
] as const;

type BillingMode = (typeof BILLING_MODES)[number]["id"];

interface QuotaForm {
  mode: BillingMode;
  usedGb: string;
  usedTouched: boolean;
  totalGb: string;
  expireDate: string;
}

function modeHint(mode: BillingMode, prevRatio: number | null, nextRatio: number | null): string {
  if (mode === "1") return "按订阅响应头原始增量 1 倍统计";
  if (mode === "2") return "后续新增流量按 2 倍叠加（匹配 VPS 入站 + 出站双向计费）";
  if (nextRatio == null) return "暂按 2× 估算；用量涨过 1 GB 后再对照 VPS 面板校准一次，即可学到实际系数";
  const fresh = nextRatio !== prevRatio ? "（本次校准学得）" : "";
  return `新增流量按 ${formatRatio(nextRatio)} 折算${fresh}，每次对照面板校准都会更新系数`;
}

function formRequest(profileId: string, f: QuotaForm): UpdateSubscriptionQuotaRequest {
  return {
    profileId,
    multiplier: f.mode === "1" ? 1 : 2,
    totalBytes: parseGbInput(f.totalGb, "总流量配额"),
    expire: dateInputToExpireTs(f.expireDate),
    calibratedUsedBytes: f.usedTouched ? parseGbInput(f.usedGb, "已用流量", { allowZero: true }) : null,
    recalibrate: f.usedTouched,
    autoRatio: f.mode === "auto",
  };
}

export const SubscriptionQuotaModal: React.FC<SubscriptionQuotaModalProps> = ({ profile, onClose, onSave }) => {
  const [mode, setMode] = useState<BillingMode>("1");
  const [usedGb, setUsedGb] = useState("");
  const [usedTouched, setUsedTouched] = useState(false);
  const [totalGb, setTotalGb] = useState("");
  const [expireDate, setExpireDate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  const rawInfo = profile ? (profile.rawUserInfo ?? (!profile.quotaOverride ? profile.userInfo : null) ?? null) : null;
  const hasOverride = !isQuotaOverrideEmpty(profile?.quotaOverride);

  useLayoutEffect(() => {
    if (!profile) return;
    const ov = profile.quotaOverride;
    const effUsed = profile.userInfo ? profile.userInfo.upload + profile.userInfo.download : null;
    setMode(ov?.autoRatio ? "auto" : ov?.multiplier === 2 ? "2" : "1");
    setUsedGb(ov?.calibratedUsedBytes != null && effUsed != null ? formatGbInput(effUsed) : "");
    setUsedTouched(false);
    setTotalGb(ov?.totalBytes != null ? formatGbInput(ov.totalBytes) : "");
    setExpireDate(expireTsToDateInput(ov?.expire));
    setError(null);
  }, [profile]);

  const close = () => {
    if (!sending.current) onClose();
  };

  const buildRequest = (target: SubscriptionProfile) => formRequest(target.id, { mode, usedGb, usedTouched, totalGb, expireDate });

  const draft = useMemo(() => {
    if (!profile) return null;
    try {
      const req = formRequest(profile.id, { mode, usedGb, usedTouched, totalGb, expireDate });
      const nextOv = resolveQuotaOverride(profile.quotaOverride, rawInfo, req);
      const eff = applyQuotaOverridePreview(rawInfo, nextOv);
      const q = describeQuota(eff, Date.now());
      let text = "无配额信息";
      if (q) {
        text = `${formatBytes(q.used)} / ${formatBytes(q.total)} · ${expireLabel(q.expireDays)}`;
      } else if (eff?.expire) {
        text = expireLabel(Math.ceil(((eff.expire > 1e12 ? eff.expire : eff.expire * 1000) - Date.now()) / 86_400_000));
      }
      return { text, nextOv };
    } catch {
      return null;
    }
  }, [profile, rawInfo, mode, usedGb, usedTouched, totalGb, expireDate]);
  const preview = draft?.text ?? null;
  const prevRatio = profile?.quotaOverride?.learnedRatioMilli ?? null;
  const nextRatio = draft?.nextOv?.learnedRatioMilli ?? null;

  const runSave = async (req: UpdateSubscriptionQuotaRequest) => {
    if (sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onSave(req);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    try {
      void runSave(buildRequest(profile));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const resetAll = () => {
    if (!profile) return;
    void runSave({
      profileId: profile.id,
      multiplier: 1,
      totalBytes: null,
      expire: null,
      calibratedUsedBytes: null,
      recalibrate: true,
    });
  };

  const rawUsedBytes = rawInfo ? Math.max(0, rawInfo.upload) + Math.max(0, rawInfo.download) : null;
  const rawExpireDate = expireTsToDateInput(rawInfo?.expire);

  return (
    <AnimatedModal open={Boolean(profile)} onClose={close} aria-label="流量与到期校准" panelClassName="max-w-md">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <header className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold text-zinc-100">流量与到期校准</h2>
            {profile && <p className="mt-0.5 truncate text-[12px] text-zinc-500">{cleanLabel(profile.name)}</p>}
          </div>
          <IconButton label="关闭" disabled={submitting} onClick={close} icon={<X size={16} />} />
        </header>

        <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-3.5 text-[13px] text-zinc-300">
          <div className="flex flex-col gap-1.5">
            <span>计费方式</span>
            <SegmentedControl
              label="计费方式"
              value={mode}
              options={BILLING_MODES}
              onChange={(next) => {
                setMode(next);
                setError(null);
              }}
            />
            <span className="text-[11.5px] text-zinc-500">{modeHint(mode, prevRatio, nextRatio)}</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1.5">
              <span>已用流量校准 (GB)</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                className="ui-field h-10 w-full font-mono-num"
                placeholder="留空自动算"
                value={usedGb}
                onChange={(e) => {
                  setUsedGb(e.target.value);
                  setUsedTouched(true);
                  setError(null);
                }}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span>总流量配额 (GB)</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                className="ui-field h-10 w-full font-mono-num"
                placeholder={rawInfo && rawInfo.total > 0 ? `订阅 ${formatGbInput(rawInfo.total)}` : "留空沿用订阅"}
                value={totalGb}
                onChange={(e) => {
                  setTotalGb(e.target.value);
                  setError(null);
                }}
              />
            </label>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between">
              <span>到期日（仅本地提醒，不会断网）</span>
              {expireDate && (
                <button type="button" onClick={() => setExpireDate("")} className="text-[11.5px] text-zinc-400 hover:text-zinc-200">
                  清空
                </button>
              )}
            </span>
            <input
              type="date"
              className="ui-field h-10 w-full font-mono-num"
              value={expireDate}
              onChange={(e) => {
                setExpireDate(e.target.value);
                setError(null);
              }}
            />
            {rawExpireDate && !expireDate && <span className="text-[11.5px] text-zinc-500">留空将沿用订阅上报到期日：{rawExpireDate}</span>}
          </label>

          <div className="flex flex-col gap-1 rounded-xl bg-well px-3.5 py-2.5 text-[12px]">
            <div className="flex items-center justify-between gap-2 text-zinc-500">
              <span>订阅原始上报</span>
              <span className="font-mono-num">
                {rawInfo && rawUsedBytes != null ? `${formatBytes(rawUsedBytes)}${rawInfo.total > 0 ? ` / ${formatBytes(rawInfo.total)}` : ""}` : "未提供"}
              </span>
            </div>
            {preview && (
              <div className="flex items-center justify-between gap-2 text-zinc-200">
                <span>保存后显示</span>
                <span className="truncate font-mono-num font-medium">{preview}</span>
              </div>
            )}
          </div>
        </fieldset>

        {error && (
          <div role="alert" className="text-[12px] text-rose-300">
            {error}
          </div>
        )}

        <footer className="flex items-center justify-between gap-2 pt-1">
          {hasOverride ? (
            <button
              type="button"
              onClick={resetAll}
              disabled={submitting}
              className="lg-glass-pill inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[12.5px] text-zinc-300 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复默认
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={close} disabled={submitting} className="lg-glass-pill h-10 rounded-xl px-4 text-[13px]">
              取消
            </button>
            <button type="submit" disabled={submitting} className="lg-cta h-10 rounded-xl px-5 text-[13px] font-medium disabled:opacity-50">
              {submitting ? "正在保存…" : "保存"}
            </button>
          </div>
        </footer>
      </form>
    </AnimatedModal>
  );
};
