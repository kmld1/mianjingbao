/**
 * 草稿 flush 注册表（SEC-02 / OAP-03）。
 *
 * `NO_OP_FLUSH != PERSISTED_DRAFT`：
 * - 只有确认**没有草稿**的纯展示视图才返回 `clean`；
 * - 有草稿且保存成功返回 `saved`；
 * - 有草稿但保存失败（或处理器抛出）返回 `blocked`，调用方必须阻止切换/关闭。
 *
 * G1-A 不提供真实草稿持久化：默认无注册即 `clean`，G4 注入共享草稿队列。
 */

export type DraftFlushStatus = "clean" | "saved" | "blocked";

export interface DraftFlushOutcome {
  status: DraftFlushStatus;
  /** `blocked` 时面向用户的原因；不得含敏感内容。 */
  message?: string;
  messageKey?: string;
}

export type DraftFlushHandler = () => Promise<DraftFlushOutcome>;

export const CLEAN_FLUSH: DraftFlushOutcome = { status: "clean" };

export class DraftFlushRegistry {
  private readonly handlers = new Map<string, DraftFlushHandler>();
  private readonly pending = new Map<DraftFlushHandler, Promise<DraftFlushOutcome>>();

  keys(): string[] {
    return [...this.handlers.keys()];
  }

  /** 返回注销函数；重复注册同一 key 以最后一次为准。 */
  register(key: string, handler: DraftFlushHandler): () => void {
    this.handlers.set(key, handler);
    return () => {
      if (this.handlers.get(key) === handler) this.handlers.delete(key);
    };
  }

  has(key: string): boolean {
    return this.handlers.has(key);
  }

  registration(key: string): DraftFlushHandler | undefined {
    return this.handlers.get(key);
  }

  /** 未注册视为无草稿（clean）；处理器异常一律视为 blocked，不当作已保存。 */
  async flush(key: string): Promise<DraftFlushOutcome> {
    return (await this.flushRegistered(key)).outcome;
  }

  async flushRegistered(key: string): Promise<{
    outcome: DraftFlushOutcome;
    registration?: DraftFlushHandler;
  }> {
    const handler = this.handlers.get(key);
    if (!handler) return { outcome: CLEAN_FLUSH };
    let write = this.pending.get(handler);
    if (!write) {
      write = Promise.resolve().then(handler).then((outcome) => {
        if (outcome.status === "saved" || outcome.status === "clean") return outcome;
        return {
          status: "blocked" as const,
          message: outcome.message,
          messageKey: outcome.messageKey ?? "draft.saveFailed",
        };
      }).catch(() => ({ status: "blocked" as const, messageKey: "draft.saveFailed" }));
      this.pending.set(handler, write);
    }
    const outcome = await write;
    if (this.pending.get(handler) === write) this.pending.delete(handler);
    // A replacement registration during the save owns the current draft.
    if (this.has(key) && this.handlers.get(key) !== handler) return this.flushRegistered(key);
    return { outcome, registration: handler };
  }

  async flushAll(keys: string[]): Promise<DraftFlushOutcome> {
    for (const key of keys) {
      const outcome = await this.flush(key);
      if (outcome.status === "blocked") return outcome;
    }
    return CLEAN_FLUSH;
  }

  clear(): void {
    this.handlers.clear();
    this.pending.clear();
  }
}

/** 应用共享注册表。 */
export const draftRegistry = new DraftFlushRegistry();
