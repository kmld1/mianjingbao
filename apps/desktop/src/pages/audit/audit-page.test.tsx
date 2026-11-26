import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuditPage } from "./audit-page";

const audit = vi.hoisted(() => ({
  summary: vi.fn().mockResolvedValue({
    runs: 2,
    runningRuns: 1,
    failedRuns: 0,
    deniedCalls: 1,
    memories: 1,
    candidateMemories: 1,
    events: 3,
    lastEventAt: "2026-01-01T00:00:00.000+00:00",
  }),
  runs: vi.fn().mockResolvedValue([
    {
      id: "run-1",
      status: "running",
      modelProviderId: "openai-compatible",
      modelName: "synthetic",
      createdAt: "2020-01-01T00:00:00.000+00:00",
      completedAt: null,
      toolCallCount: 2,
      okCount: 1,
      deniedCount: 1,
      errorCount: 0,
      stale: true,
    },
  ]),
  run: vi.fn().mockResolvedValue({
    run: {
      id: "run-1",
      status: "running",
      modelProviderId: "openai-compatible",
      modelName: "synthetic",
      createdAt: "2020-01-01T00:00:00.000+00:00",
      completedAt: null,
      toolCallCount: 2,
      okCount: 1,
      deniedCount: 1,
      errorCount: 0,
      stale: true,
    },
    calls: [
      {
        id: "call-1",
        toolName: "read_skills",
        status: "ok",
        denialCode: null,
        errorCode: null,
        evidenceCount: 0,
        createdAt: "2020-01-01T00:00:00.000+00:00",
      },
      {
        id: "call-2",
        toolName: "unknown",
        status: "denied",
        denialCode: "AGENT_TOOL_DENIED",
        errorCode: null,
        evidenceCount: 0,
        createdAt: "2020-01-01T00:00:01.000+00:00",
      },
    ],
    memories: [
      {
        id: "memory-1",
        layer: "episodic",
        kind: "skill",
        status: "candidate",
        evidenceCount: 1,
        updatedAt: "2020-01-01T00:00:02.000+00:00",
      },
    ],
    recommendation: null,
  }),
  events: vi.fn().mockResolvedValue([
    {
      id: "event-1",
      kind: "memory.proposed",
      subjectKind: "memory",
      subjectId: "memory-1",
      detail: {
        layer: "episodic",
        status: "candidate",
        content: "SECRET-MEMORY-BODY",
      },
      createdAt: "2020-01-01T00:00:00.000+00:00",
    },
  ]),
}));

const eventLog = vi.hoisted(() => ({
  list: vi.fn().mockResolvedValue([
    {
      id: "log-1",
      event: "feedback.submitted",
      meta: { feedbackId: "f1" },
      createdAt: "2026-11-26T00:00:00.000+00:00",
    },
  ]),
  export: vi.fn().mockResolvedValue({
    path: "C:\\logs\\events.json",
    bytes: 128,
    sha256: "feedface",
    count: 1,
  }),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: { audit, eventLog },
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {
    useI18n: () => ({ t }),
    useOptionalI18n: () => ({ t, locale: "zh-CN", setLocale: async () => {} }),
    localizedError: (_error: unknown, fallback: string) => fallback,
  };
});

afterEach(cleanup);

it("shows runs, denial codes and only projected event fields", async () => {
  render(<AuditPage />);
  await screen.findByText("run-1");
  expect(screen.getByText("audit.staleRun")).toBeInTheDocument();
  expect(screen.getByText("audit.totalRuns")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "audit.showDetail" }));
  await screen.findByText("AGENT_TOOL_DENIED");
  expect(screen.getByText("memory-1")).toBeInTheDocument();
  expect(audit.run).toHaveBeenCalledWith("run-1");

  fireEvent.click(screen.getByRole("button", { name: "audit.tabEvents" }));
  await screen.findByText("memory.proposed");
  expect(screen.getByText("episodic")).toBeInTheDocument();
  expect(screen.queryByText("SECRET-MEMORY-BODY")).not.toBeInTheDocument();
});

it("lists the local event log and exports it to an explicit path", async () => {
  render(<AuditPage />);
  await screen.findByText("run-1");
  fireEvent.click(screen.getByRole("button", { name: "audit.tabLog" }));
  await screen.findByText("feedback.submitted");
  expect(eventLog.list).toHaveBeenCalledWith({ limit: 100 });

  fireEvent.change(screen.getByLabelText("audit.logExportPath"), {
    target: { value: "C:\\logs\\events.json" },
  });
  fireEvent.click(screen.getByRole("button", { name: "audit.logExport" }));
  await screen.findByText("feedface");
  expect(eventLog.export).toHaveBeenCalledWith("C:\\logs\\events.json", { limit: 100 });
});

it("applies date, category and status filters before querying", async () => {
  render(<AuditPage />);
  await screen.findByText("audit.filters");
  fireEvent.change(screen.getByLabelText("audit.category"), {
    target: { value: "memory" },
  });
  fireEvent.change(screen.getByLabelText("audit.runStatus"), {
    target: { value: "failed" },
  });
  fireEvent.change(screen.getByLabelText("audit.from"), {
    target: { value: "2026-01-01" },
  });
  fireEvent.click(screen.getByRole("button", { name: "audit.apply" }));
  await waitFor(() =>
    expect(audit.runs).toHaveBeenCalledWith({
      from: "2026-01-01",
      to: undefined,
      status: "failed",
      kind: "memory",
      search: undefined,
      limit: 50,
    }),
  );
  expect(audit.events).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "memory", limit: 50 }),
  );
});
