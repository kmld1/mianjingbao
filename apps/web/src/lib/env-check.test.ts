import { afterEach, expect, test, vi } from "vitest";
import { validateProductionEnv } from "./env-check";
afterEach(() => vi.unstubAllEnvs());
test("local desktop production needs no login, admin or cloud credentials", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("DATABASE_PROVIDER", "sqlite");
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("AUTH_SECRET", "");
  vi.stubEnv("ADMIN_SECRET", "");
  expect(validateProductionEnv()).toEqual({ valid: true, missing: [] });
});
test("rejects a remote database even in production", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("DATABASE_PROVIDER", "sqlite");
  vi.stubEnv("DATABASE_URL", "libsql://example.turso.io");
  expect(validateProductionEnv().valid).toBe(false);
});
