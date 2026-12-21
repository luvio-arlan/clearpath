import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import type { SubscriptionProfile, SubscriptionUserInfo, UpdateSubscriptionQuotaRequest } from "../../types/subscription";
import { cleanLabel } from "../../lib/display";
import { formatBytes } from "../../lib/format";
import { describeQuota } from "../../lib/lines";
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
  { id: "1", label: "单向计费 1×", title: "按订阅原始上报流量统计" },
  { id: "2", label: "双向计费 2×", title: "按双向流量计费" },
  { id: "auto", label: "自动学习", title: "按两次校准的增量学习系数" },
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
  if (mode === "1") return "新增用量按订阅上报值计算。";
  if (mode === "2") return "新增用量按上报值的 2 倍计算，适用于双向计费。";
  if (nextRatio == null) return "暂按 2× 估算。填写面板用量，原始用量增加 1 GB 后再校准一次。";
  return `${nextRatio !== prevRatio ? "本次学得" : "当前系数"} ${formatRatio(nextRatio)}，再次校准时自动更新。`;
}

function Usage({ info, adjusted = false, invalid = false }: { info?: SubscriptionUserInfo | null; adjusted?: boolean; invalid?: boolean }) {
  const q = describeQuota(info, Date.now());
  const used = info ? Math.max(0, info.upload) + Math.max(0, info.download) : null;
  const expiry = expireTsToDateInput(info?.expire);
  const label = adjusted ? "校准后" : "订阅原始";
  const over = q && q.used > q.total;
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center justify-between text-[12px] text-zinc-400">
        <span>{label}</span>
        <span className={over ? "text-amber-300" : "font-mono-num"}>{over ? "已超额" : q ? `${q.pct.toFixed(1)}%` : ""}</span>
      </div>
      <div className="my-1 flex items-baseline gap-1.5 whitespace-nowrap font-mono-num">
        <strong className={`text-[20px] font-semibold ${adjusted ? "text-zinc-100" : "text-zinc-300"}`}>
          {used == null ? (invalid ? "待修正" : "未提供") : formatBytes(used)}
        </strong>
        {q && <span className="text-[12px] text-zinc-400">/ {formatBytes(q.total)}</span>}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-track">
        {q && (
          <div
            className={`h-full rounded-full transition-all ${over ? "bg-amber-500" : adjusted ? "bg-zinc-100" : "bg-zinc-500"}`}
            style={{ width: `${q.pct}%` }}
          />
        )}
      </div>
      <div className="mt-2 text-[12px] text-zinc-400">{invalid ? "请检查输入" : expiry ? `${expiry} 到期` : "未提供到期日"}</div>
    </div>
  );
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

  const draft = useMemo(() => {
    if (!profile) return null;
    try {
      const req = formRequest(profile.id, { mode, usedGb, usedTouched, totalGb, expireDate });
      const nextOv = resolveQuotaOverride(profile.quotaOverride, rawInfo, req);
      const info = applyQuotaOverridePreview(rawInfo, nextOv);
      return { req, nextOv, info, error: null };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }, [profile, rawInfo, mode, usedGb, usedTouched, totalGb, expireDate]);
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
    if (draft?.req) void runSave(draft.req);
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

  return (
    <AnimatedModal open={Boolean(profile)} onClose={close} aria-label="流量与到期校准" panelClassName="max-w-[544px]">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <header className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[20px] font-semibold text-zinc-100">流量与到期校准</h2>
            {profile && (
              <p title={cleanLabel(profile.name)} className="mt-0.5 truncate text-[12px] text-zinc-500">
                {cleanLabel(profile.name)}
              </p>
            )}
          </div>
          <IconButton label="关闭" disabled={submitting} onClick={close} icon={<X size={16} />} />
        </header>

        <div aria-live="polite" className="flex gap-5 rounded-2xl border border-hairline bg-well px-4 py-3">
          <Usage info={rawInfo} />
          <div className="w-px bg-hairline" />
          <Usage adjusted info={draft?.info} invalid={Boolean(draft?.error)} />
        </div>

        <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-3.5 text-[13px] text-zinc-300">
          <div className="flex flex-col gap-1.5">
            <span className="text-[14px] font-medium text-zinc-100">计费方式</span>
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

          <div className="grid grid-cols-[1fr_1fr_1.24fr] gap-3">
            {(
              [
                [
                  "已用流量",
                  usedGb,
                  "自动计算",
                  (v: string) => {
                    setUsedTouched(true);
                    setUsedGb(v);
                  },
                ],
                ["总配额", totalGb, rawInfo?.total ? formatGbInput(rawInfo.total) : "未提供", setTotalGb],
              ] as const
            ).map(([label, value, placeholder, change]) => (
              <label key={label} className="flex min-w-0 flex-col gap-1.5">
                <span>{label}</span>
                <span className="relative">
                  <input
                    aria-label={label}
                    type="text"
                    inputMode="decimal"
                    className="ui-field h-10 w-full font-mono-num"
                    style={{ paddingRight: "36px" }}
                    placeholder={placeholder}
                    value={value}
                    onChange={(e) => {
                      change(e.target.value);
                      setError(null);
                    }}
                  />
                  <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[12px] text-zinc-400">
                    GB
                  </span>
                </span>
              </label>
            ))}
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="quota-expiry">到期日</label>
                {expireDate && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpireDate("");
                      setError(null);
                    }}
                    className="text-[12px] text-zinc-400 hover:text-zinc-100"
                  >
                    清空
                  </button>
                )}
              </div>
              <input
                id="quota-expiry"
                type="date"
                className="ui-field h-10 w-full min-w-0 font-mono-num"
                value={expireDate}
                onChange={(e) => {
                  setExpireDate(e.target.value);
                  setError(null);
                }}
              />
            </div>
          </div>
          <p className="text-[12px] text-zinc-400">已用流量留空自动计算，配额与日期留空沿用订阅。到期仅在本机提醒。</p>
        </fieldset>
        {(draft?.error || error) && (
          <div role="alert" className="text-[13px] text-rose-300">
            {draft?.error || error}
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
            <button type="submit" disabled={submitting || !draft?.req} className="lg-cta h-10 rounded-xl px-5 text-[13px] font-medium disabled:opacity-50">
              {submitting ? "正在保存…" : "保存"}
            </button>
          </div>
        </footer>
      </form>
    </AnimatedModal>
  );
};
