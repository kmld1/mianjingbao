import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MockInterviewPage } from "./mock-interview-page";

const { session: defaultSession, interviews } = vi.hoisted(() => {
  const session = {
    id: "session-1",
    caseId: "",
    targetRole: "后端工程师",
    jdSummary: "Rust",
    mode: "technical",
    status: "completed",
    currentRound: 1,
    totalRounds: 1,
    overallScore: 75,
    scoreSource: "rust_scoring",
    rubricKey: "interview.v1",
    rubricVersion: "1",
    evidenceGroupId: "group-1",
    operationId: "op-1",
    providerId: "ollama",
    modelId: "qwen-test",
    questionPromptVersion: "interview-question-v1",
    evaluationPromptVersion: "interview-evaluation-v1",
    createdAt: "2026-01-01T00:00:00.000+00:00",
    updatedAt: "2026-01-01T00:00:00.000+00:00",
    rounds: [
      {
        id: "round-1",
        sessionId: "session-1",
        roundIndex: 0,
        question: "介绍项目",
        answer: "我负责订单系统",
        followUpQuestion: "",
        followUpType: "none",
        followUpReason: "",
        score: 75,
        feedback: "结构清晰",
        improvementTip: "补充指标",
        dimensions: { logic: 75 },
        outputStatus: "complete",
        providerId: "ollama",
        modelId: "qwen-test",
        promptVersion: "interview-evaluation-v1",
        createdAt: "2026-01-01T00:00:00.000+00:00",
        updatedAt: "2026-01-01T00:00:00.000+00:00",
      },
    ],
  };
  return {
    session,
    interviews: {
      create: vi.fn(),
      submit: vi.fn(),
      complete: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      abort: vi.fn(),
      list: vi.fn().mockResolvedValue([session]),
      get: vi.fn().mockResolvedValue(session),
      compare: vi.fn().mockResolvedValue({
        comparable: true,
        reasons: [],
        from: {
          id: "session-1", targetRole: "后端工程师", mode: "technical", status: "completed",
          overallScore: 65, roundCount: 2, totalRounds: 2, rubricKey: "interview.v1",
          rubricVersion: "1", scoreSource: "rust_scoring", createdAt: "2026-01-01T00:00:00.000+00:00",
        },
        to: {
          id: "session-2", targetRole: "后端工程师", mode: "technical", status: "completed",
          overallScore: 85, roundCount: 2, totalRounds: 2, rubricKey: "interview.v1",
          rubricVersion: "1", scoreSource: "rust_scoring", createdAt: "2026-01-02T00:00:00.000+00:00",
        },
        overallDelta: 20,
        rounds: [
          {
            roundIndex: 0, questionFrom: "Q1", questionTo: "Q1", scoreFrom: 60, scoreTo: 80,
            delta: 20, dimensions: [{ dimension: "logic", from: 60, to: 80, delta: 20 }],
          },
        ],
        evidence: { from: 2, to: 2 },
      }),
      report: vi.fn().mockResolvedValue({
        id: "report-1",
        kind: "interview",
        sourceId: "session-1",
        title: "模拟面试报告 · 后端工程师",
        fileName: "report-1.md",
        markdown: "# 模拟面试报告\n\n正式总分：75",
        revision: "r1",
        generatedRevision: "interview.v1@1",
        sourceRoute: "/object/interview/session-1",
        relatedLinks: [],
        status: "active",
        titleCustomized: false,
        createdAt: "2026-01-01T00:00:00.000+00:00",
        updatedAt: "2026-01-01T00:00:00.000+00:00",
        externalModified: false,
      }),
    },
  };
});

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: {
    ai: { settings: async () => ({ mode: "local_only", providers: [] }) },
    assets: { companies: async () => [] },
  },
  extendedIpc: { interviews },
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {
    useI18n: () => ({ t }),
    useOptionalI18n: () => ({ t, locale: "zh-CN", setLocale: async () => {} }),
    localizedError: (_error: unknown, fallback: string) => fallback,
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  interviews.list.mockResolvedValue([defaultSession]);
});

it("compares two completed interviews and shows the formal deltas", async () => {
  const first = defaultSession;
  const second = { ...first, id: "session-2", overallScore: 85, createdAt: "2026-01-02T00:00:00.000+00:00" };
  interviews.list.mockResolvedValueOnce([first, second]);
  render(<MemoryRouter><MockInterviewPage /></MemoryRouter>);
  await screen.findByText("business.compareTitle");
  fireEvent.change(screen.getByLabelText("business.compareFrom"), { target: { value: "session-1" } });
  fireEvent.change(screen.getByLabelText("business.compareTo"), { target: { value: "session-2" } });
  fireEvent.click(screen.getByRole("button", { name: "business.compareAction" }));
  await screen.findByText("business.compareComparable");
  expect(interviews.compare).toHaveBeenCalledWith("session-1", "session-2");
  expect(screen.getAllByText("+20").length).toBeGreaterThan(0);
});

it("opens the formal report only for a completed interview", async () => {
  render(<MemoryRouter><MockInterviewPage /></MemoryRouter>);
  const button = await screen.findByRole("button", { name: "business.viewReport" });
  fireEvent.click(button);
  const region = await screen.findByRole("region", { name: "模拟面试报告 · 后端工程师" });
  await waitFor(() => expect(within(region).getByText(/正式总分：75/)).toBeInTheDocument());
  expect(interviews.report).toHaveBeenCalledWith("session-1");
});
import { MemoryRouter } from "react-router-dom";
