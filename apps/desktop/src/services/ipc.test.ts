import { describe, expect, it } from "vitest";
import { createDefaultSession, validateWorkspaceSession } from "@mianjingbao/contracts";
import { IpcError, guardWorkspaceSession, guardWorkspaceSessionLoad, ipc, isTauri } from "./ipc";

const validTab = {
  id: "resume:abc",
  kind: "resume",
  entityId: "abc",
  title: "简历",
  route: "/resume/abc",
  pinned: false,
};

it("reports identity validation at the archived tab field", () => {
  const response = validateWorkspaceSession({
    ...createDefaultSession(),
    closed: [{ ...validTab, route: "/jd/abc" }],
  });
  expect(response).toEqual({ ok: false, reason: "tab.route_kind_mismatch", field: "closed[0].route" });
});

describe("typed IPC client", () => {
  it("浏览器环境不伪造桌面数据，返回明确错误", async () => {
    expect(isTauri()).toBe(false);
    await expect(ipc.appInfo()).rejects.toBeInstanceOf(IpcError);
    await expect(ipc.health()).rejects.toMatchObject({ code: "PLATFORM_ERROR" });
    await expect(ipc.getWorkspaceSession()).rejects.toMatchObject({ code: "PLATFORM_ERROR" });
  });
});

describe("runtime guards (IPC-04)", () => {
  it("接受合法的会话响应", () => {
    const load = guardWorkspaceSessionLoad({
      session: { ...createDefaultSession(), tabs: [validTab] },
      status: "ok",
      readOnly: false,
    });
    expect(load.session.tabs[0]?.id).toBe("resume:abc");
    expect(load.readOnly).toBe(false);
  });

  it("拒绝未知状态值", () => {
    expect(() =>
      guardWorkspaceSessionLoad({ session: createDefaultSession(), status: "weird", readOnly: false }),
    ).toThrow(IpcError);
  });

  it("拒绝缺失 readOnly", () => {
    expect(() =>
      guardWorkspaceSessionLoad({ session: createDefaultSession(), status: "ok" }),
    ).toThrow(IpcError);
  });

  it("拒绝 identity 不一致的会话", () => {
    expect(() =>
      guardWorkspaceSessionLoad({
        session: { ...createDefaultSession(), tabs: [{ ...validTab, route: "/jd/abc" }] },
        status: "ok",
        readOnly: false,
      }),
    ).toThrow(IpcError);
  });

  it("拒绝非对象响应", () => {
    expect(() => guardWorkspaceSessionLoad(null)).toThrow(IpcError);
    expect(() => guardWorkspaceSessionLoad("x")).toThrow(IpcError);
    expect(() => guardWorkspaceSession("x")).toThrow(IpcError);
  });

  it("写回响应同样过 guard", () => {
    const session = guardWorkspaceSession({ ...createDefaultSession(), tabs: [validTab] });
    expect(session.tabs).toHaveLength(1);
  });
});
