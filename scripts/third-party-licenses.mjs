/**
 * 汇总桌面安装包实际分发的生产依赖许可证文本。
 *
 * 输入为 package-lock.json 中已安装的生产依赖（含客户端打包进 Next 前端的组件），
 * 输出到 apps/desktop/third-party-licenses，供 electron-builder 随安装包复制。
 * 没有自带许可证文件的包仍会在索引中登记名称、版本、许可证标识和仓库地址。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultOutput = path.join(repoRoot, "apps", "desktop", "third-party-licenses");
const overridesFile = path.join(repoRoot, "scripts", "license-overrides.json");
const licenseOverrides = fs.existsSync(overridesFile)
  ? JSON.parse(fs.readFileSync(overridesFile, "utf8"))
  : {};

function parseArgs(argv) {
  let output = defaultOutput;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--output") output = path.resolve(argv[++index] || "");
  }
  return { output };
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function safeDirectoryName(name, version) {
  return `${name.replace(/^@/, "").replace(/[\\/]/g, "__")}@${version}`;
}

function licenseFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function repositoryOf(pkg) {
  const repository = pkg.repository;
  if (typeof repository === "string") return repository;
  if (repository && typeof repository.url === "string") return repository.url;
  return "";
}

function licenseOf(pkg) {
  const license = pkg.license;
  if (typeof license === "string") return license;
  if (license && typeof license.type === "string") return license.type;
  return "UNKNOWN";
}

function collectPackages() {
  const lock = JSON.parse(fs.readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
  const packages = [];
  const seen = new Set();
  for (const [lockPath, entry] of Object.entries(lock.packages || {})) {
    // npm workspaces may keep a dependency under apps/web/node_modules instead of the root.
    if (!lockPath.includes("node_modules/") || entry.dev || entry.link) continue;
    const directory = path.join(repoRoot, lockPath);
    if (!isInside(repoRoot, directory) || !fs.existsSync(directory)) continue;
    const packageJsonPath = path.join(directory, "package.json");
    if (!fs.existsSync(packageJsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    const name = typeof pkg.name === "string" ? pkg.name : "";
    const version = typeof pkg.version === "string" ? pkg.version : "";
    if (!name || !version) continue;
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    packages.push({
      name,
      version,
      license: licenseOf(pkg),
      repository: repositoryOf(pkg),
      directory,
      lockPath,
    });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function copyLicenseTexts(outputDir, packages) {
  const textRoot = path.join(outputDir, "licenses");
  fs.mkdirSync(textRoot, { recursive: true });
  const missing = [];
  for (const pkg of packages) {
    const files = licenseFiles(pkg.directory);
    const override = licenseOverrides[`${pkg.name}@${pkg.version}`];
    if (files.length === 0 && !override) {
      missing.push(pkg);
      continue;
    }
    const target = path.join(textRoot, safeDirectoryName(pkg.name, pkg.version));
    fs.mkdirSync(target, { recursive: true });
    pkg.textPath = path.relative(outputDir, target).split(path.sep).join("/");
    if (files.length === 0) {
      fs.writeFileSync(path.join(target, "LICENSE"), override.text, "utf8");
      pkg.overrideSource = override.source;
      pkg.overrideLicense = override.license;
    } else {
      for (const file of files) {
        fs.copyFileSync(path.join(pkg.directory, file), path.join(target, file));
      }
    }
    if (override?.notice) {
      fs.writeFileSync(path.join(target, "NOTICE"), override.notice, "utf8");
      pkg.noticeSource = override.source;
    }
  }
  return missing;
}

function writeIndex(outputDir, packages, missing) {
  const withText = packages.filter((pkg) => pkg.textPath);
  const overrides = withText.filter((pkg) => pkg.overrideSource);
  const fromPackage = withText.length - overrides.length;
  const lines = [
    "# 第三方组件许可证索引",
    "",
    `本目录由 \`scripts/third-party-licenses.mjs\` 根据 \`package-lock.json\` 的已安装生产依赖生成，` +
      `覆盖最终桌面运行时和打包进 Next.js 前端的组件。共 ${packages.length} 个组件，` +
      `其中 ${withText.length} 个包含许可证文本（${fromPackage} 个来自包内文件，${overrides.length} 个来自补齐来源）。`,
    "",
    "Electron 与 Chromium 的许可证由 electron-builder 放在安装包根目录：" +
      "`LICENSE.electron.txt` 与 `LICENSES.chromium.html`。",
    "",
    "## 包含许可证文本的组件",
    "",
    "| 组件 | 版本 | 许可证 | 文本位置 |",
    "| --- | --- | --- | --- |",
  ];
  for (const pkg of withText) {
    lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.license} | ${pkg.textPath} |`);
  }
  if (overrides.length > 0) {
    lines.push(
      "",
      "## 补齐许可证文本的来源",
      "",
      "以下包没有随包提供许可证文件，文本来自上游仓库或对应许可证的标准文本；" +
        "包仍按 `package.json` 中声明的许可证标识分发。",
      "",
      "| 组件 | 版本 | 许可证 | 来源 |",
      "| --- | --- | --- | --- |",
    );
    for (const pkg of overrides) {
      lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.overrideLicense || pkg.license} | ${pkg.overrideSource} |`);
    }
  }
  const withNotice = packages.filter((pkg) => pkg.noticeSource);
  if (withNotice.length > 0) {
    lines.push(
      "",
      "## 补充版权声明",
      "",
      "以下组件在许可证原文之外包含额外版权声明，声明文件位于对应文本目录的 `NOTICE`。",
      "",
      "| 组件 | 版本 | 声明文件 | 来源 |",
      "| --- | --- | --- | --- |",
    );
    for (const pkg of withNotice) {
      lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.textPath}/NOTICE | ${pkg.noticeSource} |`);
    }
  }
  lines.push(
    "",
    "## 包内未附许可证文本的组件",
    "",
    "以下组件在 `package.json` 中声明了许可证标识，但安装目录中没有可复制的许可证文件；" +
      "请以对应包仓库或发布页为准。",
    "",
    "| 组件 | 版本 | 许可证 | 仓库 |",
    "| --- | --- | --- | --- |",
  );
  for (const pkg of missing) {
    lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.license} | ${pkg.repository || "—"} |`);
  }
  lines.push("");
  fs.writeFileSync(path.join(outputDir, "THIRD-PARTY-LICENSES.md"), lines.join("\n"), "utf8");
}

function copyProjectDocuments(outputDir) {
  const notices = path.join(repoRoot, "THIRD-PARTY-NOTICES.md");
  if (fs.existsSync(notices)) {
    fs.copyFileSync(notices, path.join(outputDir, "THIRD-PARTY-NOTICES.md"));
  }
  const projectLicense = path.join(repoRoot, "LICENSE");
  if (fs.existsSync(projectLicense)) {
    fs.copyFileSync(projectLicense, path.join(outputDir, "PROJECT-LICENSE.txt"));
  }
}

function main() {
  const { output } = parseArgs(process.argv.slice(2));
  if (output !== defaultOutput && !isInside(defaultOutput, output)) {
    throw new Error("许可证输出目录必须位于 apps/desktop/third-party-licenses 下");
  }
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output, { recursive: true });
  const packages = collectPackages();
  const missing = copyLicenseTexts(output, packages);
  writeIndex(output, packages, missing);
  copyProjectDocuments(output);
  const overridesUsed = packages.filter((pkg) => pkg.overrideSource).length;
  console.log(JSON.stringify({
    output: path.relative(repoRoot, output),
    packages: packages.length,
    withLicenseText: packages.length - missing.length,
    fromPackage: packages.length - missing.length - overridesUsed,
    overrides: overridesUsed,
    withoutLicenseText: missing.length,
  }));
}

main();