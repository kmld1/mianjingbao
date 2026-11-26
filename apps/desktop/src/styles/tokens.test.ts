/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TOKENS_FILE = [
  join(process.cwd(), "src", "styles", "tokens.css"),
  join(process.cwd(), "apps", "desktop", "src", "styles", "tokens.css"),
].find(existsSync);
if (!TOKENS_FILE) throw new Error("tokens.css not found");
const CSS = readFileSync(TOKENS_FILE, "utf8");

type Vars = Record<string, string>;

function block(selector: string): Vars {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`missing block ${selector}`);
  const end = CSS.indexOf("\n}", start);
  const body = CSS.slice(start, end);
  const vars: Vars = {};
  for (const match of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

function resolve(name: string, scopes: Vars[]): string {
  for (const scope of [...scopes].reverse()) {
    const value = scope[name];
    if (!value) continue;
    const variable = value.match(/^var\((--[\w-]+)\)$/);
    if (variable) return resolve(variable[1], scopes);
    return value;
  }
  throw new Error(`unresolved ${name}`);
}

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const root = block(":root");
const dark = block(':root[data-theme="dark"]');

describe("F41 accent presets", () => {
  it("默认品牌（ink）保留暖白/墨绿基线", () => {
    expect(root["--mjb-background"]).toBe("#f8f7f4");
    expect(root["--mjb-primary"]).toBe("#315f4c");
    expect(dark["--mjb-primary"]).toBe("#a3cab3");
  });

  it("全部预设与深浅主题达到正文 4.5:1 对比度", () => {
    const accents = [
      ["ink", [], []],
      ["moss", [block(':root[data-accent="moss"]')], [block(':root[data-theme="dark"][data-accent="moss"]')]],
      ["stone", [block(':root[data-accent="stone"]')], [block(':root[data-theme="dark"][data-accent="stone"]')]],
      ["amber", [block(':root[data-accent="amber"]')], [block(':root[data-theme="dark"][data-accent="amber"]')]],
    ] as const;
    for (const [name, lightAccent, darkAccent] of accents) {
      for (const [theme, scopes] of [
        ["light", [root, ...lightAccent]],
        ["dark", [root, dark, ...darkAccent]],
      ] as const) {
        const primary = resolve("--mjb-primary", [...scopes]);
        const foreground = resolve("--mjb-primary-foreground", [...scopes]);
        const background = resolve("--mjb-background", [...scopes]);
        expect(contrast(primary, foreground), `${name} ${theme} primary/foreground`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(primary, background), `${name} ${theme} primary/background`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(resolve("--mjb-foreground", [...scopes]), background), `${name} ${theme} body`).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(resolve("--mjb-muted-foreground", [...scopes]), background),
          `${name} ${theme} muted`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
