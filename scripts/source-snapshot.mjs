import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const releaseDir = path.join(repoRoot, "apps", "desktop", "release");
const target = path.resolve(process.argv[2] || path.join(releaseDir, "source-snapshot"));

// Until the release changes are staged, include only these reviewed additions.
// All other candidates come from the Git index, never from walking the worktree.
const reviewedAdditions = [
  ".gitattributes",
  "apps/desktop/README.md",
  "apps/desktop/build/icon.png",
  "apps/desktop/electron-builder.yml",
  "apps/desktop/lib/server-env.cjs",
  "apps/desktop/lib/storage.cjs",
  "apps/desktop/main.js",
  "apps/desktop/package.json",
  "apps/desktop/preload.js",
  "apps/desktop/scripts/data-maintenance.mjs",
  "apps/desktop/scripts/desktop-bootstrap.mjs",
  "apps/desktop/scripts/replace-database.mjs",
  "apps/desktop/scripts/stage.mjs",
  "apps/web/prisma/migrations/20261104090000_add_training_attempt_identity/migration.sql",
  "apps/web/prisma/migrations/20261104091000_add_evidence_provenance/migration.sql",
  "apps/web/prisma/migrations/20261105090000_add_training_skill_memory/migration.sql",
  "apps/web/prisma/migrations/20261105120000_add_report_documents/migration.sql",
  "apps/web/prisma/migrations/20261106090000_add_read_query_indexes/migration.sql",
  "apps/web/scripts/sqlite-file-task.mjs",
  "apps/web/src/app/api/analysis-drills/route.ts",
  "apps/web/src/app/api/desktop/drafts/attach-id/route.ts",
  "apps/web/src/app/api/desktop/drafts/route.test.ts",
  "apps/web/src/app/api/desktop/drafts/route.ts",
  "apps/web/src/app/api/reports/route.ts",
  "apps/web/src/app/[locale]/dashboard/sample/page.tsx",
  "apps/web/src/app/[locale]/history/history.module.css",
  "apps/web/src/app/[locale]/growth/trend-chart.tsx",
  "apps/web/src/app/[locale]/library/library.module.css",
  "apps/web/src/app/[locale]/library/page.tsx",
  "apps/web/src/app/[locale]/profile/profile-charts.tsx",
  "apps/web/src/app/[locale]/settings/settings.module.css",
  "apps/web/src/app/api/setup/models/route.ts",
  "apps/web/src/app/api/setup/test-ai/route.test.ts",
  "apps/web/src/app/api/training-evidence/route.ts",
  "apps/web/src/app/api/training-skills/route.ts",
  "apps/web/src/components/dashboard/model-setup-notice.tsx",
  "apps/web/src/components/dashboard/workbench.module.css",
  "apps/web/src/components/history/report-library.tsx",
  "apps/web/src/components/history/review-journal.module.css",
  "apps/web/src/components/layout/desktop-titlebar.tsx",
  "apps/web/src/components/layout/workspace-heading.tsx",
  "apps/web/src/components/mock-interview/interview-workspace.module.css",
  "apps/web/src/components/settings/model-connections.tsx",
  "apps/web/src/components/training/training-workspace.module.css",
  "apps/web/src/components/training/growth-record.module.css",
  "apps/web/src/lib/analysis-drills-client.ts",
  "apps/web/src/lib/analysis-drills-migration.test.ts",
  "apps/web/src/lib/desktop-bridge.ts",
  "apps/web/src/lib/desktop-drafts-client.ts",
  "apps/web/src/lib/desktop-drafts-migration.test.ts",
  "apps/web/src/lib/desktop-drafts-queue.test.ts",
  "apps/web/src/lib/drill-completion.test.ts",
  "apps/web/src/lib/drill-completion.ts",
  "apps/web/src/lib/storage.test.ts",
  "apps/web/src/lib/provider-form.test.ts",
  "apps/web/src/lib/provider-form.ts",
  "apps/web/src/lib/training-labels.ts",
  "apps/web/src/lib/server/desktop-bootstrap.test.ts",
  "apps/web/src/lib/server/desktop-data-maintenance.test.ts",
  "apps/web/src/lib/server/desktop-server-env.test.ts",
  "apps/web/src/lib/server/desktop-storage-state.test.ts",
  "apps/web/src/lib/server/report-migration.test.ts",
  "apps/web/src/lib/server/report-list.test.ts",
  "apps/web/src/lib/server/request-attempt-service.ts",
  "apps/web/src/lib/server/request-attempt.test.ts",
  "apps/web/src/lib/server/analysis-drill-service.test.ts",
  "apps/web/src/lib/server/analysis-drill-service.ts",
  "apps/web/src/lib/server/draft-service.test.ts",
  "apps/web/src/lib/server/draft-service.ts",
  "apps/web/src/lib/server/report-service.ts",
  "apps/web/src/lib/server/training-rubrics.ts",
  "apps/web/src/lib/server/training-skill-service.test.ts",
  "apps/web/src/lib/server/training-skill-service.ts",
  "apps/web/src/lib/server/upload-parser.test.ts",
  "docs/ROADMAP.md",
  "docs/samples/fictional-resume.md",
  "docs/samples/fictional-jd.md",
  "docs/samples/fictional-review.md",
  "LICENSE",
  "THIRD-PARTY-NOTICES.md",
  "docs/superpowers/plans/2026-11-05-local-library-workspace.md",
  "docs/superpowers/plans/2026-11-05-claude-release-prompt.md",
  "docs/superpowers/research/2026-11-04-hermes-agent-source-review.md",
  "packages/ai/src/anthropic-transport.test.ts",
  "packages/ai/src/provider-catalog.ts",
  "scripts/license-overrides.json",
  "scripts/source-snapshot.mjs",
  "scripts/third-party-licenses.mjs",
  "scripts/perf/api-bench.mjs",
  "scripts/perf/draft-bench.mts",
  "scripts/perf/electron-probe.mjs",
  "scripts/perf/seed-library.mjs",
  "scripts/perf/fixture-utils.mjs",
];

