/**
 * 工作区会话契约（TypeScript 侧）。
 *
 * 权威定义：docs/design/MJB_UNIFIED_APP_CHROME_SPEC.md §16。
 * Rust 侧 `apps/desktop/src-tauri/src/workspace.rs` 必须逐字段同构，
 * 且**独立**完成校验，不依赖本文件的 guard。
 *
 * 硬规则：
 * - 标签总数上限 10 = Home（隐式）+ 9 个对象标签；
 * - `tab.id === kind + ":" + entityId`；
 * - `route` 必须是 canonical 应用内对象路由 `/kind/entityId`；
 * - `activeView` 三态：home / section / tab。
 */

export const WORKSPACE_SESSION_VERSION = 1 as const;

export const OBJECT_TAB_KINDS = [
  "case",
  "resume",
  "jd",
  "analysis",
  "interview",
  "training",
  "report",
] as const;

export type ObjectTabKind = (typeof OBJECT_TAB_KINDS)[number];

export const SECTION_KEYS = [
  "mission",
  "preparation",
  "assets",
  "about",
  "interview",
  "training",
  "growth",
  "gap",
  "activity",
  "achievements",
  "history",
  "library",
  "audit",
  "settings",
] as const;

export type SectionKey = (typeof SECTION_KEYS)[number];

export const WORKSPACE_LIMITS = {
  /** 对象标签上限；home 隐式存在，总数 = 1 + maxObjectTabs = 10。 */
  maxObjectTabs: 9,
  maxClosedTabs: 9,
  maxTitleLength: 120,
  /** entityId 长度上限；只允许 [A-Za-z0-9_-]。 */
  maxEntityIdLength: 128,
} as const;

export interface WorkspaceTab {
  /** 必须等于 `${kind}:${entityId}`。 */
  id: string;
  kind: ObjectTabKind;
  entityId: string;
  /** 最后已知显示名；恢复时重新解析。1–120 字符。 */
  title: string;
  /** Canonical 应用内路由：`/${kind}/${entityId}`。 */
  route: string;
  pinned: boolean;
}

export type ActiveView =
  | { type: "home" }
  | { type: "section"; key: SectionKey }
  | { type: "tab"; tabId: string };

export interface WorkspaceSession {
  version: typeof WORKSPACE_SESSION_VERSION;
  /** 对象标签，最多 9；home 不在数组内。 */
  tabs: WorkspaceTab[];
  activeView: ActiveView;
  /** 最近关闭，最多 9，最近的在前。 */
  closed: WorkspaceTab[];
}

export const WORKSPACE_SESSION_STATUSES = [
  "ok",
  "recovered_missing",
  "recovered_corrupt",
  "recovered_unsupported_version",
] as const;

export type WorkspaceSessionStatus = (typeof WORKSPACE_SESSION_STATUSES)[number];

export interface WorkspaceSessionLoad {
  session: WorkspaceSession;
  status: WorkspaceSessionStatus;
  /** true 时禁止调用 set_workspace_session（高版本数据保护，OAP-08/SEC-01）。 */
  readOnly: boolean;
}

/* -------------------------------------------------------------- 校验 */

/** 对象身份校验失败原因。Rust `details.reason` 使用同一套字面量。 */
export const WORKSPACE_VALIDATION_REASONS = [
  "session.version_invalid",
  "session.not_object",
  "session.tabs_invalid",
  "session.closed_invalid",
  "session.active_view_invalid",
  "tabs.too_many",
  "closed.too_many",
  "tab.not_object",
  "tab.kind_invalid",
  "tab.entity_id_invalid",
  "tab.id_mismatch",
  "tab.id_duplicate",
  "tab.title_invalid",
  "tab.route_invalid",
  "tab.route_kind_mismatch",
  "tab.route_id_mismatch",
  "tab.pinned_invalid",
  "active_view.type_invalid",
  "active_view.section_invalid",
  "active_view.tab_missing",
] as const;

export type WorkspaceValidationReason = (typeof WORKSPACE_VALIDATION_REASONS)[number];

export type WorkspaceValidation =
  | { ok: true; session: WorkspaceSession }
  | { ok: false; reason: WorkspaceValidationReason; field: string };

const ENTITY_ID = /^[A-Za-z0-9_-]+$/;
const OBJECT_ROUTE = /^\/([a-z]+)\/([A-Za-z0-9_-]+)$/;
const MAX_ENTITY_ID = WORKSPACE_LIMITS.maxEntityIdLength;

export function isObjectTabKind(value: unknown): value is ObjectTabKind {
  return typeof value === "string" && (OBJECT_TAB_KINDS as readonly string[]).includes(value);
}

export function isSectionKey(value: unknown): value is SectionKey {
  return typeof value === "string" && (SECTION_KEYS as readonly string[]).includes(value);
}

export function isValidEntityId(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_ENTITY_ID && ENTITY_ID.test(value);
}

/** Canonical 对象路由：唯一合法形态 `/kind/entityId`。 */
export function canonicalObjectRoute(kind: ObjectTabKind, entityId: string): string {
  return `/${kind}/${entityId}`;
}

