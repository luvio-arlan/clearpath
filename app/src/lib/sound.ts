export type SoundCue = "tap" | "on" | "off" | "success" | "error";
import { reportError } from "./report.ts";

export interface SoundTarget {
  role: string | null;
  checked: string | null;
  disabled: boolean;
  optOut: boolean;
}

export interface PlayCueOptions {
  fromGesture?: boolean;
}

const STORAGE_KEY = "clearpath.ui-sounds";
const CLICKABLE =
  "button,[role=switch],[role=checkbox],[role=tab],[role=radio],[role=menuitem],[role=option],a[href],summary,[data-sound-cue]";

// 玻璃/瓷片的非谐泛音比（自由梁振动模态），比纯正弦更「脆」。
const PARTIALS: ReadonlyArray<readonly [ratio: number, gain: number, decay: number]> = [
  [1, 1, 1],
  [2.76, 0.32, 0.55],
  [5.4, 0.12, 0.3],
];

interface Note {
  freq: number;
  at: number;
  decay: number;
  gain: number;
}

const CUES: Record<SoundCue, Note[]> = {
  tap: [{ freq: 2200, at: 0, decay: 0.085, gain: 0.105 }],
  on: [
    { freq: 1568, at: 0, decay: 0.1, gain: 0.1 },
    { freq: 2349, at: 0.05, decay: 0.15, gain: 0.095 },
  ],
  off: [
    { freq: 2093, at: 0, decay: 0.09, gain: 0.095 },
    { freq: 1397, at: 0.05, decay: 0.13, gain: 0.085 },
  ],
  success: [
    { freq: 1760, at: 0, decay: 0.17, gain: 0.085 },
    { freq: 2217, at: 0.06, decay: 0.19, gain: 0.08 },
    { freq: 2637, at: 0.12, decay: 0.32, gain: 0.09 },
  ],
  error: [
    { freq: 784, at: 0, decay: 0.11, gain: 0.1 },
    { freq: 622, at: 0.08, decay: 0.17, gain: 0.1 },
  ],
};

export function cueFor(t: SoundTarget): SoundCue | null {
  if (t.disabled || t.optOut) return null;
  if (t.role === "switch" || t.role === "checkbox") return t.checked === "true" ? "off" : "on";
  return "tap";
}

export function shouldPlayCue(enabled: boolean, visibilityState: string, fromGesture: boolean): boolean {
  if (!enabled) return false;
  // 非激活 NSPanel 托盘浮窗与刚唤起窗口的 visibilityState 可能暂为 hidden，用户手势点击不得被吞音。
  return fromGesture || visibilityState !== "hidden";
}

export function needsAudioResume(state: string): boolean {
  return state !== "running" && state !== "closed";
}

export function isAudioClockStalled(
  state: string,
  nowMs: number,
  lastPlayWallMs: number,
  currentTime: number,
  lastPlayAudioTime: number,
): boolean {
  return (
    state === "running" &&
    lastPlayWallMs > 0 &&
    nowMs - lastPlayWallMs > 700 &&
    currentTime <= lastPlayAudioTime
  );
}

function resolveTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if ("parentElement" in target) {
    const parent = (target as { parentElement?: unknown }).parentElement;
    if (typeof Element !== "undefined" && parent instanceof Element) return parent;
  }
  return null;
}

export function soundsEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSoundsEnabled(on: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch (err) {
    reportError("sound.persist-pref")(err);
  }
}

type AudioCtor = typeof AudioContext;

function audioCtor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return typeof w.AudioContext === "function"
    ? w.AudioContext
    : typeof w.webkitAudioContext === "function"
      ? w.webkitAudioContext
      : null;
}

export type NativeSoundPlayer = (cue: SoundCue) => Promise<boolean>;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let lastTapAt = 0;
let lastPlayWallMs = 0;
let lastPlayAudioTime = -1;
let audioNeedsReset = false;
let nativePlayer: NativeSoundPlayer | null = null;

export function setNativeSoundPlayer(player: NativeSoundPlayer | null) {
  nativePlayer = player;
}

function resetAudio() {
  const prev = ctx;
  ctx = null;
  master = null;
  lastPlayWallMs = 0;
  lastPlayAudioTime = -1;
  audioNeedsReset = false;
  if (prev && prev.state !== "closed") {
    void prev.close().catch(reportError("sound.close-context"));
  }
}

function createAudio(): { ctx: AudioContext; out: GainNode } | null {
  const Ctor = audioCtor();
  if (!Ctor) return null;
  try {
    const next = new Ctor({ latencyHint: "interactive" });
    const out = next.createGain();
    out.gain.value = 1;
    const hp = next.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 420;
    out.connect(hp).connect(next.destination);
    ctx = next;
    master = out;
    lastPlayWallMs = 0;
    lastPlayAudioTime = -1;
    audioNeedsReset = false;
    return { ctx: next, out };
  } catch {
    return null;
  }
}

