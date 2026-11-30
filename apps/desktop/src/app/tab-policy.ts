/**
 * 路由 ↔ 工作区视图策略。
 *
 * React Router 是 URL 的唯一运行时事实源；本模块只做分类，不保存状态。
 * 权威映射：MJB_UNIFIED_APP_CHROME_SPEC §16.1。
 */

import {
  isObjectTabKind,
  parseObjectRoute,
  type ObjectTabKind,
  type SectionKey,
  type WorkspaceTab,
} from "@mianjingbao/contracts";

export const HOME_PATH = "/dashboard";

/** Section Landing：固定侧栏入口，不创建对象标签（OAP-01）。 */
export const SECTION_PATHS: Record<SectionKey, string> = {
  mission: "/mission",
  preparation: "/analysis",
  assets: "/assets",
  about: "/about",
  interview: "/mock-interview",
  training: "/training-center",
  growth: "/growth",
  gap: "/growth/gap",
  activity: "/growth/activity",
  achievements: "/growth/achievements",
  history: "/history",
  library: "/library",
  audit: "/audit",
  settings: "/settings",
};

export type RouteView =
  | { type: "home" }
  | { type: "section"; key: SectionKey }
  | { type: "object"; kind: ObjectTabKind; entityId: string }
  | { type: "unknown" };

/** 先精确匹配 Section，再匹配对象参数路由（`/analysis` ≠ `/analysis/:id`）。 */
export function classifyPath(pathname: string): RouteView {
  const path = normalise(pathname);
  if (path === "/" || path === HOME_PATH) return { type: "home" };

  for (const [key, value] of Object.entries(SECTION_PATHS) as [SectionKey, string][]) {
    if (path === value) return { type: "section", key };
  }

  const parsed = parseObjectRoute(path);
  if (parsed) return { type: "object", kind: parsed.kind, entityId: parsed.entityId };

  return { type: "unknown" };
}

/** `/resume` 之类的裸路由是所属 Section 的创建/子视图，不产生标签。 */
export function bareRouteSection(pathname: string): SectionKey | null {
  const path = normalise(pathname);
  if (path === "/jd" || path === "/resume") return "preparation";
  if (path === "/interview-review") return "interview";
  if (path === "/profile") return "growth";
  if (path === "/sample") return "about";
  return null;
}

export function pathForSection(key: SectionKey): string {
  return SECTION_PATHS[key];
}

export function pathForTab(tab: Pick<WorkspaceTab, "kind" | "entityId">): string {
  return `/${tab.kind}/${tab.entityId}`;
}

export function pathForView(view: RouteView): string {
  switch (view.type) {
    case "home":
      return HOME_PATH;
    case "section":
      return pathForSection(view.key);
    case "object":
      return `/${view.kind}/${view.entityId}`;
    default:
      return HOME_PATH;
  }
}

export function isObjectKind(value: string): value is ObjectTabKind {
  return isObjectTabKind(value);
}

function normalise(pathname: string): string {
  if (!pathname) return "/";
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return trimmed || "/";
}
