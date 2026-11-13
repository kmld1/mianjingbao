import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveDataDirectory, resolveDbConfig } from "./db-config";
import { getSecretKeyPath } from "./secret-store";

afterEach(() => vi.unstubAllEnvs());

const appDir = path.resolve("/tmp/fake-apps/web");
const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...overrides });

describe("local SQLite configuration", () => {
  test("uses the local library path and ignores old cloud credentials", () => {
    const cfg = resolveDbConfig(env({ TURSO_AUTH_TOKEN: "unused" }), { appDir });
    expect(cfg).toEqual({ provider: "sqlite", databasePath: path.join(appDir, "data", "database", "mianjingbao.db"), url: `file:${path.join(appDir, "data", "database", "mianjingbao.db")}` });
  });
  test("uses the selected data directory", () => {
    const dataDir = path.resolve("/tmp/desktop-data");
    expect(resolveDbConfig(env({ MIANJINGBAO_DATA_DIR: dataDir }), { appDir }).databasePath).toBe(path.join(dataDir, "database", "mianjingbao.db"));
  });
  test("resolves report and default database storage from the same app-relative data directory", () => {
    expect(resolveDataDirectory(env(), appDir)).toBe(path.join(appDir, "data"));
    const selected = env({ MIANJINGBAO_DATA_DIR: " relative-vault " });
    expect(resolveDataDirectory(selected, appDir)).toBe(path.join(appDir, "relative-vault"));
    expect(resolveDbConfig(selected, { appDir }).databasePath).toBe(path.join(appDir, "relative-vault", "database", "mianjingbao.db"));
    expect(resolveDataDirectory(env({ DATABASE_URL: "file:elsewhere/database.db" }), appDir)).toBe(path.join(appDir, "data"));
  });
  test("keeps the encryption key inside the selected relative data directory", () => {
    vi.stubEnv("MIANJINGBAO_SECRET_KEY_FILE", "");
    vi.stubEnv("MIANJINGBAO_DATA_DIR", "relative-vault");
    expect(getSecretKeyPath()).toBe(path.resolve(import.meta.dirname, "../../..", "relative-vault", "secrets.key"));
  });
  test.each(["file:./prisma/dev.db", "./prisma/dev.db"])("resolves %s against the app directory", url => {
    expect(resolveDbConfig(env({ DATABASE_URL: url }), { appDir }).databasePath).toBe(path.join(appDir, "prisma", "dev.db"));
  });
  test("accepts an absolute local path", () => {
    const databasePath = path.resolve("/tmp/abs/db.sqlite");
    expect(resolveDbConfig(env({ DATABASE_URL: `file:${databasePath}` }), { appDir }).databasePath).toBe(databasePath);
  });
  test.each(["libsql://example.turso.io", "https://example.com/db", "postgres://example/db", "file://example.com/db"])("rejects non-local database URL %s", url => {
    expect(() => resolveDbConfig(env({ DATABASE_URL: url }), { appDir })).toThrow(/本地|SQLite/);
  });
  test.each(["turso", "postgres"])("rejects retired provider %s", provider => {
    expect(() => resolveDbConfig(env({ DATABASE_PROVIDER: provider }), { appDir })).toThrow(/DATABASE_PROVIDER/);
  });
});
