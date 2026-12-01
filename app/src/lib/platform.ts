import type { PlatformInfo } from "../types/telemetry";

export function detectBrowserPlatform(
  search?: string,
  userAgent?: string
): PlatformInfo {
  const qs = search ?? (typeof window !== "undefined" ? window.location.search : "");
  const param = new URLSearchParams(qs).get("platform")?.toLowerCase();
  if (param === "windows" || param === "win") {
    return {
      os: "windows",
      arch: "x86_64",
      framelessWindow: true,
      supportsTrayTitle: false,
    };
  }
  if (param === "macos" || param === "mac") {
    return {
      os: "macos",
      arch: "aarch64",
      framelessWindow: false,
      supportsTrayTitle: true,
    };
  }
  if (param === "linux") {
    return {
      os: "linux",
      arch: "x86_64",
      framelessWindow: false,
      supportsTrayTitle: false,
    };
  }

  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (/Windows|Win64|WOW64/i.test(ua)) {
    return {
      os: "windows",
      arch: /ARM64/i.test(ua) ? "aarch64" : "x86_64",
      framelessWindow: true,
      supportsTrayTitle: false,
    };
  }
  if (/Linux/i.test(ua) && !/Android/i.test(ua)) {
    return {
      os: "linux",
      arch: /aarch64|arm64/i.test(ua) ? "aarch64" : "x86_64",
      framelessWindow: false,
      supportsTrayTitle: false,
    };
  }
  return {
    os: "macos",
    arch: "aarch64",
    framelessWindow: false,
    supportsTrayTitle: true,
  };
}

export function isWindowsPlatform(info: PlatformInfo | null | undefined): boolean {
  return info?.os.toLowerCase() === "windows";
}
