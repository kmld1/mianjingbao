import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useLocation, useNavigate } from "react-router-dom";
import {
  createDefaultSession,
  workspaceTabId,
  type ActiveView,
  type ObjectTabKind,
  type SectionKey,
  type WorkspaceSession,
  type WorkspaceSessionStatus,
} from "@mianjingbao/contracts";
import { useI18n } from "@/i18n";
import { drainPreferenceWrites, IpcError, ipc, isTauri } from "@/services/ipc";
import { draftRegistry, type DraftFlushHandler } from "@/app/draft-registry";
import {
  resolveSessionTabs,
  storageUnavailableResolver,
  type ObjectResolver,
} from "@/app/object-resolution";
import { bareRouteSection, classifyPath, pathForSection, pathForView, HOME_PATH } from "@/app/tab-policy";
import {
  activateHome,
  activateSection,
  closeOthers,
  closeTab as closeTabInStore,
  closeToRight,
  createObjectTab,
  findTab,
  focusTab,
  moveTab as moveTabInStore,
  openTab,
  renameTab,
  restoreClosed,
  togglePin as togglePinInStore,
} from "@/app/tab-store";
import { workspaceSessionStore } from "@/app/workspace-session";

export interface DraftBlockState {
  key: string;
  message: string;
  messageKey?: string;
  retry: () => void;
  discard: () => void;
}

export interface WorkspaceController {
  session: WorkspaceSession;
  loading: boolean;
  readOnly: boolean;
  status: WorkspaceSessionStatus | null;
  notice: string | null;
  dismissNotice: () => void;
  draftBlock: DraftBlockState | null;
  cancelDraftBlock: () => void;
  persistenceError: string | null;
  retryPersist: () => void;
  closing: boolean;
  requestWindowClose: (complete: (allow: boolean) => Promise<void>) => void;
  limitMessage: string | null;
  dismissLimit: () => void;
  collapsed: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => Promise<boolean>;
  goHome: () => void;
  goSection: (key: SectionKey) => void;
  activateTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  closeTabsToRight: (tabId: string) => void;
  togglePin: (tabId: string) => void;
  moveTab: (from: number, to: number) => void;
  reopenClosed: () => void;
  refreshTabs: () => void;
  setTabTitle: (tabId: string, title: string) => void;
}

function viewToPath(view: ActiveView): string {
  if (view.type === "home") return HOME_PATH;
  if (view.type === "section") return pathForSection(view.key);
  return pathForView({ type: "object", ...splitTabId(view.tabId) });
}

function splitTabId(tabId: string): { kind: ObjectTabKind; entityId: string } {
  const index = tabId.indexOf(":");
  return {
    kind: tabId.slice(0, index) as ObjectTabKind,
    entityId: tabId.slice(index + 1),
  };
}

/** 活动视图的草稿 key：对象标签用 tabId，Section 用 `section:key`。 */
export function flushKeyFor(view: ActiveView): string | null {
  if (view.type === "tab") return view.tabId;
  if (view.type === "section") return `section:${view.key}`;
  return null;
}

/**
 * 工作区控制器：路由是唯一运行时事实源，Session 只保存恢复镜像。
 * 所有会导致视图卸载的动作都先执行草稿 flush；失败时阻止动作并给出可操作对话框。
 */