const forbiddenDirectories = new Set([
  ".git", ".claude", ".idea", ".vscode", ".next", ".superpowers", "node_modules",
  "coverage", "data", "backups", "logs", "private", "stage", "release", "dist",
]);
const forbiddenNames = /^(?:\.env(?:\.|$)|secrets\.key$|setup-token$|runtime\.lock$|desktop-(?:token|auth-secret|admin-secret)$)|\.(?:db|sqlite3?)(?:[.-].*)?$|\.(?:pem|pfx|p12|key|log|tsbuildinfo)$/i;
const secretContent = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/;
// 维护者工作区保留内部交接、计划与审查记录；公开候选只带产品源码和面向用户的文档。
const internalOnly = /^(?:CLAUDE\.md|AGENTS\.md|docs\/superpowers\/)/i;

function isPublishable(relative) {
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.includes(":"))) {
    return false;
  }
  return !internalOnly.test(relative) &&
    !parts.slice(0, -1).some((part) => forbiddenDirectories.has(part.toLowerCase())) &&
    (parts.at(-1) === ".env.example" || !forbiddenNames.test(parts.at(-1)));
}

function candidateFiles() {
  const tracked = execFileSync("git", ["ls-files", "--cached", "-z"], {
    cwd: repoRoot, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: repoRoot, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  const unreviewed = untracked.filter((relative) =>
    /^(?:apps|packages|scripts)\//.test(relative) && isPublishable(relative) && !reviewedAdditions.includes(relative));
  if (unreviewed.length) throw new Error(`发现未纳入审查的新增源码，已停止导出，避免发布残缺源码：\n${unreviewed.join("\n")}`);
  return [...new Set([...tracked, ...reviewedAdditions])].filter(isPublishable).sort();
}

function readCandidate(relative) {
  const from = path.join(repoRoot, relative);
  const entry = fs.lstatSync(from, { throwIfNoEntry: false });
  if (!entry) return null; // An unstaged deletion stays deleted.
  if (!entry.isFile() || path.relative(from, fs.realpathSync(from)) !== "") {
    throw new Error("快照拒绝非常规文件或链接 " + relative);
  }
  const bytes = fs.readFileSync(from);
  if (bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")) || secretContent.test(bytes.toString("utf8"))) {
    throw new Error("快照发现疑似数据或凭据 " + relative);
  }
  return bytes;
}

if (path.relative(releaseDir, path.dirname(target)) !== "" || !/^source-snapshot(?:-[a-z0-9-]+)?$/i.test(path.basename(target))) {
  throw new Error("目标必须是 apps/desktop/release 下新的 source-snapshot 目录");
}
const desktopDir = path.dirname(releaseDir);
if (path.relative(desktopDir, fs.realpathSync(desktopDir)) !== "") {
  throw new Error("快照拒绝链接形式的桌面目录");
}
if (!fs.existsSync(releaseDir)) fs.mkdirSync(releaseDir);
if (path.relative(releaseDir, fs.realpathSync(releaseDir)) !== "") {
  throw new Error("快照拒绝链接形式的输出目录");
}
if (fs.lstatSync(target, { throwIfNoEntry: false })) {
  throw new Error("目标已存在。请选择新的快照目录，原目录已保留。");
}

const files = candidateFiles().flatMap((relative) => {
  const bytes = readCandidate(relative);
  return bytes ? [{ relative, bytes }] : [];
});
if (files.length === 0) throw new Error("快照文件清单为空");
fs.mkdirSync(target); // Exclusive creation. Existing targets are never removed or overwritten.
const fileList = files.map(({ relative, bytes }) => {
  const to = path.join(target, relative);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, bytes, { flag: "wx" });
  return { path: relative, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
});
const manifest = {
  createdAt: new Date().toISOString(),
  source: "git-index-and-reviewed-additions",
  files: fileList.length,
  bytes: fileList.reduce((total, file) => total + file.size, 0),
  audit: { forbiddenHits: [], ok: true },
  fileList,
};
fs.writeFileSync(path.join(target, "SNAPSHOT-MANIFEST.json"), JSON.stringify(manifest, null, 2), { flag: "wx" });
console.log(JSON.stringify({ target, files: manifest.files, sizeMiB: (manifest.bytes / 1024 / 1024).toFixed(1), audit: "ok" }));
