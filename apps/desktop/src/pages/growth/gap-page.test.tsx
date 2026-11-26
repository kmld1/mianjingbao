import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { GapPage } from "./gap-page";

const training = vi.hoisted(() => ({
  create: vi.fn(),
}));

const gap = vi.hoisted(() => ({
  runRoleGap: vi.fn(),
  runJdBreakdown: vi.fn(),
  roleGaps: vi.fn().mockResolvedValue([]),
  getRoleGap: vi.fn(),
  jdBreakdowns: vi.fn().mockResolvedValue([]),
  getJdBreakdown: vi.fn(),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  extendedIpc: { training },
  businessIpc: {
    gap,
    resumes: {
      list: vi.fn().mockResolvedValue([
        { id: "resume-1", title: "后端简历", isDefault: true, updatedAt: "", excerpt: "" },
      ]),
    },
    jobDescriptions: {
      list: vi.fn().mockResolvedValue([
        { id: "jd-1", company: "示例公司", position: "后端工程师", category: "tech", updatedAt: "", excerpt: "" },
      ]),
    },
    ai: {
      settings: async () => ({
        mode: "local_only",
        activeProvider: "fake",
        providers: [{ providerId: "fake", model: "fake-model" }],
      }),
    },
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

const roleGapRecord = {
  id: "gap-1",
  resumeId: "resume-1",
  jdId: "jd-1",
  resumeSha256: "a",
  jdSha256: "b",
  result: {
    matchedItems: ["匹配一", "匹配二", "匹配三"],
    obviousGaps: ["缺口一", "缺口二"],
    minorGaps: ["轻度一", "轻度二"],
    highRiskGaps: ["高风险"],
    top3SkillsToBuild: ["技能一", "技能二", "技能三"],
    top3ImpactWeaknesses: ["短板一", "短板二", "短板三"],
    mostLikelyFailPoint: "最可能被追问容量规划细节。",
    sprintReadiness: 55,
    gapScore: 62,
    nextStepPriority: ["优先一", "优先二", "优先三"],
  },
  sourceType: "ai_generated",
  confidence: "medium",
  lastVerifiedAt: null,
  providerId: "fake",
  modelId: "fake-model",
  promptVersion: "role-gap.v1",
  requestId: "req-1",
  sourceStatus: "valid",
  createdAt: "2026-01-01T00:00:00.000+00:00",
};

it("runs role gap analysis with the selected resume and JD", async () => {
  gap.runRoleGap.mockResolvedValue(roleGapRecord);
  render(
    <MemoryRouter>
      <GapPage />
    </MemoryRouter>,
  );
  await screen.findByText("business.gapRoleTitle");
  fireEvent.change(screen.getByLabelText("business.gapResume"), {
    target: { value: "resume-1" },
  });
  fireEvent.change(screen.getByLabelText("business.gapJd"), { target: { value: "jd-1" } });
  fireEvent.click(screen.getByRole("button", { name: "business.gapRun" }));
  await waitFor(() =>
    expect(gap.runRoleGap).toHaveBeenCalledWith(
      expect.objectContaining({ resumeId: "resume-1", jdId: "jd-1", providerId: "fake" }),
    ),
  );
  await screen.findByText("62 / 100");
  expect(screen.getByText("business.gapAiEstimateNote")).toBeInTheDocument();
  expect(screen.getByText("缺口一")).toBeInTheDocument();
  training.create.mockResolvedValue({ id: "task-gap-1" });
  fireEvent.click(screen.getAllByRole("button", { name: "business.gapTrain" })[0]);
  await waitFor(() =>
    expect(training.create).toHaveBeenCalledWith(
      expect.objectContaining({ skillKey: "role-gap", questionText: "优先一" }),
      roleGapRecord.id,
    ),
  );
});

it("runs JD breakdown from a library JD", async () => {
  gap.runJdBreakdown.mockResolvedValue({
    id: "jd-breakdown-1",
    jdId: "jd-1",
    jdSha256: "b",
    jdExcerpt: "负责订单服务",
    result: {
      positionName: "后端工程师",
      companyDirection: "电商",
      requiredSkills: ["Java", "MySQL", "Redis"],
      bonusSkills: ["Kafka", "K8s"],
      coreResponsibilities: ["订单开发", "性能优化", "排障"],
      interviewFocus: ["并发", "事务", "缓存"],
      mostValuedAbility: "高并发交易一致性。",
      potentialRisks: ["值班压力", "依赖多"],
      followUpDirections: ["幂等", "补偿", "监控"],
      questionCategories: ["系统设计", "数据库", "排障"],
    },
    sourceType: "ai_generated",
    confidence: "medium",
    lastVerifiedAt: null,
    providerId: "fake",
    modelId: "fake-model",
    promptVersion: "jd-breakdown.v1",
    requestId: "req-2",
    sourceStatus: "valid",
    createdAt: "2026-01-01T00:00:00.000+00:00",
  });
  render(
    <MemoryRouter>
      <GapPage />
    </MemoryRouter>,
  );
  await screen.findByText("business.jdBreakdownTitle");
  fireEvent.change(screen.getByLabelText("business.jdSource"), { target: { value: "jd-1" } });
  fireEvent.click(screen.getByRole("button", { name: "business.jdRun" }));
  await waitFor(() =>
    expect(gap.runJdBreakdown).toHaveBeenCalledWith(
      expect.objectContaining({ jdId: "jd-1", providerId: "fake" }),
    ),
  );
  await screen.findByText("后端工程师");
});
