const path = require("node:path");

/**
 * 桌面运行时环境白名单。
 *
 * 发行启动只继承操作系统运行所需的最小变量；数据库、模型密钥、端口、
 * 商业模式与调试覆盖一律由主进程重新写入，避免从父环境继承。
 */
const SAFE_ENV_KEYS = [
  "PATH",
  "SystemRoot",
  "SYSTEMROOT",
  "ComSpec",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

const DEV_OVERRIDE_BLOCKLIST = new Set([
  "DATABASE_URL",
  "DATABASE_PROVIDER",
  "TURSO_AUTH_TOKEN",
  "AUTH_SECRET",
  "ADMIN_SECRET",
  "SESSION_SECRET",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PORT",
  "HOSTNAME",
  "ELECTRON_RUN_AS_NODE",
]);

function safeBaseEnv(baseEnv) {
  const env = {};
  for (const key of SAFE_ENV_KEYS) {
    if (baseEnv[key] !== undefined) env[key] = baseEnv[key];
  }
  return env;
}

function buildServerEnv({
  baseEnv,
  port,
  userDataRoot,
  databasePath,
  dataDir,
  desktopToken,
  appVersion,
  allowEnvOverrides = false,
}) {
  const env = safeBaseEnv(baseEnv);

  if (allowEnvOverrides) {
    for (const [key, value] of Object.entries(baseEnv)) {
      if (value === undefined) continue;
      if (SAFE_ENV_KEYS.includes(key)) continue;
      if (DEV_OVERRIDE_BLOCKLIST.has(key)) continue;
      if (/^(MIANJINGBAO_|NEXT_PRIVATE_)/.test(key)) continue;
      env[key] = value;
    }
  }

  return {
    ...env,
    ELECTRON_RUN_AS_NODE: "1",
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    DATABASE_PROVIDER: "sqlite",
    DATABASE_URL: `file:${databasePath}`,
    MIANJINGBAO_EDITION:
      allowEnvOverrides && baseEnv.MIANJINGBAO_EDITION ? baseEnv.MIANJINGBAO_EDITION : "community",
    MIANJINGBAO_DESKTOP_MODE: "1",
    MIANJINGBAO_DESKTOP_TOKEN: desktopToken,
    MIANJINGBAO_DATA_DIR: dataDir,
    MIANJINGBAO_SETUP_TOKEN_FILE: path.join(dataDir, "setup-token"),
    MIANJINGBAO_SECRET_KEY_FILE: path.join(dataDir, "secrets.key"),
    MIANJINGBAO_BACKUP_DIR: path.join(dataDir, "backups"),
    MIANJINGBAO_LOG_DIR: path.join(userDataRoot, "logs"),
    MIANJINGBAO_DESKTOP_USER_DATA: userDataRoot,
    MIANJINGBAO_APP_VERSION: appVersion,
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

exports.buildServerEnv = buildServerEnv;
