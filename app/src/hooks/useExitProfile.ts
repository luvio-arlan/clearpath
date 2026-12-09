import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauriRuntime, subscribeEvent } from "../lib/tauri";
import type { ExitProfileSnapshot } from "../types/engine";

async function previewProfile(): Promise<ExitProfileSnapshot> {
  const { buildPreviewExitProfile } = await import("../lib/preview");
  return buildPreviewExitProfile();
}

export function useExitProfile(triggerKey: string) {
  const [profile, setProfile] = useState<ExitProfileSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const seq = useRef(0);

  const probe = useCallback(async (force: boolean) => {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const next = isTauriRuntime()
        ? await api.probeExitProfile(force)
        : await new Promise<ExitProfileSnapshot>((resolve) =>
            window.setTimeout(() => void previewProfile().then(resolve), force ? 360 : 80)
          );
      if (alive.current && seq.current === id) {
        setProfile(next);
        if (next.error) setError(next.error);
      }
    } catch (e) {
      if (alive.current && seq.current === id) {
        setError(typeof e === "string" ? e : "出口画像探测失败");
      }
    } finally {
      if (alive.current && seq.current === id) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    let unlisten: (() => void) | null = null;
    if (isTauriRuntime()) {
      subscribeEvent<ExitProfileSnapshot | null>("cockpit://exit-profile-updated", (next) => {
        if (!alive.current) return;
        if (next) {
          setProfile(next);
          setError(next.error);
        } else {
          window.setTimeout(() => {
            if (alive.current) void probe(false);
          }, 420);
        }
      })
        .then((fn) => {
          if (alive.current) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    }
    return () => {
      alive.current = false;
      unlisten?.();
    };
  }, [probe]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (alive.current) void probe(false);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [triggerKey, probe]);

  return {
    profile,
    loading,
    error,
    refresh: () => probe(true),
  };
}
