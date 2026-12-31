import type React from "react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportError } from "../lib/report";

const AlertGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </svg>
);

const RotateGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

interface ErrorBoundaryProps {
  children: ReactNode;
  /** 变化时清除崩溃状态，例如切换页面或重新打开浮窗。 */
  resetKey?: string | number | null;
  /** 紧凑样式用于托盘浮窗，空间不足以显示完整卡片。 */
  compact?: boolean;
  title?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * 单个视图崩溃时只替换该区域为可恢复卡片，而不是让整个 WebView 白屏。
 * 错误会写入 clearpath.log，便于事后定位。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    const where = info.componentStack
      ?.split("\n")
      .find((line) => line.trim())
      ?.trim();
    reportError("ui.crash")(where ? `${error.message} (${where})` : error.message);
  }

  override componentDidUpdate(prev: ErrorBoundaryProps): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private retry = () => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const compact = this.props.compact === true;
    return (
      <div
        role="alert"
        className={`glass-card flex flex-col items-center justify-center rounded-2xl text-center ${compact ? "h-full gap-2 px-5" : "min-h-[320px] gap-3 px-8 py-12"}`}
      >
        <span className={`flex items-center justify-center rounded-full bg-fill text-[var(--state-warn)] ${compact ? "h-9 w-9" : "h-11 w-11"}`}>
          <AlertGlyph className={compact ? "h-4 w-4" : "h-5 w-5"} />
        </span>
        <div className={`font-semibold text-[var(--ink-primary)] ${compact ? "text-[13px]" : "text-[15px]"}`}>
          {this.props.title ?? (compact ? "面板暂时无法显示" : "这个页面暂时无法显示")}
        </div>
        <p className={`max-w-[360px] leading-relaxed text-[var(--ink-muted)] ${compact ? "text-[11.5px]" : "text-[12.5px]"}`}>
          其他功能不受影响，错误已记录到本机日志。
        </p>
        <button
          type="button"
          onClick={this.retry}
          className="lg-glass-pill mt-1 inline-flex h-8 items-center gap-1.5 rounded-[10px] px-3.5 text-[12px] font-medium text-[var(--ink-primary)]"
        >
          <RotateGlyph className="h-3.5 w-3.5" />
          重新加载
        </button>
      </div>
    );
  }
}

/** 根级兜底：整个壳层崩溃时仍能给出重载入口。 */
export const RootCrashFallback: React.FC<{ error: Error | null }> = ({ error }) => (
  <div className="flex h-screen w-screen items-center justify-center bg-transparent p-6">
    <div role="alert" className="glass-card flex max-w-[420px] flex-col items-center gap-3 rounded-2xl px-8 py-10 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-fill text-[var(--state-warn)]">
        <AlertGlyph className="h-5 w-5" />
      </span>
      <div className="text-[15px] font-semibold text-[var(--ink-primary)]">界面加载失败</div>
      <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
        {error?.message ? `已记录：${error.message}` : "已记录到本机日志，重新加载通常即可恢复。"}
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="lg-cta mt-1 inline-flex h-9 items-center gap-1.5 rounded-[10px] px-4 text-[12.5px] font-medium"
      >
        <RotateGlyph className="h-3.5 w-3.5" />
        重新加载界面
      </button>
    </div>
  </div>
);
