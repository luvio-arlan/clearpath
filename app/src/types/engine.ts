export type EnginePhase =
  | "unsupported"
  | "notInstalled"
  | "needsUpdate"
  | "installing"
  | "stopped"
  | "starting"
  | "running"
  | "recovering"
  | "failed";

export type EngineMode = "rule" | "global" | "direct";

export interface EngineStatus {
  phase: EnginePhase;
  mode: EngineMode | string;
  helperVersion: string | null;
  /** Installed network service predates this app build (still compatible). */
  updateAvailable: boolean;
  restarts: number;
  lastError: string | null;
  startedAtMs: number | null;
  profileId: string | null;
  profileName: string | null;
}
