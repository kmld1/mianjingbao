import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AssetsPage } from "./assets-page";

const assets = vi.hoisted(() => ({
  sprints: vi.fn().mockResolvedValue([]),
  saveSprint: vi.fn().mockResolvedValue({}),
  outcomes: vi.fn().mockResolvedValue([]),
  saveOutcome: vi.fn(),
  debriefs: vi.fn().mockResolvedValue([]),
  activeEvidence: vi.fn().mockResolvedValue([]),
  saveDebrief: vi.fn(),
  proposeDebriefMemory: vi.fn(),
  roleTasks: vi.fn().mockResolvedValue([]),
  startRoleTask: vi.fn(),
  getRoleTask: vi.fn(),
  deleteRoleTask: vi.fn().mockResolvedValue(undefined),
  roleTaskResults: vi.fn().mockResolvedValue([]),
  evaluateRoleTask: vi.fn(),
  companies: vi.fn().mockResolvedValue([]),
  saveCompany: vi.fn(),
  stories: vi.fn().mockResolvedValue([]),
  saveStory: vi.fn(),
  deleteStory: vi.fn(),
  computeReadiness: vi.fn(),
  readinessSnapshots: vi.fn().mockResolvedValue([]),
  localImports: vi.fn().mockResolvedValue([]),
  importLocal: vi.fn(),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: {
    assets,
    ai: { settings: async () => ({ mode: "local_only", activeProvider: "", providers: [] }) },
  },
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
  vi.clearAllMocks();
});

it("creates a sprint plan and switches to the STAR story tab", async () => {
  render(<MemoryRouter><AssetsPage /></MemoryRouter>);
  await screen.findByText("business.sprintEmpty");
  fireEvent.change(screen.getByLabelText("business.company"), {
    target: { value: "示例公司" },
  });
  fireEvent.change(screen.getByLabelText("business.position"), {
    target: { value: "后端工程师" },
  });
  fireEvent.change(screen.getByLabelText("business.sprintSummary"), {
    target: { value: "三天冲刺" },
  });
  fireEvent.click(screen.getByRole("button", { name: "business.assetCreate" }));
  await waitFor(() =>
    expect(assets.saveSprint).toHaveBeenCalledWith(
      expect.objectContaining({
        company: "示例公司",
        role: "后端工程师",
        summary: "三天冲刺",
        status: "draft",
      }),
    ),
  );

  fireEvent.click(screen.getByRole("button", { name: "business.assetTabStory" }));
  await screen.findByText("business.storyEmpty");
  expect(screen.getByLabelText("business.storyName")).toBeInTheDocument();
});
const roleResult = {
  id: "result-1",
  roleTaskId: "seed_role_task_1",
  roleTaskTitle: "新用户次日留存下降分析",
  roleKey: "product_manager",
  trainingTaskId: "training-1",
  totalScore: 78,
  dimensions: [
    { dimension: "problemUnderstanding", score: 80, evidence: "拆分清晰", deduction: "缺少对照", improvement: "补对照" },
  ],
  biggestConcern: "缺少同期对照",
  concernSource: "验证步骤不完整",
  riskySnippets: [],
  correctionAdvice: "补充对照后再下结论",
  evidenceCard: {
    role: "产品经理",
    scenario: "留存下降",
    highlights: ["按渠道拆分"],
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

it("shows built-in role tasks with detail, history and deletion", async () => {
  assets.roleTasks.mockResolvedValue([
    {
      id: "seed_role_task_1",
      roleKey: "product_manager",
      taskType: "business_analysis",
      title: "新用户次日留存下降分析",
      difficulty: "medium",
      detail: {
        titleZh: "新用户次日留存下降分析",
        titleEn: "Retention Drop",
        scenarioZh: "留存从 32% 降到 24%。",
        scenarioEn: "Retention dropped.",
        businessGoalZh: "定位原因",
        knownInfoZh: "渠道未变",
        constraintsZh: "两周内见效",
        outputReqZh: "给出方案",
        scoreDimensions: ["问题理解", "结构化思维"],
      },
      legacySource: "builtin:role_task_seeds",
      builtin: true,
      createdAt: "2026-01-01T00:00:00.000+00:00",
      updatedAt: "2026-01-01T00:00:00.000+00:00",
    },
  ]);
  assets.roleTaskResults.mockResolvedValue([roleResult]);
  render(<MemoryRouter><AssetsPage /></MemoryRouter>);
  await screen.findByText("business.sprintEmpty");
  fireEvent.click(screen.getByRole("button", { name: "business.assetTabRoleTask" }));
  await screen.findByText("新用户次日留存下降分析");
  expect(screen.getByText(/留存从 32% 降到 24%/)).toBeInTheDocument();
  expect(screen.getByText(/business\.roleTaskBuiltin/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "business.roleTaskHistory" }));
  await screen.findByText(/78 \/ 100/);
  expect(assets.roleTaskResults).toHaveBeenCalledWith("seed_role_task_1", 50);

  fireEvent.click(screen.getByRole("button", { name: "business.roleTaskDelete" }));
  fireEvent.click(await screen.findByRole("button", { name: "business.delete" }));
  await waitFor(() => expect(assets.deleteRoleTask).toHaveBeenCalledWith("seed_role_task_1"));
});
