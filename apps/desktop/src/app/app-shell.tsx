import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { useI18n } from "@/i18n";
import { Sidebar } from "@/components/layout/sidebar";
import { WorkspaceBar } from "@/components/chrome/workspace-bar";
import { CommandPalette, type PaletteAction } from "@/components/chrome/command-palette";
import { TabOverflowMenu } from "@/components/chrome/tab-overflow-menu";
import { Dropdown, type DropdownItem } from "@/components/ui/dropdown";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { type DraftBlockState, useWorkspaceController } from "@/app/workspace-controller";
import { ipc, isTauri } from "@/services/ipc";

interface MenuAnchor {
  x: number;
  y: number;
}

export function AppShell() {
  const { t } = useI18n();
  const controller = useWorkspaceController();
  const { pathname, hash } = useLocation();
  const contentRef = useRef<HTMLElement>(null);
  const { session, draftBlock, cancelDraftBlock } = controller;

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [tabMenu, setTabMenu] = useState<(MenuAnchor & { tabId: string | null }) | null>(null);
  const [overflow, setOverflow] = useState<MenuAnchor | null>(null);
  const [pinMenu, setPinMenu] = useState<MenuAnchor | null>(null);
  const [discardTarget, setDiscardTarget] = useState<DraftBlockState | null>(null);
  const discardConfirm = Boolean(draftBlock && discardTarget === draftBlock);
  const [closeListenerError, setCloseListenerError] = useState(false);
  const [closeListenerAttempt, setCloseListenerAttempt] = useState(0);

  const menuController = useRef(controller);
  menuController.current = controller;
  useEffect(() => {
    if (!isTauri() || !navigator.userAgent.includes("Macintosh")) return;
    let disposed = false;
    const audio = listen("mjb:stop-audio", () => {
      if(!disposed) window.dispatchEvent(new Event("mjb:stop-audio"));
    });
    void audio.catch(()=>setCloseListenerError(true));
    const stop = listen<string>("mjb:menu", ({ payload }) => {
      const current = menuController.current;
      if (disposed || current.closing || document.querySelector("dialog[open]")) return;
      if (payload === "search") setPaletteOpen(true);
      if (payload === "settings") {
        setPaletteOpen(false);
        current.goSection("settings");
      }
      if (payload === "close") {
        const active = current.session.activeView;
        if (active.type === "tab") current.closeTab(active.tabId);
        else void getCurrentWindow().close().catch(() => setCloseListenerError(true));
      }
    });
    void stop.catch(() => setCloseListenerError(true));
    return () => { disposed = true; void audio.then((unlisten)=>unlisten(),()=>{}); void stop.then((unlisten) => unlisten(), () => {}); };
  }, [closeListenerAttempt]);

  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => {
    if (pathname === "/settings" && hash === "#models") {
      document.getElementById("models")?.scrollIntoView?.({ block: "start" });
    } else {
      if (contentRef.current) contentRef.current.scrollTop = 0;
    }
  }, [pathname, hash]);

  /* ------------------------------------------------------------ 平台标记 */

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    ipc
      .appInfo()
      .then((info) => {
        if (!cancelled) document.documentElement.dataset.platform = info.platform;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------------------------------------------------------- 窗口关闭守卫 */

  const { requestWindowClose } = controller;
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let lastRequest = 0;
    const handle = (id: number | null) => {
      if (cancelled || id === null || id <= lastRequest) return;
      lastRequest = id;
      requestWindowClose(async (allow) => {
        try {
          await ipc.completeWindowClose(id, allow);
        } catch (error) {
          if (lastRequest === id) lastRequest = id - 1;
          throw error;
        }
      });
    };

    void (async () => {
      try {
        const stop = await listen<number>("mjb:window-close-requested", (event) => handle(event.payload), {
          target: { kind: "WebviewWindow", label: "main" },
        });
        if (cancelled) {
          stop();
          return;
        }
        unlisten = stop;
        handle(await ipc.pendingWindowClose());
        if (!cancelled) setCloseListenerError(false);
      } catch {
        unlisten?.();
        unlisten = undefined;
        if (!cancelled) setCloseListenerError(true);
      }
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [closeListenerAttempt, requestWindowClose]);

  /* -------------------------------------------------------------- 快捷键 */

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.metaKey && isTauri() && navigator.userAgent.includes("Macintosh") &&
          ["w", "k", ",", "q"].includes(event.key.toLowerCase())) return;
      const target = event.target as HTMLElement | null;
      const editable =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod && key === "k") {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (editable) return;

      const order: (string | null)[] = [null, ...sessionRef.current.tabs.map((tab) => tab.id)];
      const active = sessionRef.current.activeView;
      const index = active.type === "home" ? 0 : active.type === "tab" ? order.indexOf(active.tabId) : -1;

      if (mod && key === "t" && !event.shiftKey) {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (mod && event.shiftKey && key === "t") {
        event.preventDefault();
        controller.reopenClosed();
        return;
      }
      if (mod && key === "w") {
        event.preventDefault();
        if (active.type === "tab") controller.closeTab(active.tabId);
        return;
      }
      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        const next = event.shiftKey ? index - 1 : index + 1;
        const targetId = order[(next + order.length) % order.length];
        if (targetId) controller.activateTab(targetId);
        else controller.goHome();
        return;
      }
      if (mod && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        const targetId = order[Number(event.key) - 1];
        if (targetId) controller.activateTab(targetId);
        else if (Number(event.key) === 1) controller.goHome();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [controller]);

  /* ---------------------------------------------------------------- 菜单 */

  const tabMenuItems = useMemo<DropdownItem[]>(() => {
    if (!tabMenu) return [];
    if (!tabMenu.tabId) {
      return [{ id: "reopen", label: t("tabs.reopenClosed") }];
    }
    const tab = session.tabs.find((entry) => entry.id === tabMenu.tabId);
    return [
      { id: "close", label: t("tabs.close") },
      { id: "closeOthers", label: t("tabs.closeOthers") },
      { id: "closeRight", label: t("tabs.closeRight") },
      {
        id: "pin",
        label: tab?.pinned ? t("tabs.unpin") : t("tabs.pin"),
        separatorBefore: true,
      },
      { id: "copyLink", label: t("tabs.copyLink") },
      { id: "reopen", label: t("tabs.reopenClosed"), separatorBefore: true },
    ];
  }, [session.tabs, tabMenu, t]);

  const handleTabMenuSelect = useCallback(
    async (actionId: string) => {
      if (!tabMenu) return;
      const tabId = tabMenu.tabId;
      if (actionId === "reopen") {
        controller.reopenClosed();
        return;
      }
      if (!tabId) return;
      if (actionId === "close") {
        controller.closeTab(tabId);
      } else if (actionId === "closeOthers") {
        controller.closeOtherTabs(tabId);
      } else if (actionId === "closeRight") {
        controller.closeTabsToRight(tabId);
      } else if (actionId === "pin") {
        controller.togglePin(tabId);
      } else if (actionId === "copyLink") {
        const tab = session.tabs.find((entry) => entry.id === tabId);
        if (!tab) return;
        try {
          await navigator.clipboard.writeText(tab.route);
        } catch {
          // 剪贴板不可用时只提示，不影响标签状态。
        }
      }
    },
    [controller, session.tabs, tabMenu],
  );

  const paletteActions = useMemo<PaletteAction[]>(() => {
    const actions: PaletteAction[] = [
      { id: "home", label: t("palette.goHome"), group: "workspace", run: controller.goHome },
    ];
    for (const tab of session.tabs) {
      actions.push({
        id: `tab:${tab.id}`,
        label: tab.title,
        group: "workspace",
        run: () => controller.activateTab(tab.id),
      });
    }
    actions.push(
      { id: "settings", label: t("nav.settings"), group: "pages", run: () => controller.goSection("settings") },
      { id: "library", label: t("nav.library"), group: "pages", run: () => controller.goSection("library") },
      { id: "audit", label: t("nav.audit"), group: "pages", run: () => controller.goSection("audit") },
      { id: "mission", label: t("nav.mission"), group: "pages", run: () => controller.goSection("mission") },
      { id: "about", label: t("nav.about"), group: "pages", run: () => controller.goSection("about") },
      { id: "prep", label: t("nav.rolePreparation"), group: "pages", run: () => controller.goSection("preparation") },
      { id: "assets", label: t("nav.assets"), group: "pages", run: () => controller.goSection("assets") },
      { id: "interview", label: t("nav.mockInterview"), group: "pages", run: () => controller.goSection("interview") },
      { id: "training", label: t("nav.trainingCenter"), group: "pages", run: () => controller.goSection("training") },
      { id: "growth", label: t("nav.growth"), group: "pages", run: () => controller.goSection("growth") },
      { id: "gap", label: t("business.gapTitle"), group: "pages", run: () => controller.goSection("gap") },
      { id: "activity", label: t("insights.activityTitle"), group: "pages", run: () => controller.goSection("activity") },
      { id: "achievements", label: t("insights.progressTitle"), group: "pages", run: () => controller.goSection("achievements") },
      { id: "history", label: t("nav.history"), group: "pages", run: () => controller.goSection("history") },
      { id: "reopen", label: t("tabs.reopenClosed"), group: "actions", run: controller.reopenClosed },
    );
    return actions;
  }, [controller, session.tabs, t]);

  const error = closeListenerError ? "errors.windowCloseListener" : controller.persistenceError;
  const notice = error ? t(error) : controller.notice ? t(controller.notice) : controller.limitMessage;
  const canRetry = closeListenerError || error === "errors.workspaceSave" || error === "settings.layoutSaveFailed";
  const handleNoticeAction = () => {
    if (closeListenerError) setCloseListenerAttempt((current) => current + 1);
    else if (canRetry) controller.retryPersist();
    else if (controller.limitMessage && !controller.notice) controller.dismissLimit();
    else controller.dismissNotice();
  };

  return (
    <div className="mjb-shell" data-collapsed={controller.collapsed}>
      <WorkspaceBar
        collapsed={controller.collapsed}
        toggleDisabled={controller.closing}
        onToggleSidebar={controller.toggleSidebar}
        tabs={session.tabs}
        activeView={session.activeView}
        onActivateHome={controller.goHome}
        onActivateTab={controller.activateTab}
        onCloseTab={controller.closeTab}
        onTabContextMenu={(tabId, x, y) => setTabMenu({ tabId, x, y })}
        onMoveTab={controller.moveTab}
        onOpenOverflow={(x, y) => setOverflow({ x, y })}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenPinMenu={(x, y) => setPinMenu({ x, y })}
      />
      <Sidebar collapsed={controller.collapsed} />
      <main ref={contentRef} className="mjb-main" id="workspace-content" inert={controller.closing}>
        {session.activeView.type === "tab" && (
          <span className="mjb-ui-visually-hidden" role="status">
            {t("chrome.openTab")}
          </span>
        )}
        {notice && (
          <p className="mjb-layout-error mjb-note" data-tone="danger" role="alert">
            {notice}{" "}
            {(!error || canRetry) && (
              <button type="button" className="mjb-ui-button" data-variant="link" data-size="sm" onClick={handleNoticeAction}>
                {canRetry ? t("common.retry") : t("common.close")}
              </button>
            )}
          </p>
        )}
        {controller.loading ? (
          <div className="mjb-page" aria-busy="true">
            <p className="mjb-note">{t("common.loading")}</p>
          </div>
        ) : (
          <Outlet context={controller} />
        )}
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions} />

      {tabMenu && (
        <Dropdown
          open
          x={tabMenu.x}
          y={tabMenu.y}
          label={t("chrome.tabActions")}
          items={tabMenuItems}
          onSelect={(id) => void handleTabMenuSelect(id)}
          onClose={() => setTabMenu(null)}
        />
      )}

      {overflow && (
        <TabOverflowMenu
          x={overflow.x}
          y={overflow.y}
          tabs={session.tabs}
          activeTabId={session.activeView.type === "tab" ? session.activeView.tabId : null}
          onActivate={(tabId) => {
            controller.activateTab(tabId);
            setOverflow(null);
          }}
          onClose={(tabId) => {
            controller.closeTab(tabId);
            setOverflow(null);
          }}
          onTogglePin={(tabId) => controller.togglePin(tabId)}
          onDismiss={() => setOverflow(null)}
        />
      )}

      {pinMenu && (
        <Dropdown
          open
          x={pinMenu.x}
          y={pinMenu.y}
          label={t("chrome.pin")}
          items={[
            { id: "home", label: t("nav.workbench") },
            { id: "settings", label: t("nav.settings") },
            { id: "library", label: t("nav.library") },
          ]}
          onSelect={(id) => {
            if (id === "home") controller.goHome();
            else if (id === "settings") controller.goSection("settings");
            else controller.goSection("library");
          }}
          onClose={() => setPinMenu(null)}
        />
      )}

      <Dialog
        open={Boolean(draftBlock)}
        onClose={() => {
          if (discardConfirm) setDiscardTarget(null);
          else cancelDraftBlock();
        }}
        title={discardConfirm ? t("draft.discardConfirmTitle") : t("draft.blockedTitle")}
        description={discardConfirm ? t("draft.discardConfirmDescription") : draftBlock?.message || (draftBlock?.messageKey ? t(draftBlock.messageKey) : undefined)}
        tone={discardConfirm ? "danger" : "default"}
        footer={
          discardConfirm ? (
            <>
              <Button variant="ghost" onClick={() => setDiscardTarget(null)}>
                {t("draft.discardCancel")}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDiscardTarget(null);
                  draftBlock?.discard();
                }}
              >
                {t("draft.discardConfirmAction")}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  cancelDraftBlock();
                  setDiscardTarget(null);
                }}
              >
                {t("draft.keep")}
              </Button>
              <Button variant="danger" onClick={() => setDiscardTarget(draftBlock)}>
                {t("draft.discard")}
              </Button>
              <Button variant="primary" onClick={() => draftBlock?.retry()}>
                {t("draft.retry")}
              </Button>
            </>
          )
        }
      >
        {!discardConfirm && <p>{t("draft.blockedDescription")}</p>}
      </Dialog>


    </div>
  );
}
