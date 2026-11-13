import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { describe, expect, test } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const bootstrapPath = path.join(repoRoot, "apps", "desktop", "scripts", "desktop-bootstrap.mjs");
const migrationsDir = path.join(repoRoot, "apps", "web", "prisma", "migrations");

async function loadBootstrap(): Promise<{
  initializeDesktopData: (options: {
    dataDir: string;
    appVersion: string;
    migrationsDir: string;
    selectProfileId?: string;
  }) => Promise<{
    status: "ready" | "needs_profile_selection";
    ownerId?: string;
    profiles?: Array<{ id: string; name: string }>;
    appliedMigrations?: string[];
    backupFile?: string;
  }>;
  DesktopBootstrapError: new (code: string, message: string) => Error & { code: string };
}> {
  return import(/* @vite-ignore */ pathToFileURL(bootstrapPath).href);
}

function tempRoot(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `mjb-desktop-${name}-`));
}

async function withClient<T>(dataDir: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = createClient({ url: `file:${path.join(dataDir, "data", "database", "mianjingbao.db")}` });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

describe("desktop bootstrap", () => {
  test("fresh data directory creates schema, local owner, setup state and local-only policy", async () => {
    const dataDir = tempRoot("fresh");
    const bootstrap = await loadBootstrap();

    const result = await bootstrap.initializeDesktopData({
      dataDir,
      appVersion: "0.1.0",
      migrationsDir,
    });

    expect(result.status).toBe("ready");
    expect(result.ownerId).toBeTruthy();

    await withClient(dataDir, async (client) => {
      const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('User','AppConfig','EvidenceChain')");
      expect(tables.rows.length).toBe(3);

      const pointer = await client.execute({ sql: "SELECT value FROM AppConfig WHERE key = 'system.localUser'", args: [] });
      expect(JSON.parse(String(pointer.rows[0]?.value))).toBe(result.ownerId);

      const owner = await client.execute({ sql: "SELECT id, meta FROM User WHERE id = ?", args: [result.ownerId!] });
      expect(owner.rows.length).toBe(1);

      const setup = await client.execute({ sql: "SELECT value FROM AppConfig WHERE key = 'system.setup'", args: [] });
      expect(JSON.parse(String(setup.rows[0]?.value)).completedAt).toBeTruthy();

      const policy = await client.execute({ sql: "SELECT value FROM AppConfig WHERE key = 'ai.policy'", args: [] });
      expect(JSON.parse(String(policy.rows[0]?.value)).mode).toBe("local_only");

      const version = await client.execute({ sql: "SELECT value FROM AppConfig WHERE key = 'desktop.appVersion'", args: [] });
      expect(JSON.parse(String(version.rows[0]?.value))).toBe("0.1.0");
    });
  });

  test("existing system.localUser survives an upgrade without creating a second owner", async () => {
    const dataDir = tempRoot("reuse");
    const bootstrap = await loadBootstrap();
    const first = await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });

    await withClient(dataDir, async (client) => {
      const customId = "imported_owner_001";
      await client.execute({
        sql: "INSERT INTO User (id, name, meta) VALUES (?, ?, ?)",
        args: [customId, "Imported Owner", JSON.stringify({ localOwner: true })],
      });
      await client.execute({
        sql: "UPDATE AppConfig SET value = ? WHERE key = 'system.localUser'",
        args: [JSON.stringify(customId)],
      });
    });

    const second = await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.1", migrationsDir });
    expect(second.status).toBe("ready");
    expect(second.ownerId).toBe("imported_owner_001");
    expect(second.ownerId).not.toBe(first.ownerId);

    await withClient(dataDir, async (client) => {
      const owners = await client.execute("SELECT id FROM User WHERE meta LIKE '%localOwner%'");
      expect(owners.rows.length).toBeGreaterThanOrEqual(1);
    });
  });

  test("multiple profiles require an explicit selection and never overwrite the pointer", async () => {
    const dataDir = tempRoot("profiles");
    const bootstrap = await loadBootstrap();
    await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });

    await withClient(dataDir, async (client) => {
      await client.execute("DELETE FROM AppConfig WHERE key = 'system.localUser'");
      for (const id of ["profile_a", "profile_b"]) {
        await client.execute({
          sql: "INSERT INTO User (id, name, meta) VALUES (?, ?, ?)",
          args: [id, id === "profile_a" ? "档案 A" : "档案 B", JSON.stringify({ imported: true })],
        });
      }
    });

    const pending = await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });
    expect(pending.status).toBe("needs_profile_selection");
    expect(pending.profiles?.map((item) => item.id).sort()).toEqual(["local_owner", "profile_a", "profile_b"]);

    await withClient(dataDir, async (client) => {
      const pointer = await client.execute("SELECT value FROM AppConfig WHERE key = 'system.localUser'");
      expect(pointer.rows.length).toBe(0);
    });

    const selected = await bootstrap.initializeDesktopData({
      dataDir,
      appVersion: "0.1.0",
      migrationsDir,
      selectProfileId: "profile_b",
    });
    expect(selected.status).toBe("ready");
    expect(selected.ownerId).toBe("profile_b");
  });

  test("a database with an unknown newer migration is rejected before any change", async () => {
    const dataDir = tempRoot("newer");
    const bootstrap = await loadBootstrap();
    await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });

    await withClient(dataDir, async (client) => {
      await client.execute({
        sql: "INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES (?, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP, 1)",
        args: ["future", "0".repeat(64), "29990101000000_from_the_future"],
      });
    });

    await expect(
      bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir }),
    ).rejects.toMatchObject({ code: "DB_NEWER_THAN_APP" });
  });

  test("pending migrations are applied only after a verified pre-upgrade backup", async () => {
    const dataDir = tempRoot("pending");
    const upgradedMigrations = tempRoot("migrations");
    fs.cpSync(migrationsDir, upgradedMigrations, { recursive: true });
    fs.mkdirSync(path.join(upgradedMigrations, "29990101000000_desktop_test"), { recursive: true });
    fs.writeFileSync(
      path.join(upgradedMigrations, "29990101000000_desktop_test", "migration.sql"),
      'CREATE TABLE "DesktopMigrationProbe" ("id" TEXT NOT NULL PRIMARY KEY);',
    );

    const bootstrap = await loadBootstrap();
    await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });

    const result = await bootstrap.initializeDesktopData({
      dataDir,
      appVersion: "0.1.1",
      migrationsDir: upgradedMigrations,
    });
    expect(result.status).toBe("ready");
    expect(result.backupFile).toBeTruthy();
    expect(fs.existsSync(result.backupFile!)).toBe(true);
    expect(fs.existsSync(`${result.backupFile}.meta.json`)).toBe(true);

    await withClient(dataDir, async (client) => {
      const probe = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='DesktopMigrationProbe'");
      expect(probe.rows.length).toBe(1);
      const applied = await client.execute("SELECT migration_name FROM _prisma_migrations WHERE migration_name = '29990101000000_desktop_test' AND finished_at IS NOT NULL");
      expect(applied.rows.length).toBe(1);
    });
  });

  test("a failed pending migration rolls back the entire pending upgrade", async () => {
    const dataDir = tempRoot("failed-upgrade");
    const upgradedMigrations = tempRoot("failed-migrations");
    fs.cpSync(migrationsDir, upgradedMigrations, { recursive: true });
    for (const [name, sql] of [
      ["29990101000000_first", "CREATE TABLE UpgradeProbe (id TEXT);"],
      ["29990102000000_failing", "ALTER TABLE Nonexistent ADD COLUMN id TEXT;"],
    ]) {
      fs.mkdirSync(path.join(upgradedMigrations, name), { recursive: true });
      fs.writeFileSync(path.join(upgradedMigrations, name, "migration.sql"), sql);
    }

    const bootstrap = await loadBootstrap();
    await bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.0", migrationsDir });
    await expect(bootstrap.initializeDesktopData({ dataDir, appVersion: "0.1.1", migrationsDir: upgradedMigrations }))
      .rejects.toMatchObject({ code: "MIGRATION_FAILED" });
    await withClient(dataDir, async (client) => {
      expect((await client.execute("SELECT name FROM sqlite_master WHERE name = 'UpgradeProbe'")).rows).toEqual([]);
    });
  });
});
