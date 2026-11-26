/**
 * 对象解析状态（SEC-03 / OAP-07）。
 *
 * 只有 `CONFIRMED_DELETED`（明确永久删除证据）允许自动丢弃恢复标签；
 * `TEMPORARILY_UNAVAILABLE` / `STORAGE_UNAVAILABLE` / `READ_ERROR` 必须保留并可重试。
 * 读取失败、资料库未挂载、权限异常一律不得当作删除。
 */

import { isWorkspaceTitle, type ObjectTabKind, type WorkspaceSession, type WorkspaceTab } from "@mianjingbao/contracts";
import { draftRegistry } from "@/app/draft-registry";

export const OBJECT_RESOLUTION_STATUSES = [
  "VALID",
  "CONFIRMED_DELETED",
  "TEMPORARILY_UNAVAILABLE",
  "STORAGE_UNAVAILABLE",
  "READ_ERROR",
] as const;

export type ObjectResolutionStatus = (typeof OBJECT_RESOLUTION_STATUSES)[number];

export interface ObjectResolution {
  status: ObjectResolutionStatus;
  /** 解析成功时的最新显示名。 */
  title?: string;
  /** 面向用户的状态说明；不得包含绝对路径或数据正文。 */
  detail?: string;
  detailKey?: string;
}

export type ObjectResolver = (
  kind: ObjectTabKind,
  entityId: string,
) => Promise<ObjectResolution>;

/**
 * G1-A 默认解析器：业务数据库（M2）尚未接入，因此所有对象都是
 * `STORAGE_UNAVAILABLE`——不猜测、不判定为删除、不打开伪造数据。
 */
export const storageUnavailableResolver: ObjectResolver = async () => ({
  status: "STORAGE_UNAVAILABLE",
  detailKey: "object.storageUnavailableDetail",
});

/** 默认解析器返回 true 表示仍应保留标签。 */
export function isRetainableStatus(status: ObjectResolutionStatus): boolean {
  return status !== "CONFIRMED_DELETED";
}

export interface ResolutionOutcome {
  session: WorkspaceSession;
  /** 仅 `CONFIRMED_DELETED` 的标签会被移除。 */
  dropped: WorkspaceTab[];
  /** 保留但非 VALID 的标签，需要向用户提示可重试。 */
  retained: { tab: WorkspaceTab; resolution: ObjectResolution }[];
}

/**
 * 对会话中的对象标签批量解析。
 * - `VALID`：可更新标题；
 * - `CONFIRMED_DELETED`：移除标签并记录；
 * - 其他：保留标签，不修改业务数据；
 * - 若活动标签被丢弃，活动视图回 home。
 */
export async function resolveSessionTabs(
  session: WorkspaceSession,
  resolver: ObjectResolver,
): Promise<ResolutionOutcome> {
  const dropped: WorkspaceTab[] = [];
  const retained: { tab: WorkspaceTab; resolution: ObjectResolution }[] = [];
  const tabs: WorkspaceTab[] = [];

  for (const tab of session.tabs) {
    let resolution: ObjectResolution;
    try {
      resolution = await resolver(tab.kind, tab.entityId);
    } catch {
      resolution = {
        status: "READ_ERROR",
        detailKey: "object.readErrorDetail",
      };
    }

    if (resolution.status === "CONFIRMED_DELETED" && !draftRegistry.has(tab.id)) {
      dropped.push(tab);
      continue;
    }

    const next: WorkspaceTab = { ...tab };
    if (resolution.status === "VALID" && isWorkspaceTitle(resolution.title)) next.title = resolution.title;
    tabs.push(next);
    if (resolution.status !== "VALID") retained.push({ tab: next, resolution });
  }

  const droppedIds = new Set(dropped.map((tab) => tab.id));
  let activeView = session.activeView;
  if (activeView.type === "tab" && droppedIds.has(activeView.tabId)) {
    activeView = { type: "home" };
  }

  return {
    session: {
      version: session.version,
      tabs,
      activeView,
      closed: session.closed.filter((tab) => !droppedIds.has(tab.id)),
    },
    dropped,
    retained,
  };
}