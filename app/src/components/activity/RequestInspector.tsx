import { useEffect, useRef, useState, type FC } from "react";
import { ArrowUpRight, Eraser, FileUp, LockKeyhole, Square } from "lucide-react";
import { reportError } from "../../lib/report";
import { api, isTauriRuntime } from "../../lib/tauri";
import { formatBytes } from "../../lib/format";
import { advice, FILE_LIMIT, parseArchive, type RecordRow } from "../../lib/inspection";
import { ConfirmModal } from "../AnimatedModal";
import { PillButton } from "../ui/Primitives";
import { PaneHeader, type ActivityPane } from "./PaneHeader";

const userError = (e: unknown) => (typeof e === "string" ? e : e instanceof Error && e.name === "Error" ? e.message : "无法读取本次测试");
const ms = (v: number | null) => (v === null ? "—" : `${v} ms`);
const size = (v: number | null) => (v === null ? "—" : formatBytes(v));

const Detail: FC<{ row: RecordRow }> = ({ row }) => {
  const ws = row.kind === "WebSocket";
  const meta = [
    [row.end === "archive" ? "等待响应" : "响应头", ms(row.headersMs)],
    [ws ? "首条消息" : row.kind === "SSE" ? "首个事件" : "首块数据", ms(row.firstMs)],
    ["总时长", ms(row.durationMs)],
    ["数据量", size(row.bytes)],
    [ws ? "消息" : row.kind === "SSE" ? "事件" : "数据块", row.count ?? "—"],
  ];
  return (
    <div className="min-w-0 flex-1 overflow-auto px-5 py-4">
      <div className="flex flex-wrap items-baseline gap-2 text-[13px] text-zinc-400">
        <strong className="text-[16px] text-zinc-100">
          {row.method} · {row.kind}
        </strong>
        <span className={row.status >= 400 || !row.status ? "text-rose-400" : "text-emerald-400"}>{row.status || "无状态"}</span>
        <span>{row.version}</span>
        {row.closeCode && <span>关闭码 {row.closeCode}</span>}
      </div>
      <dl className="my-4 grid grid-cols-5 gap-1 border-y border-hairline py-3">
        {meta.map(([key, v]) => (
          <div key={key} className="min-w-0">
            <dt className="truncate text-[11.5px] text-zinc-500">{key}</dt>
            <dd className="mt-1 truncate text-[13px] font-medium tabular-nums text-zinc-100" title={String(v)}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] leading-5 text-zinc-300">{advice(row)}</p>
      {row.events.length > 0 && (
        <div className="mt-5">
          <div className="mb-2 flex justify-between text-[12px] text-zinc-500">
            <span>时间线{(row.count ?? 0) > 40 ? " · 前 40 条" : ""}</span>
            <span>{ws && row.end === "archive" ? "相对首条消息" : "相对请求开始"}</span>
          </div>
          {row.events.map((e, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: The event ordinal is fixed for an immutable capture, even with identical timestamps.
            <div key={`${e.kind}-${i + 1}`} className="flex items-center gap-3 border-t border-hairline py-2 text-[12px] tabular-nums text-zinc-300">
              <span className="w-6 text-zinc-500">{i + 1}</span>
              <span>{e.kind}</span>
              <span className="ml-auto">{size(e.bytes)}</span>
              <span className="w-20 text-right">{ms(e.ms)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const RequestInspector: FC<{ onPane: (p: ActivityPane) => void; onToast: (msg: string) => void }> = ({ onPane, onToast }) => {
  const [query, setQuery] = useState("");
  const [address, setAddress] = useState("");
  const [source, setSource] = useState<"live" | File | null>(null);
  const [rows, setRows] = useState<RecordRow[]>([]);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const current = useRef<number | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (current.current !== null) void api.stopInspection(current.current).catch(reportError("inspect.cancel"));
    };
  }, []);
  const reset = () => {
    setAddress("");
    setRows([]);
    setQuery("");
    setSelected(0);
  };
  const run = async () => {
    if (!source || busy) return;
    setBusy(true);
    reset();
    try {
      if (source === "live") {
        const id = crypto.getRandomValues(new Uint32Array(1))[0] ?? 1;
        current.current = id;
        const data = await api.inspectRequest(address.trim(), id);
        if (active.current) setRows([{ ...data, index: 1, method: "GET" }]);
      } else {
        const text = await source.text();
        const data = parseArchive(text);
        if (active.current) setRows(data);
      }
    } catch (e) {
      if (active.current) onToast(userError(e));
    } finally {
      current.current = null;
      if (active.current) setBusy(false);
    }
  };
  const terms = query.trim().toLowerCase().split(/\s+/);
  const filtered = rows.filter((r) => terms.every((t) => `${r.index} ${r.kind} ${r.version} ${r.method} ${r.status}`.toLowerCase().includes(t)));
  const row = filtered.find((r) => r.index === selected) ?? filtered[0];
  return (
    <>
      <PaneHeader pane="inspect" onPane={onPane} query={query} onQuery={setQuery} placeholder="协议、方法或状态码">
        <PillButton onClick={reset} icon={<Eraser size={14} />} disabled={busy || (!rows.length && !address && !query)}>
          清除
        </PillButton>
      </PaneHeader>
      <div className="flex shrink-0 items-center gap-2">
        <input
          type="text"
          aria-label="测试地址"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={2048}
          placeholder="https:// 或 wss:// 测试地址"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          disabled={busy}
          className="ui-field min-w-0 flex-1 text-[13px]"
        />
        {busy ? (
          <PillButton
            disabled={current.current === null}
            onClick={() => {
              if (current.current !== null) void api.stopInspection(current.current).catch(() => onToast("停止失败"));
            }}
            icon={<Square size={13} />}
          >
            停止
          </PillButton>
        ) : (
          <PillButton
            icon={<ArrowUpRight size={15} />}
            disabled={!address.trim()}
            onClick={() => (isTauriRuntime() ? setSource("live") : onToast("请在桌面版发起请求，预览可导入本地 HAR"))}
          >
            单次测试
          </PillButton>
        )}
        <input
          hidden
          type="file"
          ref={file}
          accept=".har,.json"
          onChange={(e) => {
            const archive = e.target.files?.[0];
            e.target.value = "";
            if (!archive) return;
            if (archive.size > FILE_LIMIT) {
              onToast("HAR 文件超过 4 MiB");
              return;
            }
            setSource(archive);
          }}
        />
        <PillButton icon={<FileUp size={14} />} disabled={busy} onClick={() => file.current?.click()}>
          导入 HAR
        </PillButton>
      </div>
      <section className="glass-card flex min-h-0 flex-1 overflow-hidden rounded-2xl" aria-label="请求摘要">
        {!row ? (
          <div role="status" className="m-auto max-w-[430px] px-5 py-6 text-center">
            <LockKeyhole className="mx-auto mb-4 text-zinc-400" size={27} strokeWidth={1.5} />
            <h3 className="text-[16px] font-semibold text-zinc-100">{busy ? "正在采样…" : rows.length ? "没有匹配的请求" : "未采集流量"}</h3>
            <p className="mt-2 text-[13px] leading-[21px] text-zinc-400">
              {busy
                ? "最多 12 秒或 1 MiB，离开此页即停止。"
                : rows.length
                  ? "调整关键词或清空搜索。"
                  : "输入已授权的测试地址，或导入浏览器导出的 HAR，查看响应耗时、SSE 事件或 WebSocket 消息。"}{" "}
            </p>
            {!busy && !rows.length && <p className="mt-3 text-[12px] leading-5 text-zinc-500">HTTP 和 WS 仅限本机回环地址。无需安装证书。</p>}
          </div>
        ) : (
          <>
            {rows.length > 1 && (
              <div className="w-[29%] shrink-0 overflow-auto border-r border-hairline p-2">
                {filtered.map((r) => (
                  <button
                    key={r.index}
                    type="button"
                    aria-pressed={r.index === row.index}
                    onClick={() => setSelected(r.index)}
                    className={`block w-full rounded-lg px-3 py-2 text-left text-[12px] hover:bg-hover ${r.index === row.index ? "bg-fill text-zinc-100" : "text-zinc-400"}`}
                  >
                    <span className="block truncate">
                      #{r.index} · {r.kind}
                    </span>
                    <span className="block truncate text-zinc-500">
                      {r.method} · {r.status || "—"} · {ms(r.durationMs)}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <Detail key={row.index} row={row} />
          </>
        )}
      </section>
      <p className="shrink-0 text-[12px] text-zinc-500">仅在本页保留摘要，离开即清除。不会记录地址、请求头或正文，也不会发送给 AI。</p>
      <ConfirmModal
        open={source !== null}
        title={source === "live" ? "确认授权单次测试？" : "确认导入已授权的测试记录？"}
        message={
          source === "live"
            ? "仅对上方地址发起一次 GET 或 WebSocket 握手，最多 12 秒或 1 MiB。不携带 Cookie，不跟随重定向。请确认地址不含密钥。"
            : "在本机解析所选 HAR，最多 4 MiB、200 条记录。仅保留脱敏摘要，不会重放请求。"
        }
        confirmLabel={source === "live" ? "授权并测试" : "授权并导入"}
        onConfirm={() => void run()}
        onClose={() => setSource(null)}
      />
    </>
  );
};
export default RequestInspector;
