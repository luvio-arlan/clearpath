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

export interface ProxyNode {
  name: string;
  /** "group" for nested auto / fallback groups, otherwise the protocol. */
  kind: string;
  /** Last measured delay; 0 means the last test failed, null means never tested. */
  delayMs: number | null;
  flag: string;
  region: string;
}

export interface ProxyCatalog {
  connected: boolean;
  group: string | null;
  now: string | null;
  leaf: string | null;
  nodes: ProxyNode[];
}
