import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

export function useTransientFlag(duration = 2000, scope?: string | null | boolean) {
  const [active, setActive] = useState(false);
  const scopeKey = useMemo(() => ({ scope, duration }), [scope, duration]);
  const activeKey = useRef<typeof scopeKey | null>(null);
  const timer = useRef(0);
  useLayoutEffect(() => {
    activeKey.current = scopeKey;
    setActive(false);
    return () => {
      activeKey.current = null;
      window.clearTimeout(timer.current);
    };
  }, [scopeKey]);
  const flash = useCallback(() => {
    if (activeKey.current !== scopeKey) return;
    window.clearTimeout(timer.current);
    setActive(true);
    timer.current = window.setTimeout(() => setActive(false), scopeKey.duration);
  }, [scopeKey]);
  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    setActive(false);
  }, []);
  return [active, flash, clear] as const;
}
