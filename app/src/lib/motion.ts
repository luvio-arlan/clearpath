const QUERY = "(prefers-reduced-motion: reduce)";
const supported = () => typeof window !== "undefined" && typeof window.matchMedia === "function";

/** 系统「减少动态效果」：动画与平滑滚动跳过过渡，直接进入可读的终态。 */
export function prefersReducedMotion(): boolean {
  return supported() && window.matchMedia(QUERY).matches;
}

export function subscribeReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (!supported()) return () => {};
  const query = window.matchMedia(QUERY);
  const handler = (event: MediaQueryListEvent) => onChange(event.matches);
  query.addEventListener?.("change", handler);
  return () => query.removeEventListener?.("change", handler);
}
