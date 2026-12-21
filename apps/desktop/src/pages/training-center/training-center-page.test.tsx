import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TrainingCenterPage } from "./training-center-page";

const { training } = vi.hoisted(() => {
  const task = {
    id: "task-1",
    title: "专项训练 · inventory",
    taskType: "practice",
    status: "completed",
    targetWeakness: "提升证据",
    preScore: 0,
    postScore: 80,
    skillKey: "inventory",
    questionKind: "generated",
    questionText: "请用 STAR 结构复盘",
    rubricKey: "training.core.v2",
    rubricVersion: "2",
    parentTaskId: "",
    caseId: null,
    difficulty: "medium",
    priority: "high",
    feedback: "结构清晰",
    nextAction: "补充指标",
    answerText: "我的回答",
    tasks: [],
    completedAt: "2026-01-01T00:00:00.000+00:00",
    createdAt: "2026-01-01T00:00:00.000+00:00",
    updatedAt: "2026-01-01T00:00:00.000+00:00",
  };
  return {
    training: {
      list: vi.fn().mockResolvedValue([]),
      get: vi.fn(),
      create: vi.fn(),
      start: vi.fn(),
      evaluate: vi.fn(),
      retest: vi.fn(),
      skills: vi.fn().mockResolvedValue([
        { skillKey: "inventory", score: 60, level: "developing", evidenceCount: 2 },
      ]),
      generate: vi.fn().mockResolvedValue({
        created: [task],
        skipped: [{ skillKey: "design", reason: "INSUFFICIENT_EVIDENCE" }],
      }),
      report: vi.fn().mockResolvedValue({
        id: "report-1",
        kind: "training",
        sourceId: "task-1",
        title: "训练报告 · 库存",
        fileName: "report-1.md",
        markdown: "# 训练报告\n\n正式内容",
        revision: "r1",
        generatedRevision: "training.core.v2@2",
        sourceRoute: "/object/training/task-1",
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
    drafts: {
      get: vi.fn().mockResolvedValue(null),
      save: vi.fn().mockResolvedValue({version: 1}),
    },
    ai: {
      settings: async () => ({
        mode: "local_only",
        activeProvider: "fake",
        providers: [{ providerId: "fake", model: "fake-model" }],
      }),
    },
    assets: {
      roleTaskResults: vi.fn().mockResolvedValue([]),
      evaluateRoleTask: vi.fn(),
      startRoleTask: vi.fn(),
    },
  },
  extendedIpc: { training },
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {
    useI18n: () => ({ t, locale: "zh-CN" }),
    useOptionalI18n: () => ({ t, locale: "zh-CN", setLocale: async () => {} }),
    localizedError: (_error: unknown, fallback: string) => fallback,
  };
});

afterEach(() => {
  cleanup();
});

it("generates a task from a selected skill and opens its formal report", async () => {
  render(
    <MemoryRouter>
      <TrainingCenterPage />
    </MemoryRouter>,
  );
  await screen.findByText("business.generateTitle");

  const checkbox = screen.getByRole("checkbox");
  fireEvent.click(checkbox);
  fireEvent.click(screen.getByRole("button", { name: "business.generateAction" }));
  await screen.findByText(/business\.generateCreated/);
  expect(training.generate).toHaveBeenCalledWith({ skillKeys: ["inventory"], priority: "high" });
  expect(screen.getByText("business.generateInsufficient")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "business.viewReport" }));
  const region = await screen.findByRole("region", { name: "训练报告 · 库存" });
  await waitFor(() => expect(within(region).getByText(/正式内容/)).toBeInTheDocument());
  expect(training.report).toHaveBeenCalledWith("task-1");
});
const roleResult = {
  id: "result-1",
  roleTaskId: "seed_role_task_1",
  roleTaskTitle: "留存下降分析",
  roleKey: "product_manager",
  trainingTaskId: "role-1",
  totalScore: 78,
  dimensions: [
    {
      dimension: "problemUnderstanding",
      score: 80,
      evidence: "拆分清晰",
      deduction: "缺少对照",
      improvement: "补对照",
    },
  ],
  biggestConcern: "缺少同期对照",
  concernSource: "验证步骤不完整",
  riskySnippets: [],
  correctionAdvice: "补充对照后再下结论",
  evidenceCard: {
    role: "产品经理",
    scenario: "留存下降",
    highlights: [],
    starStory: "完成归因",
    missingEvidence: ["对照组"],
    resumeLine: "主导留存归因",
    reverseQuestionPrep: "准备口径说明",
    nextTrainingAdvice: "补充实验设计",
  },
  improvementPlan: ["补充对照"],
  nextTrainingTasks: ["完成追问训练"],
  confidenceNote: "证据不足处需补充事实",
  followUpAnswers: [],
  providerId: "fake",
  modelId: "fake-model",
  rubricKey: "role_task.core.v1",
  rubricVersion: "1",
  requestId: "req-1",
  createdAt: "2026-01-01T00:00:00.000+00:00",
};

function roleTask(overrides: Record<string, unknown> = {}) {
  const base = {
    id: "role-1",
    title: "岗位任务 · 留存下降",
    taskType: "practice",
    status: "pending",
    targetWeakness: "business_analysis",
    preScore: 0,
    postScore: 0,
    skillKey: "product_manager",
    questionKind: "role-task",
    questionText: "留存从 32% 降到 24%。",
    rubricKey: "role_task.core.v1",
    rubricVersion: "1",
    parentTaskId: "",
    caseId: null,
    roleTaskId: "seed_role_task_1",
    difficulty: "medium",
    priority: "high",
    feedback: "",
    nextAction: "",
    answerText: "",
    tasks: [],
    completedAt: null,
    createdAt: "2026-01-01T00:00:00.000+00:00",
    updatedAt: "2026-01-01T00:00:00.000+00:00",
  };
  return { ...base, ...overrides };
}

it("routes role task sessions to the dedicated rubric and shows the evidence card", async () => {
  const { extendedIpc, businessIpc } = await import("@/services/ipc");
  const pending = roleTask();
  (extendedIpc.training.get as ReturnType<typeof vi.fn>).mockResolvedValue(pending);
  (businessIpc.assets.evaluateRoleTask as ReturnType<typeof vi.fn>).mockResolvedValue({
    task: { ...pending, status: "completed", postScore: 78 },
    result: roleResult,
  });
  render(
    <MemoryRouter initialEntries={["/training-center?task=role-1"]}>
      <TrainingCenterPage />
    </MemoryRouter>,
  );
  await screen.findByText("留存从 32% 降到 24%。");
  expect(screen.getByText(/business\.roleTaskDedicatedRubric/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("business.answer"), {
    target: { value: "我先拆分渠道并做 cohort 对照。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "business.roleTaskSubmit" }));
  await waitFor(() =>
    expect(businessIpc.assets.evaluateRoleTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "role-1",
        answer: "我先拆分渠道并做 cohort 对照。",
        providerId: "fake",
      }),
    ),
  );
  await screen.findByText("缺少同期对照");
  expect(businessIpc.assets.evaluateRoleTask).toHaveBeenCalledTimes(1);
  expect(businessIpc.drafts.save).toHaveBeenCalledWith("training", "role-1",
    expect.objectContaining({answer: "我先拆分渠道并做 cohort 对照。"}), undefined);
  expect(extendedIpc.training.evaluate).not.toHaveBeenCalled();
});