export function workspaceTabId(kind: ObjectTabKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

/**
 * 解析对象路由。拒绝外部 URL、协议、路径遍历、分隔符、查询串、片段与百分号编码。
 * 返回 null 表示不是合法的应用内对象路由。
 */
export function parseObjectRoute(route: string): { kind: ObjectTabKind; entityId: string } | null {
  if (typeof route !== "string") return null;
  if (route.length === 0 || route.length > 256) return null;
  // 显式拒绝：协议注入、路径遍历、反斜杠、查询串、片段、百分号编码（含双重编码）。
  if (route.includes("://") || route.includes("..") || route.includes("\\")) return null;
  if (route.includes("?") || route.includes("#") || route.includes("%")) return null;
  if (route.includes("//")) return null;
  const match = OBJECT_ROUTE.exec(route);
  if (!match) return null;
  const [, kind, entityId] = match;
  if (!isObjectTabKind(kind) || !isValidEntityId(entityId)) return null;
  return { kind, entityId };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(reason: WorkspaceValidationReason, field: string): WorkspaceValidation {
  return { ok: false, reason, field };
}

/** Rust counts Unicode scalar values, including non-BMP characters. */
export function isWorkspaceTitle(title: unknown): title is string {
  return typeof title === "string" &&
    /[^\p{White_Space}]/u.test(title) &&
    !/[\uD800-\uDFFF]/u.test(title) &&
    Array.from(title).length <= WORKSPACE_LIMITS.maxTitleLength;
}

export function truncateWorkspaceTitle(title: string): string {
  return Array.from(title).slice(0, WORKSPACE_LIMITS.maxTitleLength).join("");
}

function validateTab(value: unknown, field: string): WorkspaceValidation | WorkspaceTab {
  if (!isPlainObject(value)) return fail("tab.not_object", field);
  const { id, kind, entityId, title, route, pinned } = value;
  if (!isObjectTabKind(kind)) return fail("tab.kind_invalid", `${field}.kind`);
  if (!isValidEntityId(entityId)) return fail("tab.entity_id_invalid", `${field}.entityId`);
  if (typeof id !== "string" || id !== workspaceTabId(kind, entityId)) {
    return fail("tab.id_mismatch", `${field}.id`);
  }
  if (!isWorkspaceTitle(title)) {
    return fail("tab.title_invalid", `${field}.title`);
  }
  if (typeof route !== "string") return fail("tab.route_invalid", `${field}.route`);
  const parsed = parseObjectRoute(route);
  if (!parsed) return fail("tab.route_invalid", `${field}.route`);
  if (parsed.kind !== kind) return fail("tab.route_kind_mismatch", `${field}.route`);
  if (parsed.entityId !== entityId) return fail("tab.route_id_mismatch", `${field}.route`);
  if (typeof pinned !== "boolean") return fail("tab.pinned_invalid", `${field}.pinned`);
  return { id, kind, entityId, title, route, pinned };
}

function isTab(value: WorkspaceValidation | WorkspaceTab): value is WorkspaceTab {
  return "kind" in value && "entityId" in value && "route" in value;
}

/** 运行时校验（IPC 响应 guard 与 store 输入共用）。 */
export function validateWorkspaceSession(value: unknown): WorkspaceValidation {
  if (!isPlainObject(value)) return fail("session.not_object", "session");
  if (value.version !== WORKSPACE_SESSION_VERSION) return fail("session.version_invalid", "version");
  if (!Array.isArray(value.tabs)) return fail("session.tabs_invalid", "tabs");
  if (!Array.isArray(value.closed)) return fail("session.closed_invalid", "closed");
  if (value.tabs.length > WORKSPACE_LIMITS.maxObjectTabs) return fail("tabs.too_many", "tabs");
  if (value.closed.length > WORKSPACE_LIMITS.maxClosedTabs) return fail("closed.too_many", "closed");

  const tabs: WorkspaceTab[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.tabs.length; index += 1) {
    const result = validateTab(value.tabs[index], `tabs[${index}]`);
    if (!isTab(result)) return result;
    if (seen.has(result.id)) return fail("tab.id_duplicate", `tabs[${index}].id`);
    seen.add(result.id);
    tabs.push(result);
  }

  const closed: WorkspaceTab[] = [];
  for (let index = 0; index < value.closed.length; index += 1) {
    const result = validateTab(value.closed[index], `closed[${index}]`);
    if (!isTab(result)) return result;
    closed.push(result);
  }

  const activeView = validateActiveView(value.activeView, seen);
  if ("ok" in activeView) return activeView;

  return { ok: true, session: { version: WORKSPACE_SESSION_VERSION, tabs, activeView, closed } };
}

function validateActiveView(value: unknown, tabIds: Set<string>): ActiveView | WorkspaceValidation {
  if (!isPlainObject(value)) return fail("session.active_view_invalid", "activeView");
  if (value.type === "home") return { type: "home" };
  if (value.type === "section") {
    if (!isSectionKey(value.key)) return fail("active_view.section_invalid", "activeView.key");
    return { type: "section", key: value.key };
  }
  if (value.type === "tab") {
    if (typeof value.tabId !== "string" || !tabIds.has(value.tabId)) {
      return fail("active_view.tab_missing", "activeView.tabId");
    }
    return { type: "tab", tabId: value.tabId };
  }
  return fail("active_view.type_invalid", "activeView.type");
}

/** 默认会话：home、无标签、无最近关闭。 */
export function createDefaultSession(): WorkspaceSession {
  return { version: WORKSPACE_SESSION_VERSION, tabs: [], activeView: { type: "home" }, closed: [] };
}

/** 深拷贝，避免调用方与 store 共享引用。 */
export function cloneSession(session: WorkspaceSession): WorkspaceSession {
  return {
    version: session.version,
    tabs: session.tabs.map((tab) => ({ ...tab })),
    activeView: { ...session.activeView },
    closed: session.closed.map((tab) => ({ ...tab })),
  };
}
