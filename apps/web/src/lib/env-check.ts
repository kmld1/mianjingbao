import { resolveDbConfig } from "@/lib/server/db-config";

export function validateProductionEnv() {
  try {
    resolveDbConfig();
    return { valid: true as const, missing: [] as string[] };
  } catch (error) {
    return { valid: false as const, missing: [error instanceof Error ? error.message : String(error)] };
  }
}
