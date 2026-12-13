import { api, isTauriRuntime } from "./tauri.ts";

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 把放弃处理的失败写进 clearpath.log（预览环境退回 console），scope 只用 ASCII 标识。 */
export function reportError(scope: string): (err: unknown) => void {
  return (err) => {
    const message = describe(err);
    if (!isTauriRuntime()) {
      console.warn(`[${scope}]`, message);
      return;
    }
    api.recordUiError(scope, message).catch((logErr: unknown) => console.warn(`[${scope}]`, message, describe(logErr)));
  };
}

/** 记录失败并返回兜底值，用于「拿不到就用默认」的读取。 */
export function recover<T>(scope: string, fallback: T): (err: unknown) => T {
  const report = reportError(scope);
  return (err) => {
    report(err);
    return fallback;
  };
}
