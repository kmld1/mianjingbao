import { describe, expect, it } from "vitest";
import { SECTION_KEYS } from "@mianjingbao/contracts";
import {
  HOME_PATH,
  SECTION_PATHS,
  bareRouteSection,
  classifyPath,
  pathForSection,
  pathForTab,
  pathForView,
} from "./tab-policy";

describe("tab-policy", () => {
  it("home 与根路径都归类为 home", () => {
    expect(classifyPath("/")).toEqual({ type: "home" });
    expect(classifyPath("/dashboard")).toEqual({ type: "home" });
  });

  it("工作区页面不产生对象标签", () => {
    for (const key of SECTION_KEYS) {
      expect(classifyPath(SECTION_PATHS[key]), key).toEqual({ type: "section", key });
    }
  });

  it("分类审计和岗位差距页面并保留各自的恢复路径", () => {
    expect(classifyPath("/audit")).toEqual({ type: "section", key: "audit" });
    expect(classifyPath("/growth/gap")).toEqual({ type: "section", key: "gap" });
    expect(pathForSection("audit")).toBe("/audit");
    expect(pathForSection("gap")).toBe("/growth/gap");
  });

  it("对象路由在 Section 之后匹配，不会把 /analysis 当成对象", () => {
    expect(classifyPath("/analysis")).toEqual({ type: "section", key: "preparation" });
    expect(classifyPath("/analysis/abc")).toEqual({
      type: "object",
      kind: "analysis",
      entityId: "abc",
    });
  });

  it("七种对象 kind 都可识别", () => {
    for (const kind of ["case", "resume", "jd", "analysis", "interview", "training", "report"]) {
      expect(classifyPath(`/${kind}/id_1`)).toEqual({ type: "object", kind, entityId: "id_1" });
    }
  });

  it("未知路由不产生标签", () => {
    expect(classifyPath("/nope")).toEqual({ type: "unknown" });
    expect(classifyPath("/resume/../x")).toEqual({ type: "unknown" });
    expect(classifyPath("https://evil.example")).toEqual({ type: "unknown" });
  });

  it("裸路由归属到 Section", () => {
    expect(bareRouteSection("/resume")).toBe("preparation");
    expect(bareRouteSection("/jd")).toBe("preparation");
    expect(bareRouteSection("/interview-review")).toBe("interview");
    expect(bareRouteSection("/profile")).toBe("growth");
    expect(bareRouteSection("/dashboard")).toBeNull();
  });

  it("路径生成与 Section/对象一一对应", () => {
    expect(pathForSection("settings")).toBe("/settings");
    expect(pathForTab({ kind: "jd", entityId: "abc" })).toBe("/jd/abc");
    expect(pathForView({ type: "home" })).toBe(HOME_PATH);
    expect(pathForView({ type: "object", kind: "report", entityId: "r1" })).toBe("/report/r1");
  });

  it("尾部斜杠被规范化", () => {
    expect(classifyPath("/library/")).toEqual({ type: "section", key: "library" });
    expect(classifyPath("/resume/abc/")).toEqual({ type: "object", kind: "resume", entityId: "abc" });
  });
});
