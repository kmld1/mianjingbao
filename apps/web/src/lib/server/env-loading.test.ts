import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadLocalEnv, resolveLocalEnvPaths } from "./env-paths";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveLocalEnvPaths", () => {
  test("anchors at apps/web regardless of cwd", () => {
    const paths = resolveLocalEnvPaths();
    expect(paths).toHaveLength(2);
    expect(paths[0]).toBe(path.resolve(import.meta.dirname, "../../../.env.local"));
    expect(paths[1]).toBe(path.resolve(import.meta.dirname, "../../../.env"));
  });
});

describe("dotenv loading precedence", () => {
  test(".env.local wins over .env, process env wins over both", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mjb-envtest-"));
    fs.writeFileSync(path.join(dir, ".env"), "SHARED_KEY=from-env\nENV_ONLY_KEY=env-value\n");
    fs.writeFileSync(path.join(dir, ".env.local"), "SHARED_KEY=from-env-local\n");

    loadLocalEnv(dir);
    expect(process.env.SHARED_KEY).toBe("from-env-local");
    expect(process.env.ENV_ONLY_KEY).toBe("env-value");

    process.env.SHARED_KEY = "from-process";
    loadLocalEnv(dir);
    expect(process.env.SHARED_KEY).toBe("from-process");

    delete process.env.SHARED_KEY;
    delete process.env.ENV_ONLY_KEY;
  });

  test("resolveLocalEnvPaths targets the real app dir", () => {
    const paths = resolveLocalEnvPaths();
    for (const p of paths) {
      expect(p.endsWith(".env.local") || p.endsWith(".env")).toBe(true);
    }
  });
});
