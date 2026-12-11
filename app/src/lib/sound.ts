export type SoundCue = "tap" | "on" | "off" | "success" | "error";

export interface SoundTarget {
  role: string | null;
  checked: string | null;
  disabled: boolean;
  optOut: boolean;
}

const STORAGE_KEY = "clearpath.ui-sounds";
const CLICKABLE = "button,[role=switch],[role=tab],[role=radio],[role=menuitem],[role=option],a[href],summary";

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
  tap: [{ freq: 2350, at: 0, decay: 0.07, gain: 0.05 }],
  on: [
    { freq: 1568, at: 0, decay: 0.09, gain: 0.05 },
    { freq: 2349, at: 0.05, decay: 0.14, gain: 0.045 },
  ],
  off: [
    { freq: 2093, at: 0, decay: 0.08, gain: 0.045 },
    { freq: 1397, at: 0.05, decay: 0.12, gain: 0.04 },
  ],
  success: [
    { freq: 1760, at: 0, decay: 0.16, gain: 0.04 },
    { freq: 2217, at: 0.06, decay: 0.18, gain: 0.035 },
    { freq: 2637, at: 0.12, decay: 0.32, gain: 0.04 },
  ],
  error: [
    { freq: 784, at: 0, decay: 0.1, gain: 0.05 },
    { freq: 622, at: 0.08, decay: 0.16, gain: 0.05 },
  ],
};

export function cueFor(t: SoundTarget): SoundCue | null {
  if (t.disabled || t.optOut) return null;
  if (t.role === "switch") return t.checked === "true" ? "off" : "on";
  return "tap";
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
  } catch {
    /* 私有存储不可写时保持默认 */
  }
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let lastAt = 0;

function audio(): { ctx: AudioContext; out: GainNode } | null {
  if (typeof window === "undefined" || typeof window.AudioContext !== "function") return null;
  if (!ctx) {
    ctx = new window.AudioContext({ latencyHint: "interactive" });
    master = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 500;
    master.connect(hp).connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume();
  return master ? { ctx, out: master } : null;
}

function strike({ ctx, out }: { ctx: AudioContext; out: GainNode }, note: Note, t0: number) {
  for (const [ratio, amp, decayScale] of PARTIALS) {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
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

export function playCue(cue: SoundCue) {
  if (!soundsEnabled() || document.visibilityState === "hidden") return;
  const now = performance.now();
  if (cue === "tap" && now - lastAt < 40) return;
  lastAt = now;
  const a = audio();
  if (!a) return;
  const t0 = a.ctx.currentTime + 0.005;
  for (const note of CUES[cue]) strike(a, note, t0);
}

function targetOf(el: Element | null): SoundTarget | null {
  const hit = el?.closest(CLICKABLE);
  if (!hit) return null;
  return {
    role: hit.getAttribute("role"),
    checked: hit.getAttribute("aria-checked"),
    disabled: hit.matches(":disabled,[aria-disabled=true]"),
    optOut: hit.closest("[data-sound=off]") !== null,
  };
}

let installed = false;

/** 全局委托：按下即响（比 click 更跟手），键盘触发的 click（detail=0）补响。 */
export function installUiSounds() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const fire = (el: EventTarget | null) => {
    const target = targetOf(el instanceof Element ? el : null);
    const cue = target && cueFor(target);
    if (cue) playCue(cue);
  };
  document.addEventListener("pointerdown", (e) => e.button === 0 && fire(e.target), { capture: true, passive: true });
  document.addEventListener("click", (e) => e.detail === 0 && fire(e.target), { capture: true, passive: true });
}
