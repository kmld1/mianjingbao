import { describe, expect, it, vi } from "vitest";
import { DraftFlushRegistry, draftRegistry } from "./draft-registry";

describe("DraftFlushRegistry (SEC-02)", () => {
  it("未注册的 key 视为无草稿，返回 clean", async () => {
    const registry = new DraftFlushRegistry();
    await expect(registry.flush("resume:abc")).resolves.toEqual({ status: "clean" });
  });

  it("无草稿的纯展示视图可以返回 clean（no-op 只用于 clean view）", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("section:settings", async () => ({ status: "clean" }));
    await expect(registry.flush("section:settings")).resolves.toEqual({ status: "clean" });
  });

  it("保存成功返回 saved", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("resume:abc", async () => ({ status: "saved" }));
    await expect(registry.flush("resume:abc")).resolves.toEqual({ status: "saved" });
  });

  it("保存失败返回 blocked，不会被当作已保存", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("resume:abc", async () => ({ status: "blocked", message: "磁盘已满" }));
    const outcome = await registry.flush("resume:abc");
    expect(outcome.status).toBe("blocked");
    expect(outcome.message).toBe("磁盘已满");
  });

  it("处理器抛异常一律视为 blocked，不静默放行", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("resume:abc", async () => {
      throw new Error("boom");
    });
    const outcome = await registry.flush("resume:abc");
    expect(outcome.status).toBe("blocked");
    expect(outcome.messageKey).toBe("draft.saveFailed");
  });

  it("blocked 且无原因时补默认可操作文案", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("resume:abc", async () => ({ status: "blocked" }));
    const outcome = await registry.flush("resume:abc");
    expect(outcome.messageKey).toBe("draft.saveFailed");
  });

  it("注销后回到 clean", async () => {
    const registry = new DraftFlushRegistry();
    const dispose = registry.register("resume:abc", async () => ({ status: "blocked" }));
    dispose();
    await expect(registry.flush("resume:abc")).resolves.toEqual({ status: "clean" });
  });

  it("flushAll 在第一个 blocked 处停止", async () => {
    const registry = new DraftFlushRegistry();
    const later = vi.fn(async () => ({ status: "clean" as const }));
    registry.register("a", async () => ({ status: "blocked", message: "保存失败" }));
    registry.register("b", later);
    const outcome = await registry.flushAll(["a", "b"]);
    expect(outcome.status).toBe("blocked");
    expect(later).not.toHaveBeenCalled();
  });

  it("flushAll 全部 clean 时返回 clean", async () => {
    const registry = new DraftFlushRegistry();
    registry.register("a", async () => ({ status: "clean" }));
    registry.register("b", async () => ({ status: "saved" }));
    await expect(registry.flushAll(["a", "b"])).resolves.toEqual({ status: "clean" });
  });

  it("共享注册表初始为空", () => {
    expect(draftRegistry.has("resume:abc")).toBe(false);
  });
});