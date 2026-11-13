import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MODE_KEY, readMode, THEME_BOOTSTRAP } from "./theme-state";

describe("desktop appearance", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("starts in system mode without a saved preference", () => {
    expect(readMode()).toBe("system");
  });

  test("uses the port-independent cookie before an old local preference", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { cookie: `NEXT_LOCALE=zh-CN; ${MODE_KEY}=light` });
    vi.stubGlobal("localStorage", { getItem: () => "dark" });
    expect(readMode()).toBe("light");
    vi.stubGlobal("document", { cookie: "" });
    expect(readMode()).toBe("dark");
  });

  test.each([
    ["", false, false],
    ["", true, true],
    [`${MODE_KEY}=light`, true, false],
    [`${MODE_KEY}=dark`, false, true],
  ])("applies the right first-paint theme for %s with OS dark=%s", (cookie, osDark, dark) => {
    const toggle = vi.fn();
    runInNewContext(THEME_BOOTSTRAP, {
      document: { cookie, documentElement: { classList: { toggle } } },
      localStorage: { getItem: () => null },
      matchMedia: () => ({ matches: osDark }),
    });
    expect(toggle).toHaveBeenCalledWith("dark", dark);
  });
});
