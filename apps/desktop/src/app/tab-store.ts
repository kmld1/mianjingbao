/**
 * 工作区标签模型 —— 纯函数，不依赖 DOM、Router 或 IPC。
 *
 * 硬规则（MJB_UNIFIED_APP_CHROME_SPEC §16.2 / OAP-05）：
 * - home 隐式存在且不可关闭；`tabs` 只保存对象标签；
 * - `tab.id === `${kind}:${entityId}``，同一对象重复打开只聚焦；
 * - 对象标签上限 9（Home + 9 = 10）；最近关闭上限 9，最近的在前；
 * - 关闭活动标签后优先右邻、其次左邻、最后 home。
 */

import {
  WORKSPACE_LIMITS,
  isWorkspaceTitle,
  truncateWorkspaceTitle,
  WORKSPACE_SESSION_VERSION,
  cloneSession,
  workspaceTabId,
  canonicalObjectRoute,
  type ActiveView,
  type ObjectTabKind,
  type SectionKey,
  type WorkspaceSession,
  type WorkspaceTab,
} from "@mianjingbao/contracts";

export type OpenTabResult =
  | { ok: true; session: WorkspaceSession; tabId: string; created: boolean; focused: boolean }
  | { ok: false; reason: "limit_reached"; session: WorkspaceSession; tabId: string };

export type RestoreResult =
  | { ok: true; session: WorkspaceSession; tabId: string }
  | { ok: false; reason: "empty" | "limit_reached" | "already_open"; session: WorkspaceSession };

export function createObjectTab(
  kind: ObjectTabKind,
  entityId: string,
  title: string,
  options: { pinned?: boolean } = {},
): WorkspaceTab {
  return {
    id: workspaceTabId(kind, entityId),
    kind,
    entityId,
    title: truncateWorkspaceTitle(title),
    route: canonicalObjectRoute(kind, entityId),
    pinned: options.pinned ?? false,
  };
}

export function findTab(session: WorkspaceSession, tabId: string): WorkspaceTab | undefined {
  return session.tabs.find((tab) => tab.id === tabId);
}

export function activeTab(session: WorkspaceSession): WorkspaceTab | undefined {
  return session.activeView.type === "tab" ? findTab(session, session.activeView.tabId) : undefined;
}

/** 打开对象：已存在则聚焦，否则追加；超出上限明确拒绝（不静默替换/删除）。 */
export function openTab(session: WorkspaceSession, tab: WorkspaceTab): OpenTabResult {
  const next = cloneSession(session);
  const existing = findTab(next, tab.id);
  if (existing) {
    next.activeView = { type: "tab", tabId: existing.id };
    return { ok: true, session: next, tabId: existing.id, created: false, focused: true };
  }
  if (next.tabs.length >= WORKSPACE_LIMITS.maxObjectTabs) {
    return { ok: false, reason: "limit_reached", session, tabId: tab.id };
  }
  next.tabs.push({ ...tab });
  next.activeView = { type: "tab", tabId: tab.id };
  return { ok: true, session: next, tabId: tab.id, created: true, focused: false };
}

export function focusTab(session: WorkspaceSession, tabId: string): WorkspaceSession {
  if (!findTab(session, tabId)) return session;
  const next = cloneSession(session);
  next.activeView = { type: "tab", tabId };
  return next;
}

export function activateSection(session: WorkspaceSession, key: SectionKey): WorkspaceSession {
  const next = cloneSession(session);
  next.activeView = { type: "section", key };
  return next;
}

export function activateHome(session: WorkspaceSession): WorkspaceSession {
  const next = cloneSession(session);
  next.activeView = { type: "home" };
  return next;
}

export function setActiveView(session: WorkspaceSession, view: ActiveView): WorkspaceSession {
  const next = cloneSession(session);
  next.activeView = { ...view };
  return next;
}

function pushClosed(closed: WorkspaceTab[], tab: WorkspaceTab): WorkspaceTab[] {
  const next = closed.filter((entry) => entry.id !== tab.id);
  next.unshift({ ...tab });
  return next.slice(0, WORKSPACE_LIMITS.maxClosedTabs);
}

