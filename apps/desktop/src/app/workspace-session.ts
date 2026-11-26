/**
 * 工作区会话持久化适配器。
 *
 * - 桌面运行时走 Rust 单文件偏好（`preferences.json.workspaceSession`），由 Rust 独立校验；
 * - 浏览器预览仅用 `sessionStorage` 演示，明确标记为 demo，不冒充持久化；
 * - 写入串行化，失败向上抛出（不静默、不声称已保存）。
 */

import {
  createDefaultSession,
  validateWorkspaceSession,
  type WorkspaceSession,
  type WorkspaceSessionLoad,
} from "@mianjingbao/contracts";
import { IpcError, ipc, isTauri } from "@/services/ipc";

const BROWSER_KEY = "mjb.workspace-session";

export type PersistenceSource = "ipc" | "browser-demo";

export interface LoadedSession {
  load: WorkspaceSessionLoad;
  source: PersistenceSource;
}

export class WorkspaceSessionStore {
  private latest: Promise<WorkspaceSession> | undefined;
  private loading: Promise<LoadedSession> | undefined;
  private base: WorkspaceSession | undefined;
  private readOnly = false;

  /** 高版本数据保护期间为 true；调用方必须禁用写入入口。 */
  get isReadOnly(): boolean {
    return this.readOnly;
  }

  load(): Promise<LoadedSession> {
    if (this.loading) return this.loading;
    const write = this.latest;
    const read = async () => {
      await write?.catch(() => undefined);
      const loaded = await this.read();
      if (this.latest === write) this.latest = undefined;
      return loaded;
    };
    this.loading = read().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async read(): Promise<LoadedSession> {
    if (!isTauri()) {
      return { load: loadFromBrowser(), source: "browser-demo" };
    }
    const load = await ipc.getWorkspaceSession();
    this.readOnly = load.readOnly;
    this.base = load.session;
    return { load, source: "ipc" };
  }

  /** 串行写入；失败抛出，绝不返回成功。 */
  save(session: WorkspaceSession): Promise<WorkspaceSession> {
    const previous = this.latest;
    const write = () => this.write(session);
    const run = previous ? previous.then(write, write) : write();
    this.latest = run;
    return run;
  }

  /** A newer queued snapshot can supersede either a success or a failure. */
  async drain(): Promise<void> {
    for (let pending = this.latest; pending; pending = this.latest) {
      try {
        await pending;
      } catch (error) {
        if (pending === this.latest) throw error;
      }
      if (pending === this.latest) return;
    }
  }

  private async write(session: WorkspaceSession): Promise<WorkspaceSession> {
    if (isTauri() && !this.base) await this.read();
    if (this.readOnly) {
      throw new IpcError({
        code: "WORKSPACE_READ_ONLY",
        message: "工作区数据来自更高版本，已停止写入以保护数据。请升级应用。",
      });
    }
    const parsed = validateWorkspaceSession(session);
    if (!parsed.ok) {
      throw new IpcError({
        code: "WORKSPACE_INVALID",
        message: `工作区数据无效：${parsed.reason}（${parsed.field}）`,
      });
    }
    if (!isTauri()) {
      writeBrowser(parsed.session);
      return parsed.session;
    }
    const saved = await ipc.setWorkspaceSession(parsed.session, this.base!);
    this.base = saved;
    return saved;
  }
}

function loadFromBrowser(): WorkspaceSessionLoad {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(BROWSER_KEY);
  } catch {
    raw = null;
  }
  if (!raw) {
    return { session: createDefaultSession(), status: "recovered_missing", readOnly: false };
  }
  try {
    const parsed = validateWorkspaceSession(JSON.parse(raw));
    if (parsed.ok) return { session: parsed.session, status: "ok", readOnly: false };
  } catch {
    // 落到 recovered_corrupt。
  }
  return { session: createDefaultSession(), status: "recovered_corrupt", readOnly: false };
}

function writeBrowser(session: WorkspaceSession): void {
  try {
    sessionStorage.setItem(BROWSER_KEY, JSON.stringify(session));
  } catch {
    // 浏览器预览的存储不可用不影响桌面运行时；调用方仍拿到已校验会话。
  }
}

export const workspaceSessionStore = new WorkspaceSessionStore();