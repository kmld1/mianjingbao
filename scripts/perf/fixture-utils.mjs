import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const PERF_OWNER = "perf_local_owner";
export const PERF_FORMAT = "mianjingbao-perf-fixture-v1";

export function prepareFixtureRoot(directory) {
  const root = path.resolve(directory);
  const existing = fs.lstatSync(root, { throwIfNoEntry: false });
  if (root === path.parse(root).root || existing && (!existing.isDirectory() || existing.isSymbolicLink() || fs.readdirSync(root).length)) {
    throw new Error("性能造数只接受新的或空的文件夹，已有内容不会被删除。");
  }
  fs.mkdirSync(root, { recursive: true });
  return fs.realpathSync(root);
}

export async function requireFixtureLibrary(directory) {
  const requested = path.resolve(directory);
  const info = fs.lstatSync(requested, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error("请选择性能造数生成的虚构资料库。");
  const root = fs.realpathSync(requested);
  const paths = ["perf-library.json", "data", "data/database", "data/database/mianjingbao.db", "data/reports", "data/backups", "data/secrets.key"];
  for (const relative of paths) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || fs.realpathSync(file) !== file) throw new Error("性能资料库缺失或包含链接，已停止测试。");
  }
  const manifestPath = path.join(root, "perf-library.json");
  if (!fs.statSync(manifestPath).isFile() || fs.statSync(manifestPath).size > 64 * 1024) throw new Error("无效性能资料库标记。");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.format !== PERF_FORMAT || manifest.owner !== PERF_OWNER || !["empty", "small", "large"].includes(manifest.size)) throw new Error("请选择性能造数生成的虚构资料库。");
  const dataDir = path.join(root, "data");
  const databasePath = path.join(dataDir, "database", "mianjingbao.db");
  const { createClient } = await import("@libsql/client");
  const db = createClient({ url: `file:${databasePath}` });
  try {
    // Desktop bootstrap adds its built-in seed account. It is not another data
    // owner; continue to reject every other account and require the fixture owner.
    const users = await db.execute("SELECT id FROM User WHERE id <> 'system_seed_001' LIMIT 2");
    const owner = await db.execute("SELECT value FROM AppConfig WHERE key = 'system.localUser'");
    if (users.rows.length !== 1 || users.rows[0].id !== PERF_OWNER || JSON.parse(String(owner.rows[0]?.value ?? "null")) !== PERF_OWNER) throw new Error("资料库包含非性能用户，已停止测试。");
  } finally { db.close(); }
  return { root, dataDir, databasePath };
}

export async function freeLoopbackPort() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await new Promise((resolve, reject) => {
        const port = crypto.randomInt(49152, 65536);
        const server = net.createServer();
        server.unref();
        server.once("error", reject);
        server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
          server.close(error => error ? reject(error) : resolve(port));
        });
      });
    } catch (error) {
      if (attempt >= 19 || !["EADDRINUSE", "EACCES", "EPERM"].includes(error.code)) throw error;
    }
  }
}