/** 关闭标签；活动标签关闭时按 右邻 → 左邻 → home 选择新的活动视图。 */
export function closeTab(session: WorkspaceSession, tabId: string): WorkspaceSession {
  const index = session.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return session;
  const next = cloneSession(session);
  const [removed] = next.tabs.splice(index, 1);
  next.closed = pushClosed(next.closed, removed);

  if (next.activeView.type === "tab" && next.activeView.tabId === tabId) {
    const fallback = next.tabs[index] ?? next.tabs[index - 1];
    next.activeView = fallback ? { type: "tab", tabId: fallback.id } : { type: "home" };
  }
  return next;
}

export function closeOthers(session: WorkspaceSession, keepId: string): WorkspaceSession {
  if (!findTab(session, keepId)) return session;
  const next = cloneSession(session);
  const removed = next.tabs.filter((tab) => tab.id !== keepId);
  next.tabs = next.tabs.filter((tab) => tab.id === keepId);
  for (const tab of removed) next.closed = pushClosed(next.closed, tab);
  next.activeView = { type: "tab", tabId: keepId };
  return next;
}

export function closeToRight(session: WorkspaceSession, tabId: string): WorkspaceSession {
  const index = session.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return session;
  const next = cloneSession(session);
  const removed = next.tabs.slice(index + 1);
  if (removed.length === 0) return session;
  next.tabs = next.tabs.slice(0, index + 1);
  for (const tab of removed) next.closed = pushClosed(next.closed, tab);
  if (next.activeView.type === "tab" && !findTab(next, next.activeView.tabId)) {
    next.activeView = { type: "tab", tabId };
  }
  return next;
}

export function moveTab(session: WorkspaceSession, from: number, to: number): WorkspaceSession {
  if (from === to) return session;
  if (from < 0 || from >= session.tabs.length) return session;
  if (to < 0 || to >= session.tabs.length) return session;
  const next = cloneSession(session);
  const [moved] = next.tabs.splice(from, 1);
  next.tabs.splice(to, 0, moved);
  return next;
}

export function togglePin(session: WorkspaceSession, tabId: string): WorkspaceSession {
  const tab = findTab(session, tabId);
  if (!tab) return session;
  const next = cloneSession(session);
  const target = next.tabs.find((entry) => entry.id === tabId);
  if (target) target.pinned = !target.pinned;
  return next;
}

/** 恢复最近关闭（或指定）标签；超限时不恢复、不替换。 */
export function restoreClosed(session: WorkspaceSession, tabId?: string): RestoreResult {
  const source = tabId ? session.closed.find((tab) => tab.id === tabId) : session.closed[0];
  if (!source) return { ok: false, reason: "empty", session };
  if (findTab(session, source.id)) {
    return { ok: false, reason: "already_open", session: focusTab(session, source.id) };
  }
  if (session.tabs.length >= WORKSPACE_LIMITS.maxObjectTabs) {
    return { ok: false, reason: "limit_reached", session };
  }
  const next = cloneSession(session);
  next.closed = next.closed.filter((tab) => tab.id !== source.id);
  next.tabs.push({ ...source });
  next.activeView = { type: "tab", tabId: source.id };
  return { ok: true, session: next, tabId: source.id };
}

export function renameTab(
  session: WorkspaceSession,
  tabId: string,
  title: string,
): WorkspaceSession {
  const normalized = truncateWorkspaceTitle(title);
  if (!findTab(session, tabId) || !isWorkspaceTitle(normalized)) return session;
  const next = cloneSession(session);
  const target = next.tabs.find((tab) => tab.id === tabId);
  if (target) target.title = normalized;
  return next;
}

/** 空会话（home、无标签）。 */
export function emptySession(): WorkspaceSession {
  return {
    version: WORKSPACE_SESSION_VERSION,
    tabs: [],
    activeView: { type: "home" },
    closed: [],
  };
}

/** 供状态栏/测试使用：home + 对象标签总数。 */
export function totalTabCount(session: WorkspaceSession): number {
  return session.tabs.length + 1;
}