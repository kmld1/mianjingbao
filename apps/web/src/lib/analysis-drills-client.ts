import type { DrillResult, DrillTask } from "@/lib/types";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { getDrillResults, getDrillResultsForAnalysis, hasDrillResultsCache, removeDrillResults } from "@/lib/storage";

const LEGACY_ID_PATTERN = /^(.*)-drill-(\d+)-\d+$/;

export interface AnalysisDrillPayload extends Omit<DrillResult, "drillIndex"> {
  drillIndex: number;
  mode?: "fill-missing";
}

const inFlight = new Set<Promise<unknown>>();

function track<T>(promise: Promise<T>): Promise<T> {
  inFlight.add(promise);
  void promise.then(
    () => { inFlight.delete(promise); },
    () => { inFlight.delete(promise); },
  );
  return promise;
}

function requestDrills(method: "GET" | "POST", analysisId: string, payload?: Omit<DrillResult, "drillIndex"> & { drillIndex: number; mode?: "fill-missing" }): Promise<DrillResult[]> {
  const request = (async () => {
    const url = method === "GET"
      ? `/api/analysis-drills?analysisId=${encodeURIComponent(analysisId)}`
      : "/api/analysis-drills";
    const response = await fetch(url, {
      method,
      credentials: "include",
      cache: "no-store",
      ...(method === "POST" ? {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      } : {}),
    });
    if (!response.ok) throw new Error("analysis_drills_request_failed");
    const json = await response.json() as { data?: { results?: DrillResult[] } };
    return Array.isArray(json.data?.results) ? json.data.results : [];
  })();
  return track(request);
}

export function loadAnalysisDrills(analysisId: string): Promise<DrillResult[]> {
  return requestDrills("GET", analysisId);
}

export function saveAnalysisDrillResult(result: DrillResult): Promise<DrillResult[]> {
  const { drillIndex } = result;
  if (drillIndex === undefined) throw new Error("analysis_drill_index_required");
  return requestDrills("POST", result.analysisId, { ...result, drillIndex });
}

export function inferDrillIndex(result: DrillResult, drills: DrillTask[], used: Set<number>): number | undefined {
  if (Number.isSafeInteger(result.drillIndex) && result.drillIndex! >= 0 && result.drillIndex! < drills.length) {
    return result.drillIndex;
  }
  const match = LEGACY_ID_PATTERN.exec(result.id);
  if (match) {
    const index = Number(match[2]);
    if (Number.isSafeInteger(index) && index >= 0 && index < drills.length) return index;
  }
  return drills.findIndex((drill, index) => drill.type === result.drillType && !used.has(index));
}

async function migrateLegacyResult(result: DrillResult, index: number | undefined): Promise<boolean> {
  if (index === undefined) return false;
  try {
    await requestDrills("POST", result.analysisId, { ...result, drillIndex: index, mode: "fill-missing" });
    removeDrillResults([result.id]);
    return true;
  } catch {
    return false;
  }
}

/** Migrate cached results that carry their index in the old record ID. */
export async function migrateLegacyAnalysisDrills(): Promise<DrillResult[]> {
  if (!getDesktopBridge()) return [];
  const migrated: DrillResult[] = [];
  const used = new Set<string>();
  for (const result of getDrillResults()) {
    if (used.has(result.id)) continue;
    const match = LEGACY_ID_PATTERN.exec(result.id);
    if (!match) continue;
    const index = Number(match[2]);
    if (!Number.isSafeInteger(index) || index < 0) continue;
    if (await migrateLegacyResult({ ...result, analysisId: result.analysisId || match[1] }, index)) {
      used.add(result.id);
      migrated.push({ ...result, analysisId: result.analysisId || match[1], drillIndex: index });
    }
  }
  return migrated;
}

/** Migrate this analysis' cached results, including ones whose old ID has no index. */
export async function migrateLegacyAnalysisDrillsFor(analysisId: string, drills: DrillTask[]): Promise<DrillResult[]> {
  if (!getDesktopBridge()) return [];
  const migrated: DrillResult[] = [];
  const used = new Set<number>();
  for (const result of getDrillResultsForAnalysis(analysisId)) {
    const index = inferDrillIndex(result, drills, used);
    if (index === undefined || used.has(index)) continue;
    const migratedResult = { ...result, analysisId, drillIndex: index };
    if (await migrateLegacyResult(migratedResult, index)) {
      used.add(index);
      migrated.push(migratedResult);
    }
  }
  return migrated;
}

let legacyMigration: Promise<DrillResult[]> | undefined;

export function ensureLegacyAnalysisDrillsMigrated(): Promise<DrillResult[]> {
  if (!getDesktopBridge()) return Promise.resolve([]);
  if (!legacyMigration) {
    legacyMigration = migrateLegacyAnalysisDrills().finally(() => { legacyMigration = undefined; });
  }
  return legacyMigration;
}

/**
 * Called before the main process clears renderer storage for archive/switch.
 * In-flight saves must settle, and every cached legacy record must be in the library.
 */
export async function flushAnalysisDrills(): Promise<void> {
  if (!getDesktopBridge()) return;
  if (inFlight.size > 0) {
    const settled = await Promise.allSettled([...inFlight]);
    if (settled.some((result) => result.status === "rejected")) {
      throw new Error("analysis_drills_not_saved");
    }
  }
  await ensureLegacyAnalysisDrillsMigrated();
  if (hasDrillResultsCache()) throw new Error("analysis_drills_not_migrated");
}