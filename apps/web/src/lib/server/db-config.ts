import path from "node:path";
import { fileURLToPath } from "node:url";

export type DbProvider = "sqlite";

export interface DbConfig {
  provider: DbProvider;
  url: string;
  databasePath: string;
}

export class DbConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DbConfigError";
  }
}

const DEFAULT_APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export function resolveDataDirectory(env: NodeJS.ProcessEnv = process.env, appDir = DEFAULT_APP_DIR): string {
  return path.resolve(/* turbopackIgnore: true */ appDir, env.MIANJINGBAO_DATA_DIR?.trim() || "data");
}

function toAbsoluteAppPath(appDir: string, raw: string): string {
  if (raw.startsWith("file://")) {
    const url = new URL(raw);
    if (url.hostname && url.hostname !== "localhost") throw new DbConfigError("数据库必须使用本地 SQLite 文件。");
    return fileURLToPath(url);
  }
  let candidate = raw;
  if (candidate.startsWith("file:")) {
    candidate = candidate.slice("file:".length);
  }
  if ((/^[a-z][a-z0-9+.-]*:/i.test(candidate) && !/^[a-z]:[/\\]/i.test(candidate)) || /^[/\\]{2}/.test(candidate)) {
    throw new DbConfigError("数据库必须使用本地 SQLite 文件，不支持远程数据库地址。");
  }
  if (path.isAbsolute(candidate)) {
    return path.normalize(candidate);
  }
  return path.resolve(appDir, candidate);
}

export function resolveDbConfig(
  env: NodeJS.ProcessEnv = process.env,
  opts: { appDir?: string } = {}
): DbConfig {
  const appDir = opts.appDir ?? DEFAULT_APP_DIR;
  const providerRaw = (env.DATABASE_PROVIDER || "").toLowerCase();
  const urlRaw = env.DATABASE_URL || "";

  if (providerRaw && providerRaw !== "sqlite") throw new DbConfigError("DATABASE_PROVIDER 仅支持本地 sqlite。");

  const defaultDatabasePath = path.join(/* turbopackIgnore: true */ resolveDataDirectory(env, appDir), "database", "mianjingbao.db");
  const databasePath = urlRaw
    ? toAbsoluteAppPath(appDir, urlRaw)
    : defaultDatabasePath;

  return { provider: "sqlite", url: `file:${databasePath}`, databasePath };
}
