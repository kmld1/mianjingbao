import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo, Server } from "node:net";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");

export async function listenOnLoopback(server: Server): Promise<number> {
  // 系统动态端口范围可能包含 Fetch 禁用端口。
  for (let attempt = 0; ; attempt += 1) {
    const candidate = 49152 + Math.floor(Math.random() * 16384);
    try {
      await new Promise<void>((resolve, reject) => {
        const listening = () => { server.off("error", failed); resolve(); };
        const failed = (error: Error) => { server.off("listening", listening); reject(error); };
        server.once("error", failed);
        server.once("listening", listening);
        server.listen(candidate, "127.0.0.1");
      });
      return (server.address() as AddressInfo).port;
    } catch (error) {
      if (!["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "") || attempt >= 19) throw error;
    }
  }
}

export function createTempDbUrl(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mjb-test-${name}-`));
  const url = `file:${path.join(dir, "test.db")}`;
  deployTestMigrations(url);
  return url;
}

export function deployTestMigrations(databaseUrl: string): void {
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: appDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
    timeout: 30_000,
  });
}

export function buildRequest(options: { cookie?: string; headers?: Record<string, string> } = {}): Request {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  return new Request("http://localhost/api/test", { headers });
}
