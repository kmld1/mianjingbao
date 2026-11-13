import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(desktopDir, "..", "..");
const webDir = path.join(repoRoot, "apps", "web");
const standaloneDir = path.join(webDir, ".next", "standalone");
const stageDir = path.join(desktopDir, "stage");

function log(message) {
  console.log(`[desktop-stage] ${message}`);
}

function fail(message) {
  console.error(`[desktop-stage] ${message}`);
  process.exit(1);
}

function copyDirectory(from, to) {
  if (!fs.existsSync(from)) fail(`缺少目录：${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

function removeDirectory(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function findServerEntry(root) {
  const candidates = [
    path.join(root, "apps", "web", "server.js"),
    path.join(root, "server.js"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function nativePackageForCurrentPlatform() {
  if (process.platform === "win32" && process.arch === "x64") return "@libsql/win32-x64-msvc";
  if (process.platform === "darwin" && process.arch === "arm64") return "@libsql/darwin-arm64";
  if (process.platform === "darwin" && process.arch === "x64") return "@libsql/darwin-x64";
  return null;
}

function ensureLibsqlNative(stageRoot) {
  const nativePackage = nativePackageForCurrentPlatform();
  if (!nativePackage) {
    log(`跳过 libSQL 原生包检查：当前平台 ${process.platform}/${process.arch} 不在 D0 验证范围`);
    return;
  }
  const source = path.join(repoRoot, "node_modules", nativePackage);
  if (!fs.existsSync(source)) fail(`缺少 ${nativePackage}：请先在本平台执行 npm install`);
  const stagedCandidates = [
    path.join(stageRoot, "node_modules", nativePackage),
    path.join(stageRoot, "apps", "web", "node_modules", nativePackage),
  ];
  if (stagedCandidates.some((candidate) => fs.existsSync(path.join(candidate, "index.node")))) {
    log(`${nativePackage} 已由 Next standalone 追踪包含`);
    return;
  }
  const destination = path.join(stageRoot, "node_modules", nativePackage);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
  log(`已补充 ${nativePackage} 到 ${path.relative(stageRoot, destination)}`);
}

function pdfCanvasPlatformPackage() {
  if (process.platform === "win32" && process.arch === "x64") return "@napi-rs/canvas-win32-x64-msvc";
  if (process.platform === "darwin" && process.arch === "arm64") return "@napi-rs/canvas-darwin-arm64";
  if (process.platform === "darwin" && process.arch === "x64") return "@napi-rs/canvas-darwin-x64";
  if (process.platform === "linux" && process.arch === "x64") return "@napi-rs/canvas-linux-x64-gnu";
  if (process.platform === "linux" && process.arch === "arm64") return "@napi-rs/canvas-linux-arm64-gnu";
  return null;
}

function materializeRuntimeLinks(stageRoot) {
  // Next standalone records hashed externals as symlinks into the build workspace.
  // Replace them with real copies so the installer does not depend on the build machine.
  const linkRoot = path.join(stageRoot, "apps", "web", ".next", "node_modules");
  if (!fs.existsSync(linkRoot)) return;
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const destination = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = fs.realpathSync(destination);
        const baseName = entry.name.replace(/-[a-f0-9]{16}$/i, "");
        const scope = path.basename(directory);
        const fullPackage = scope.startsWith("@")
          ? path.join(stageRoot, "node_modules", scope, baseName)
          : path.join(stageRoot, "node_modules", baseName);
        const source = fs.existsSync(fullPackage) ? fullPackage : target;
        fs.rmSync(destination, { force: true });
        fs.cpSync(source, destination, { recursive: true, dereference: true });
        log(`已展开运行时链接 ${path.relative(stageRoot, destination)}`);
      } else if (entry.isDirectory()) {
        walk(destination);
      }
    }
  };
  walk(linkRoot);
}

function ensurePdfRuntime(stageRoot) {
  // pdf-parse loads PDF.js and canvas dynamically; Next tracing does not always copy them.
  const runtimePackages = ["pdf-parse", "pdfjs-dist", "@napi-rs/canvas"];
  const platformPackage = pdfCanvasPlatformPackage();
  if (platformPackage) runtimePackages.push(platformPackage);
  for (const name of runtimePackages) {
    const source = path.join(repoRoot, "node_modules", name);
    const destination = path.join(stageRoot, "node_modules", name);
    if (!fs.existsSync(source)) fail(`缺少 PDF 运行时依赖：${name}`);
    // Next may copy a partial pdf-parse package that omits pdf.worker.mjs.
    fs.rmSync(destination, { recursive: true, force: true });
    fs.cpSync(source, destination, { recursive: true });
    log(`已补充 PDF 运行时 ${name}`);
  }
}

function ensurePdfWorkerForNextExternals(stageRoot) {
  const externals = path.join(stageRoot, "apps", "web", ".next", "node_modules");
  if (!fs.existsSync(externals)) return;
  const worker = path.join("dist", "pdf-parse", "cjs", "pdf.worker.mjs");
  const source = path.join(stageRoot, "node_modules", "pdf-parse", worker);
  // Some Next builds produce a partial regular directory for the hashed external.
  // The CJS entry imports its worker relative to that directory at runtime.
  for (const entry of fs.readdirSync(externals, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^pdf-parse-[a-f0-9]{16}$/i.test(entry.name)) continue;
    const destination = path.join(externals, entry.name, worker);
    if (!fs.existsSync(destination)) fs.copyFileSync(source, destination);
  }
}

function assertNoRuntimeData(root) {
  const forbidden = /^(?:\.env(?:\.|$)|secrets\.key(?:\.|$)|runtime\.lock$|setup-token$|desktop-(?:token|auth-secret|admin-secret)$)|\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?(?:\.(?:pre-replace[-\w]*|replace-journal[-\w]*(?:\.tmp)?|corrupt[-\w]*))?$|\.(?:pem|pfx|p12|log)$/i;
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git") {
          hits.push(path.relative(root, full));
          continue;
        }
        walk(full);
        continue;
      }
      if (forbidden.test(entry.name)) {
        hits.push(path.relative(root, full));
      }
    }
  };
  walk(root);
  if (hits.length > 0) fail(`stage 中包含运行数据或密钥，拒绝打包：\n${hits.join("\n")}`);
}

function directorySize(dir) {
  let total = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += fs.statSync(full).size;
    }
  };
  walk(dir);
  return total;
}

function countFiles(dir) {
  let total = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += 1;
    }
  };
  walk(dir);
  return total;
}

if (!fs.existsSync(standaloneDir)) {
  fail(`找不到 Next standalone 输出：${standaloneDir}。请先运行 npm run build。`);
}

removeDirectory(stageDir);
fs.mkdirSync(stageDir, { recursive: true });
copyDirectory(standaloneDir, stageDir);

const serverEntry = findServerEntry(stageDir);
if (!serverEntry) fail("standalone 输出中找不到 server.js");
const appBase = path.dirname(serverEntry);

// Next standalone 会复制 app 目录中的 .env 和 data；安装包不得携带工作区密钥或数据库。
for (const entry of fs.readdirSync(appBase)) {
  if (entry === ".env" || entry.startsWith(".env.")) {
    fs.rmSync(path.join(appBase, entry), { force: true });
  }
}
removeDirectory(path.join(appBase, "data"));
removeDirectory(path.join(appBase, "scripts"));
removeDirectory(path.join(appBase, "prisma"));
for (const devFile of [
  "next.config.ts",
  "prisma.config.ts",
  "vitest.config.mts",
  "eslint.config.mjs",
  "postcss.config.mjs",
  "components.json",
  "tsconfig.json",
  "tsconfig.tsbuildinfo",
]) {
  fs.rmSync(path.join(appBase, devFile), { force: true });
}

copyDirectory(path.join(webDir, "public"), path.join(appBase, "public"));
copyDirectory(path.join(webDir, ".next", "static"), path.join(appBase, ".next", "static"));

// Next standalone 会追踪到源码目录；运行期只需要生成的 Prisma Client。
for (const devSource of ["app", "components", "hooks", "i18n", "lib", "messages", "instrumentation.ts", "proxy.ts"]) {
  fs.rmSync(path.join(appBase, "src", devSource), { recursive: true, force: true });
}
const stripTests = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      stripTests(full);
      continue;
    }
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) || /\.test\.[cm]?js$/.test(entry.name)) {
      fs.rmSync(full, { force: true });
    }
  }
};
stripTests(appBase);
fs.rmSync(path.join(appBase, ".next", "cache"), { recursive: true, force: true });

const runtimePrismaDir = path.join(appBase, "prisma");
fs.mkdirSync(runtimePrismaDir, { recursive: true });
fs.copyFileSync(path.join(webDir, "prisma", "schema.prisma"), path.join(runtimePrismaDir, "schema.prisma"));
copyDirectory(path.join(webDir, "prisma", "migrations"), path.join(runtimePrismaDir, "migrations"));

const runtimeScripts = path.join(appBase, "scripts");
fs.mkdirSync(runtimeScripts, { recursive: true });
fs.copyFileSync(
  path.join(webDir, "scripts", "sqlite-file-task.mjs"),
  path.join(runtimeScripts, "sqlite-file-task.mjs"),
);
fs.copyFileSync(
  path.join(desktopDir, "scripts", "desktop-bootstrap.mjs"),
  path.join(runtimeScripts, "desktop-bootstrap.mjs"),
);
fs.copyFileSync(
  path.join(desktopDir, "scripts", "data-maintenance.mjs"),
  path.join(runtimeScripts, "desktop-data.mjs"),
);
fs.copyFileSync(
  path.join(desktopDir, "scripts", "replace-database.mjs"),
  path.join(runtimeScripts, "replace-database.mjs"),
);

ensureLibsqlNative(stageDir);
ensurePdfRuntime(stageDir);
materializeRuntimeLinks(stageDir);
ensurePdfWorkerForNextExternals(stageDir);

// 汇总实际分发的生产依赖许可证，供 electron-builder 复制到 resources/licenses。
execFileSync(process.execPath, [
  path.join(repoRoot, "scripts", "third-party-licenses.mjs"),
  "--output", path.join(desktopDir, "third-party-licenses"),
], { stdio: "inherit" });

assertNoRuntimeData(stageDir);

const size = directorySize(stageDir);
const files = countFiles(stageDir);
log(`server entry: ${path.relative(stageDir, serverEntry)}`);
log(`stage: ${stageDir}`);
log(`files: ${files}, size: ${(size / 1024 / 1024).toFixed(1)} MiB`);