export function useWorkspaceController(
  resolver: ObjectResolver = storageUnavailableResolver,
): WorkspaceController {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();

  const [session, setSessionState] = useState<WorkspaceSession>(createDefaultSession);
  const [loading, setLoading] = useState(true);
  const [readOnly, setReadOnly] = useState(false);
  const [status, setStatus] = useState<WorkspaceSessionStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draftBlock, setDraftBlock] = useState<DraftBlockState | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [limitMessage, setLimitMessage] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [closing, setClosing] = useState(false);
  const [layoutError, setLayoutError] = useState(false);

  const sessionRef = useRef(session);
  const collapsedRef = useRef(false);
  const loadedRef = useRef(false);
  const readOnlyRef = useRef(false);
  const desiredSnapshot = useRef<string | null>(null);
  const saveRevision = useRef(0);
  const closingRef = useRef(false);
  const layoutRevision = useRef(0);
  const layoutWrite = useRef<Promise<boolean> | undefined>(undefined);
  const layoutRetry = useRef<boolean | undefined>(undefined);
  const lastSavedLayout = useRef(false);
  const initialPath = useRef(location.pathname);
  const queuedClose = useRef<((allow: boolean) => Promise<void>) | undefined>(undefined);
  const abandonedConflict = useRef<number | undefined>(undefined);
  /** 读取失败时无从得知磁盘上的真实会话：禁止用默认会话覆盖它。 */
  const loadFailedRef = useRef(false);


  const persist = useCallback((target: WorkspaceSession, force = false) => {
    // A failed read or a future schema must never be overwritten by a default snapshot.
    if (loadFailedRef.current || readOnlyRef.current) return;
    const snapshot = JSON.stringify(target);
    if (!force && snapshot === desiredSnapshot.current) return;
    desiredSnapshot.current = snapshot;
    const revision = ++saveRevision.current;
    void workspaceSessionStore.save(target).then(
      () => {
        if (revision === saveRevision.current) setPersistenceError(null);
      },
      (error: unknown) => {
        if (revision !== saveRevision.current) return;
        if (error instanceof IpcError && error.details?.reason === "future_session_version") {
          readOnlyRef.current = true;
          setReadOnly(true);
          setPersistenceError("settings.workspaceFutureVersion");
        } else if (error instanceof IpcError && error.details?.reason === "workspace_session_changed") {
          setPersistenceError("errors.workspaceConflict");
        } else {
          setPersistenceError("errors.workspaceSave");
        }
      },
    );
  }, []);

  const setSession = useCallback((update: WorkspaceSession | ((current: WorkspaceSession) => WorkspaceSession)) => {
    const next = typeof update === "function" ? update(sessionRef.current) : update;
    if (next === sessionRef.current) return;
    sessionRef.current = next;
    setSessionState(next);
    if (loadedRef.current) persist(next);
  }, [persist]);

  /* ---------------------------------------------------------------- 载入 */

  useLayoutEffect(() => {
    if (!loadedRef.current) initialPath.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { load } = await workspaceSessionStore.load();
        if (cancelled) return;
        readOnlyRef.current = load.readOnly;
        setReadOnly(load.readOnly);
        setStatus(load.status);
        if (load.status === "recovered_corrupt") setNotice("settings.workspaceCorrupt");
        if (load.status === "recovered_unsupported_version") {
          setNotice("settings.workspaceFutureVersion");
        }

        // SEC-03：只有 CONFIRMED_DELETED 会被移除；其他状态一律保留。
        const resolved = await resolveSessionTabs(load.session, resolver);
        if (cancelled) return;
        desiredSnapshot.current = JSON.stringify(load.session);
        if (resolved.dropped.length > 0) {
          setNotice("settings.workspaceReadFailed");
        }

        // 深链接优先：URL 是唯一运行时事实源（§16.3）。
        const pathname = initialPath.current;
        const initial = classifyPath(pathname);
        if (initial.type === "object") {
          const tabId = workspaceTabId(initial.kind, initial.entityId);
          const existing = findTab(resolved.session, tabId);
          if (resolved.dropped.some((tab) => tab.id === tabId)) {
            setSession(activateHome(resolved.session));
            void navigate(HOME_PATH, { replace: true, flushSync: true });
          } else if (existing) {
            setSession(focusTab(resolved.session, existing.id));
          } else {
            const opened = openTab(
              resolved.session,
              createObjectTab(initial.kind, initial.entityId, t(`object.kind.${initial.kind}`)),
            );
            if (opened.ok) {
              setSession(opened.session);
            } else {
              setLimitMessage(t("tabs.limitReached"));
              navigate(HOME_PATH, { replace: true });
              setSession(activateHome(resolved.session));
            }
          }
        } else if (initial.type === "section") {
          setSession(activateSection(resolved.session, initial.key));
        } else {
          const next = initial.type === "unknown" ? activateHome(resolved.session) : resolved.session;
          setSession(next);
          const target = viewToPath(next.activeView);
          // Restore before releasing the Outlet, including the index redirect.
          if (pathname !== target) void navigate(target, { replace: true, flushSync: true });
        }
        loadedRef.current = true;
        persist(sessionRef.current);
        setLoading(false);
      } catch {
        if (cancelled) return;
        loadFailedRef.current = true;
        loadedRef.current = true;
        setLoading(false);
        setNotice("settings.workspaceReadFailed");
        setStatus("recovered_corrupt");
      }
    })();
    return () => {
      cancelled = true;
    };
    // 只在挂载时载入一次；resolver/location 的变化不影响恢复基线。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ------------------------------------------------------------ 路由同步 */

  useLayoutEffect(() => {
    if (loading) return;
    const current = sessionRef.current;
    const view = classifyPath(location.pathname);

    if (view.type === "unknown") {
      const section = bareRouteSection(location.pathname);
      if (section) {
        if (current.activeView.type !== "section" || current.activeView.key !== section) {
          setSession(activateSection(current, section));
        }
        return;
      }
      navigate(HOME_PATH, { replace: true });
      return;
    }

    if (view.type === "home") {
      if (current.activeView.type !== "home") setSession(activateHome(current));
      return;
    }

    if (view.type === "section") {
      if (current.activeView.type === "section" && current.activeView.key === view.key) return;
      setSession(activateSection(current, view.key));
      return;
    }

    const tabId = workspaceTabId(view.kind, view.entityId);
    const existing = findTab(current, tabId);
    if (existing) {
      if (current.activeView.type === "tab" && current.activeView.tabId === tabId) return;
      setSession(focusTab(current, tabId));
      return;
    }

    const result = openTab(
      current,
      createObjectTab(view.kind, view.entityId, t(`object.kind.${view.kind}`)),
    );
    if (!result.ok) {
      setLimitMessage(t("tabs.limitReached"));
      navigate(HOME_PATH, { replace: true });
      return;
    }
    setSession(result.session);
  }, [location.pathname, loading, navigate, setSession, t]);

  /* ---------------------------------------------------------------- 布局 */

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void ipc.getWindowLayout().then((layout) => {
      if (cancelled || layoutRevision.current !== 0) return;
      lastSavedLayout.current = layout.sidebarCollapsed;
      collapsedRef.current = layout.sidebarCollapsed;
      setCollapsed(layout.sidebarCollapsed);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const setSidebarCollapsed = useCallback((next: boolean): Promise<boolean> => {
    if (closingRef.current) return Promise.resolve(false);
    const revision = ++layoutRevision.current;
    collapsedRef.current = next;
    setCollapsed(next);
    if (!isTauri()) return Promise.resolve(true);
    const previous = layoutWrite.current;
    const save = async () => {
      try {
        const saved = await ipc.setSidebarCollapsed(next);
        lastSavedLayout.current = saved.sidebarCollapsed;
        if (revision === layoutRevision.current) {
          layoutRetry.current = undefined;
          setLayoutError(false);
        }
        return true;
      } catch {
        if (revision === layoutRevision.current) {
          collapsedRef.current = lastSavedLayout.current;
          setCollapsed(lastSavedLayout.current);
          layoutRetry.current = next;
          setLayoutError(true);
        }
        return false;
      }
    };
    const write = previous ? previous.then(save) : save();
    layoutWrite.current = write;
    void write.then(() => {
      if (layoutWrite.current === write) layoutWrite.current = undefined;
    });
    return write;
  }, []);

  const toggleSidebar = useCallback(() => {
    void setSidebarCollapsed(!collapsedRef.current);
  }, [setSidebarCollapsed]);

  /* All view changes share the same draft decision. React Router supplies
     blocked Link, programmatic, and Back/Forward transitions. */

  const guardRevision = useRef(0);
  const guarding = useRef(false);
  const cancelGuard = useRef<(() => void) | undefined>(undefined);
  const approvedNavigation = useRef<string | null>(null);
  const routePending = useRef(false);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (closingRef.current) return true;
    if (approvedNavigation.current === nextLocation.pathname) return false;
    const key = flushKeyFor(sessionRef.current.activeView);
    if (!key || !draftRegistry.has(key)) return false;
    return routePending.current ||
      currentLocation.pathname !== nextLocation.pathname ||
      currentLocation.search !== nextLocation.search;
  });

  const cancelDraftBlock = useCallback(() => {
    guardRevision.current += 1;
    guarding.current = false;
    const cancel = cancelGuard.current;
    cancelGuard.current = undefined;
    setDraftBlock(null);
    cancel?.();
  }, []);

  const runWithFlush = useCallback((
    keys: readonly string[],
    action: () => void,
    messageKey: string,
    { cancel, stillCurrent = () => true, prepareClose }: {
      cancel?: () => void;
      stillCurrent?: () => boolean;
      prepareClose?: () => Promise<boolean>;
    } = {},
  ) => {
    const revision = ++guardRevision.current;
    guarding.current = true;
    cancelGuard.current = cancel;
    setDraftBlock(null);
    const pending = [...new Set(keys)];
    const checked = new Map<string, DraftFlushHandler>();
    let prepared = false;
    const allowed = () => revision === guardRevision.current && stillCurrent();
    const proceed = async (index: number) => {
      while (allowed()) {
        if (index === pending.length && prepareClose) {
          // A background editor may register while a draft or IPC is in flight.
          // Check its current registration before sending the native approval.
          for (const key of draftRegistry.keys()) {
            if (checked.get(key) !== draftRegistry.registration(key)) pending.push(key);
          }
          if (index === pending.length && !prepared) {
            prepared = await prepareClose();
            if (!allowed()) return;
            if (prepared) continue;
            cancelGuard.current = undefined;
            guarding.current = false;
            cancel?.();
            return;
          }
        }
        if (index === pending.length) break;
        const key = pending[index]!;
        if (draftRegistry.has(key)) {
          prepared = false;
          const { outcome, registration } = await draftRegistry.flushRegistered(key);
          if (!allowed()) return;
          if (outcome.status === "blocked") {
            const blockedIndex = index;
            setDraftBlock({
              key,
              message: outcome.message ?? "",
              messageKey: outcome.messageKey ?? messageKey,
              retry: () => { setDraftBlock(null); void proceed(blockedIndex); },
              discard: () => {
                if (registration) checked.set(key, registration);
                setDraftBlock(null);
                void proceed(blockedIndex + 1);
              },
            });
            return;
          }
          if (registration) checked.set(key, registration);
        }
        index += 1;
      }
      if (!allowed()) return;
      cancelGuard.current = undefined;
      guarding.current = false;
      action();
    };
    void proceed(0);
  }, []);

  const activeKeys = useCallback((): string[] => {
    const key = flushKeyFor(sessionRef.current.activeView);
    return key ? [key] : [];
  }, []);

  const viewedLocation = useRef(location.key);
  useLayoutEffect(() => {
    if (viewedLocation.current === location.key) return;
    viewedLocation.current = location.key;
    if (!closingRef.current && guarding.current) cancelDraftBlock();
  }, [location.key, cancelDraftBlock]);

  const latestBlocker = useRef(blocker);
  useLayoutEffect(() => {
    latestBlocker.current = blocker;
    routePending.current = blocker.state === "blocked";
    if (blocker.state !== "blocked") return;
    if (closingRef.current) {
      blocker.reset();
      return;
    }
    runWithFlush(activeKeys(), blocker.proceed, "draft.switchBlocked", {
      cancel: blocker.reset,
      stillCurrent: () => latestBlocker.current === blocker,
    });
  }, [blocker, activeKeys, runWithFlush]);

  useEffect(() => {
    const preventUnload = (event: BeforeUnloadEvent) => {
      if (draftRegistry.keys().length === 0) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => {
      window.removeEventListener("beforeunload", preventUnload);
      guardRevision.current += 1;
    };
  }, []);

  const requestWindowClose = useCallback(function requestClose(complete: (allow: boolean) => Promise<void>) {
    if (closingRef.current || !loadedRef.current) {
      queuedClose.current = complete;
      return;
    }
    cancelDraftBlock();
    closingRef.current = true;
    setClosing(true);
    const release = () => {
      closingRef.current = false;
      setClosing(false);
      const next = queuedClose.current;
      queuedClose.current = undefined;
      if (next) requestClose(next);
    };
    const cancel = async () => {
      try {
        await complete(false);
      } catch {
        setPersistenceError("errors.windowClose");
      } finally {
        release();
      }
    };
    const prepareClose = async (): Promise<boolean> => {
      try {
        // Wait for operations already started by the view or by controls.
        const writes = await Promise.allSettled([
          workspaceSessionStore.drain(),
          drainPreferenceWrites(),
          layoutWrite.current,
        ]);
        const [sessionWrite, preferenceWrite, sidebarWrite] = writes;
        const error: unknown = sessionWrite.status === "rejected" ? sessionWrite.reason : undefined;
        const isConflict = error instanceof IpcError &&
          ["future_session_version", "workspace_session_changed"].includes(String(error.details?.reason));
        // An explicit second close may abandon only uncommitted changes after a conflict.
        const confirmedConflict = isConflict && abandonedConflict.current === saveRevision.current;
        if (isConflict && !confirmedConflict) {
          abandonedConflict.current = saveRevision.current;
          setPersistenceError("errors.closeSessionConflict");
          return false;
        }
        if ((sessionWrite.status === "rejected" && !confirmedConflict) ||
            preferenceWrite.status === "rejected" || sidebarWrite.status === "rejected" ||
            sidebarWrite.value === false) {
          setPersistenceError((error) => error ?? "errors.closeSaveFailed");
          return false;
        }
        return true;
      } catch {
        setPersistenceError("errors.closeSaveFailed");
        return false;
      }
    };
    const finish = () => {
      void complete(true).catch(() => {
        setPersistenceError("errors.windowClose");
        release();
      });
    };
    runWithFlush([...activeKeys(), ...draftRegistry.keys()], finish, "draft.windowBlocked", {
      cancel: () => { void cancel(); },
      prepareClose,
    });
  }, [activeKeys, cancelDraftBlock, runWithFlush]);

  useLayoutEffect(() => {
    if (loading || !queuedClose.current) return;
    const complete = queuedClose.current;
    queuedClose.current = undefined;
    requestWindowClose(complete);
  }, [loading, requestWindowClose]);

  const goHome = useCallback(() => { void navigate(HOME_PATH, { flushSync: true }); }, [navigate]);
  const goSection = useCallback((key: SectionKey) => { void navigate(pathForSection(key), { flushSync: true }); }, [navigate]);
  const activateTab = useCallback((tabId: string) => {
    const tab = findTab(sessionRef.current, tabId);
    if (tab) void navigate(tab.route, { flushSync: true });
  }, [navigate]);

  const mutateView = useCallback((next: WorkspaceSession) => {
    const previous = sessionRef.current;
    if (next === previous) return;
    setSession(next);
    const target = viewToPath(next.activeView);
    if (target === viewToPath(previous.activeView)) return;
    approvedNavigation.current = target;
    try {
      void navigate(target, { replace: true, flushSync: true });
    } finally {
      approvedNavigation.current = null;
    }
  }, [navigate, setSession]);

  const closeTabs = useCallback((edit: (current: WorkspaceSession) => WorkspaceSession) => {
    if (closingRef.current) return;
    cancelDraftBlock();
    const current = sessionRef.current;
    const next = edit(current);
    if (next === current) return;
    const kept = new Set(next.tabs.map((tab) => tab.id));
    const removed = current.tabs.filter((tab) => !kept.has(tab.id)).map((tab) => tab.id);
    const leaving = viewToPath(next.activeView) !== viewToPath(current.activeView);
    runWithFlush([...removed, ...(leaving ? activeKeys() : [])], () => {
      // Re-evaluate against the live snapshot, while the original affected tabs remain stable.
      mutateView(edit(sessionRef.current));
    }, "draft.closeBlocked");
  }, [activeKeys, cancelDraftBlock, mutateView, runWithFlush]);

  const closeTab = useCallback((tabId: string) => closeTabs((current) => closeTabInStore(current, tabId)), [closeTabs]);
  const closeOtherTabs = useCallback((tabId: string) => closeTabs((current) => closeOthers(current, tabId)), [closeTabs]);
  const closeTabsToRight = useCallback((tabId: string) => closeTabs((current) => closeToRight(current, tabId)), [closeTabs]);

  const togglePin = useCallback((tabId: string) => {
    if (!closingRef.current) setSession((current) => togglePinInStore(current, tabId));
  }, [setSession]);

  const moveTab = useCallback((from: number, to: number) => {
    if (closingRef.current || guarding.current) return;
    setSession((current) => moveTabInStore(current, from, to));
  }, [setSession]);

  const reopenClosed = useCallback(() => {
    if (closingRef.current) return;
    cancelDraftBlock();
    const tabId = sessionRef.current.closed[0]?.id;
    if (!tabId) return;
    runWithFlush(activeKeys(), () => {
      const result = restoreClosed(sessionRef.current, tabId);
      if (!result.ok) {
        if (result.reason === "limit_reached") setLimitMessage(t("tabs.restoreLimitReached"));
        if (result.reason === "already_open") {
          setNotice("tabs.restoreAlreadyOpen");
          mutateView(result.session);
        }
        return;
      }
      mutateView(result.session);
    }, "draft.switchBlocked");
  }, [activeKeys, cancelDraftBlock, mutateView, runWithFlush, t]);

  const setTabTitle = useCallback((tabId: string, title: string) => {
    if (!closingRef.current) setSession((current) => renameTab(current, tabId, title));
  }, [setSession]);

  const refreshTabs = useCallback(() => {
    if (closingRef.current) return;
    const snapshot = sessionRef.current;
    void resolveSessionTabs(snapshot, resolver).then((resolved) => {
      if (sessionRef.current !== snapshot || closingRef.current || guarding.current) return;
      if (resolved.dropped.some((tab) => draftRegistry.has(tab.id))) return;
      if (resolved.dropped.length > 0) setNotice("settings.workspaceReadFailed");
      mutateView(resolved.session);
    });
  }, [mutateView, resolver]);

  const dismissNotice = useCallback(() => setNotice(null), []);
  const dismissLimit = useCallback(() => setLimitMessage(null), []);
  const retryPersist = useCallback(() => {
    if (closingRef.current) return;
    if (persistenceError !== "errors.workspaceSave" && layoutRetry.current !== undefined) {
      void setSidebarCollapsed(layoutRetry.current);
    } else {
      persist(sessionRef.current, true);
    }
  }, [persist, persistenceError, setSidebarCollapsed]);

  return useMemo<WorkspaceController>(
    () => ({
      session,
      loading,
      readOnly,
      status,
      notice,
      dismissNotice,
      draftBlock,
      cancelDraftBlock,
      persistenceError: persistenceError ?? (layoutError ? "settings.layoutSaveFailed" : null),
      retryPersist,
      closing,
      requestWindowClose,
      limitMessage,
      dismissLimit,
      collapsed,
      toggleSidebar,
      setSidebarCollapsed,
      goHome,
      goSection,
      activateTab,
      closeTab,
      closeOtherTabs,
      closeTabsToRight,
      togglePin,
      moveTab,
      reopenClosed,
      refreshTabs,
      setTabTitle,
    }),
    [
      session,
      loading,
      readOnly,
      status,
      notice,
      dismissNotice,
      draftBlock,
      cancelDraftBlock,
      persistenceError,
      layoutError,
      retryPersist,
      closing,
      requestWindowClose,
      limitMessage,
      dismissLimit,
      collapsed,
      toggleSidebar,
      setSidebarCollapsed,
      goHome,
      goSection,
      activateTab,
      closeTab,
      closeOtherTabs,
      closeTabsToRight,
      togglePin,
      moveTab,
      reopenClosed,
      refreshTabs,
      setTabTitle,
    ],
  );
}
