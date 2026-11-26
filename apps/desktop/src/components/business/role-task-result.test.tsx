import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider, useI18n } from "@/i18n";
import { RoleTaskResultView } from "./role-task-result";
import type { RoleTaskResult } from "@/services/ipc";

const api = vi.hoisted(() => ({
  getLocale: vi.fn().mockResolvedValue({ locale: "en" }),
  setLocale: vi.fn().mockImplementation(async (locale: string) => ({ locale })),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  ipc: api,
}));

const result: RoleTaskResult = {
  id: "result-1",
  roleTaskId: "seed_role_task_1",
  roleTaskTitle: "Retention drop analysis",
  roleKey: "product_manager",
  trainingTaskId: "task-1",
  totalScore: 78,
  dimensions: [
    {
      dimension: "problemUnderstanding",
      score: 80,
      evidence: "Splits retention by channel.",
      deduction: "Missing a control group.",
      improvement: "Add a matched cohort.",
    },
  ],
  biggestConcern: "Missing a control group.",
  concernSource: "Validation steps are incomplete.",
  riskySnippets: [],
  correctionAdvice: "Add a control group before concluding.",
  evidenceCard: {
    role: "Product manager",
    scenario: "Retention drop",
    highlights: ["Split by channel"],
    starStory: "Completed the attribution within two weeks.",
    missingEvidence: ["Control group"],
    resumeLine: "Led retention attribution.",
    reverseQuestionPrep: "Prepare the data-source explanation.",
    nextTrainingAdvice: "Add a full experiment design.",
  },
  improvementPlan: ["Add a control group"],
  nextTrainingTasks: ["Complete a follow-up drill"],
  confidenceNote: "Add facts where evidence is missing.",
  followUpAnswers: [],
  providerId: "fake",
  modelId: "fake-model",
  rubricKey: "role_task.core.v1",
  rubricVersion: "1",
  requestId: "req-1",
  createdAt: "2026-01-01T00:00:00.000+00:00",
};

function LocaleSwitch() {
  const { setLocale } = useI18n();
  return <button type="button" onClick={() => void setLocale("zh-CN")}>zh</button>;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("renders the role evaluation in English and switches to Chinese", async () => {
  render(
    <I18nProvider>
      <RoleTaskResultView result={result} />
      <LocaleSwitch />
    </I18nProvider>,
  );
  await screen.findByText("Biggest concern");
  expect(screen.getByText("Evidence card")).toBeInTheDocument();
  expect(screen.getByText("Missing evidence")).toBeInTheDocument();
  expect(screen.getByRole("article", { name: "Role task evaluation" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "zh" }));
  await waitFor(() => expect(screen.getByText("最大风险")).toBeInTheDocument());
  expect(screen.getByText("证据卡")).toBeInTheDocument();
});