import { isImeKey } from "../../lib/shortcuts";
import type React from "react";
import { useMemo, useState } from "react";
import { Plus, ShieldCheck, X } from "lucide-react";
import type { CustomConfig } from "../../types/subscription";
import { mergeBypass, mergeFakeIpFilter, parseFakeIpInput } from "../../lib/bypass";
import { FormSection, IconTile } from "../ui/Controls";

interface FakeIpWhitelistSectionProps {
  config: CustomConfig;
  onChange: (partial: Partial<CustomConfig>) => Promise<boolean>;
  onToast?: (msg: string) => void;
}

export const FakeIpWhitelistSection: React.FC<FakeIpWhitelistSectionProps> = ({ config, onChange, onToast }) => {
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const parsed = useMemo(() => parseFakeIpInput(draft), [draft]);
  const validFilters = parsed.flatMap((r) => (r.filter ? [r.filter] : []));
  const validCidrs = parsed.flatMap((r) => (r.cidrBypass ? [r.cidrBypass] : []));
  const errors = parsed.filter((r) => r.error);
  const preview = parsed.slice(0, 20);
  const validTotal = validFilters.length + validCidrs.length;

  const commit = async () => {
    if (!validTotal || adding) return;
    const patch: Partial<CustomConfig> = {};
    if (validFilters.length > 0) {
      patch.fakeIpFilter = mergeFakeIpFilter(config.fakeIpFilter, validFilters);
    }
    if (validCidrs.length > 0) {
      patch.bypass = mergeBypass(config.bypass, validCidrs);
    }
    const addedFilters = (patch.fakeIpFilter ?? config.fakeIpFilter).length - config.fakeIpFilter.length;
    const addedCidrs = (patch.bypass ?? config.bypass).length - config.bypass.length;
    if (!addedFilters && !addedCidrs) return onToast?.("条目已在白名单中");
    setAdding(true);
    try {
      if (!(await onChange(patch))) return;
      setDraft((current) => (current === draft ? errors.map((r) => r.raw).join(" ") : current));
      if (addedCidrs) {
        const hint = addedFilters ? `已添加 ${addedFilters} 条域名，` : "";
        onToast?.(`${hint}${addedCidrs} 条 IP 或网段已加入 TUN 绕过白名单`);
      }
    } finally {
      setAdding(false);
    }
  };

  const remove = (item: string) => {
    onChange({ fakeIpFilter: config.fakeIpFilter.filter((f) => f !== item) });
  };

  return (
    <FormSection
      title="Fake-IP 白名单"
      accessory={
        <span className="text-[12px] text-zinc-500">{config.fakeIpFilter.length > 0 ? `${config.fakeIpFilter.length} 条域名规则` : "命中后返回真实 IP"}</span>
      }
      footer="命中域名不分配 198.18.x.x 假地址、直接解析真实 IP（保留原有代理分流）；粘贴公司 IP 或网段会自动加入下方 TUN 绕过白名单。"
    >
      <div className="ui-row space-y-2.5 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <IconTile tone="bg-emerald-500">
            <ShieldCheck className="h-[15px] w-[15px]" />
          </IconTile>
          <input
            type="text"
            aria-label="添加 Fake-IP 白名单"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isImeKey(e.nativeEvent)) {
                e.preventDefault();
                commit();
              }
            }}
            placeholder="域名、通配符或公司 IP 段，如 *.corp.com、+.internal.net、10.20.0.0/16"
            className="ui-field !h-9 min-w-0 flex-1 font-mono-num text-[13px]"
          />
          <button
            type="button"
            disabled={!validTotal || adding}
            onClick={commit}
            className="lg-glass-pill inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl px-4 text-[13px] font-medium text-zinc-100 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            添加{validTotal > 1 ? ` ${validTotal}` : ""}
          </button>
        </div>

        {parsed.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {preview.map((r, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: 按位置渲染（时间槽、日志行、可重复的输入），位置就是身份
                key={`${r.raw}-${i}`}
                className={`inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11.5px] ${
                  r.filter ? "bg-emerald-500/12 text-emerald-300" : r.cidrBypass ? "bg-sky-500/12 text-sky-300" : "bg-rose-500/12 text-rose-300"
                }`}
              >
                <span className="truncate font-mono-num">{r.filter ?? r.cidrBypass?.value ?? r.raw}</span>
                <span className="text-zinc-400">{r.filter ? "跳过 Fake-IP" : r.cidrBypass ? "IP 段 → 自动加入 TUN 绕过" : r.error}</span>
              </span>
            ))}
            {parsed.length > preview.length && (
              <span className="self-center text-[11.5px] text-zinc-400">另有 {parsed.length - preview.length} 条，将一并校验</span>
            )}
          </div>
        )}
        {errors.length > 0 && validTotal > 0 && <div className="text-[11.5px] text-zinc-500">{errors.length} 条格式不完整，添加后会保留以便修改</div>}
      </div>

      {config.fakeIpFilter.length > 0 && (
        <div className="ui-row flex flex-wrap gap-2 px-3.5 py-3">
          {config.fakeIpFilter.map((item) => (
            <span
              key={item}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-hairline bg-well px-3 py-1 font-mono-num text-[12px] text-zinc-200"
            >
              <span className="truncate">{item}</span>
              <button
                type="button"
                aria-label={`移除 Fake-IP 白名单 ${item}`}
                onClick={() => remove(item)}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-hover hover:text-zinc-100"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </FormSection>
  );
};