function ensureAudio(): { ctx: AudioContext; out: GainNode } | null {
  const now = performance.now();
  if (
    ctx &&
    (audioNeedsReset ||
      ctx.state === "closed" ||
      isAudioClockStalled(ctx.state, now, lastPlayWallMs, ctx.currentTime, lastPlayAudioTime))
  ) {
    resetAudio();
  }
  if (!ctx || !master) return createAudio();
  return { ctx, out: master };
}

function strike({ ctx: audioCtx, out }: { ctx: AudioContext; out: GainNode }, note: Note, t0: number) {
  for (const [ratio, amp, decayScale] of PARTIALS) {
    const osc = audioCtx.createOscillator();
    const env = audioCtx.createGain();
    const start = t0 + note.at;
    const end = start + note.decay * decayScale;
    osc.type = "sine";
    osc.frequency.value = note.freq * ratio;
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(note.gain * amp, start + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(env).connect(out);
    osc.start(start);
    osc.stop(end + 0.02);
  }
}

function emitCue(a: { ctx: AudioContext; out: GainNode }, cue: SoundCue, headroomSec: number) {
  if (a.ctx.state === "closed") return;
  const t0 = a.ctx.currentTime + headroomSec;
  for (const note of CUES[cue]) strike(a, note, t0);
  lastPlayWallMs = performance.now();
  lastPlayAudioTime = a.ctx.currentTime;
}

function resumeWithFallback(
  a: { ctx: AudioContext; out: GainNode },
  onReady: (ready: { ctx: AudioContext; out: GainNode }) => void,
) {
  let settled = false;
  const finish = (target: { ctx: AudioContext; out: GainNode }) => {
    if (settled || target.ctx.state === "closed") return;
    settled = true;
    onReady(target);
  };
  const fallback = window.setTimeout(() => {
    if (settled || a.ctx.state === "running") return;
    settled = true;
    // 不在 setTimeout（无用户手势）中新建 AudioContext，标记下次手势重建。
    audioNeedsReset = true;
  }, 450);
  void a.ctx
    .resume()
    .then(() => {
      window.clearTimeout(fallback);
      if (a.ctx.state === "running") {
        finish(a);
        return;
      }
      audioNeedsReset = true;
    })
    .catch(() => {
      window.clearTimeout(fallback);
      audioNeedsReset = true;
    });
}

function unlockAudio() {
  if (!soundsEnabled() || nativePlayer) return;
  const a = ensureAudio();
  if (a && needsAudioResume(a.ctx.state)) {
    void a.ctx.resume().catch(reportError("sound.resume-context"));
  }
}

function playWebAudioCue(cue: SoundCue) {
  const a = ensureAudio();
  if (!a) return;
  if (needsAudioResume(a.ctx.state)) {
    resumeWithFallback(a, (ready) => emitCue(ready, cue, 0.015));
    return;
  }
  emitCue(a, cue, 0.004);
}

export function playCue(cue: SoundCue, options?: PlayCueOptions) {
  const fromGesture = Boolean(options?.fromGesture);
  const vis = typeof document === "undefined" ? "visible" : document.visibilityState;
  if (!shouldPlayCue(soundsEnabled(), vis, fromGesture)) return;
  const now = performance.now();
  if (cue === "tap" && now - lastTapAt < 35) return;
  lastTapAt = now;
  if (nativePlayer) {
    void nativePlayer(cue)
      .then((handled) => {
        if (!handled) playWebAudioCue(cue);
      })
      .catch(() => playWebAudioCue(cue));
    return;
  }
  playWebAudioCue(cue);
}

function targetOf(el: EventTarget | null): SoundTarget | null {
  const hit = resolveTargetElement(el)?.closest(CLICKABLE);
  if (!hit) return null;
  return {
    role: hit.getAttribute("role"),
    checked: hit.getAttribute("aria-checked"),
    disabled: hit.matches(":disabled,[aria-disabled=true]"),
    optOut: hit.closest("[data-sound=off]") !== null,
  };
}

let installed = false;

/** 全局委托：macOS 桌面端优先原生 NSSound 避开 WKWebView 静音问题；其余端使用 WebAudio。 */
export function installUiSounds(nativePlay?: NativeSoundPlayer) {
  if (nativePlay) nativePlayer = nativePlay;
  if (installed || typeof document === "undefined") return;
  installed = true;
  const fire = (el: EventTarget | null) => {
    const target = targetOf(el);
    const cue = target && cueFor(target);
    if (cue) playCue(cue, { fromGesture: true });
  };
  document.addEventListener("pointerdown", (e) => e.button === 0 && fire(e.target), { capture: true, passive: true });
  document.addEventListener("mouseup", (e) => e.button === 0 && unlockAudio(), { capture: true, passive: true });
  document.addEventListener("click", (e) => {
    if (e.detail === 0) fire(e.target);
    else unlockAudio();
  }, { capture: true, passive: true });
  document.addEventListener("keydown", () => unlockAudio(), { capture: true, passive: true });
  navigator.mediaDevices?.addEventListener?.("devicechange", () => {
    audioNeedsReset = true;
  });
}
