export interface DesktopBackupInfo {
  name: string;
  size: number;
  createdAt: string;
  reason: string;
}

export interface DesktopDataInfo {
  appVersion: string;
  dataDir: string;
  defaultDataDir?: string;
  isCustomDataDir?: boolean;
  lastActivation?: { dataDir: string; at: string } | null;
  databasePath: string;
  backupsDir: string;
  databaseSize: number;
  backups: DesktopBackupInfo[];
}

export interface DesktopFileToken {
  token: string;
  name: string;
}

export interface DesktopProfile {
  id: string;
  name: string;
  email: string | null;
}

export interface DesktopInspectResult {
  ok: boolean;
  sha256: string;
  size: number;
  profiles: DesktopProfile[];
  migrationNames: string[];
  encryptedSecretCount: number;
  needsProfileSelection: boolean;
}

export interface DesktopBridge {
  isDesktop: true;
  setTheme: (theme: "system" | "light" | "dark") => Promise<void>;
  chooseDataDirectory: () => Promise<{ status: "ok" | "cancelled"; dataDir?: string }>;
  switchDataDirectory: () => Promise<{ status: "ok" | "cancelled"; dataDir?: string }>;
  openDataDirectory: () => Promise<void>;
  openReportsDirectory: () => Promise<void>;
  openReport: (reportId: string) => Promise<void>;
  onBeforeClose: (listener: (purpose: "quit" | "maintenance") => Promise<void>, onFinished?: () => void) => () => void;
  getDataInfo: () => Promise<DesktopDataInfo>;
  chooseDataFile: () => Promise<DesktopFileToken | null>;
  inspectDataFile: (token: string) => Promise<DesktopInspectResult>;
  backupNow: () => Promise<{ file: string; meta: { createdAt: string } }>;
  importDataFile: (payload: { token: string; profileId?: string; copySecretKey?: boolean }) => Promise<{
    status: "ok" | "needs_profile_selection" | "cancelled";
    profiles?: DesktopProfile[];
    secretKeyCopied?: boolean;
    secretKeyInvalid?: boolean;
  }>;
  restoreDataFile: (payload: { token: string }) => Promise<{ status: "ok" | "cancelled" }>;
  clearData: (payload: { confirmed: boolean; locale?: "zh-CN" | "en" }) => Promise<{ status: "ok" | "cancelled"; removedDir?: string }>;
}

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { mianjingbaoDesktop?: DesktopBridge }).mianjingbaoDesktop;
  return bridge?.isDesktop ? bridge : null;
}
