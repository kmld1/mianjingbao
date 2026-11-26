import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MissionPage } from "./mission-page";

const state = vi.hoisted(() => {
  const mission = {
    id: "m1",
    date: "2026-11-26",
    title: "面试冲刺",
    summary: "先补证据",
    status: "active",
    completion: 0,
    meta: {},
    createdAt: "2026-11-26T00:00:00.000+00:00",
    updatedAt: "2026-11-26T00:00:00.000+00:00",
    steps: [
      {
        id: "s1",
        missionId: "m1",
        sort: 0,
        title: "练习项目介绍",
        description: "补充量化指标",
        kind: "training",
        taskId: "",
        status: "pending",
        meta: {},
        createdAt: "2026-11-26T00:00:00.000+00:00",
      },
    ],
  };
  const api = {
    today: vi.fn(async () => (state.todayVisible ? mission : null)),
    get: vi.fn(async () => mission),
    list: vi.fn(async () => (state.todayVisible ? [mission] : [])),
    suggest: vi.fn(async () => {
      state.todayVisible = true;
      return mission;
    }),
    setStep: vi.fn(async (_id: string, status: string) => {
      mission.steps[0].status = status;
      mission.completion = status === "done" ? 100 : 0;
      return mission;
    }),
    save: vi.fn(async (input: unknown) => ({ ...mission, ...(input as object) })),
  };
  return { mission, api, todayVisible: false };
});

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: { mission: state.api },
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
  state.todayVisible = false;
  state.mission.steps[0].status = "pending";
  state.mission.completion = 0;
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MissionPage />
    </QueryClientProvider>,
  );
}

it("generates a mission from local evidence when today is empty", async () => {
  renderPage();
  await screen.findByText("business.missionEmptyTitle");
  fireEvent.click(screen.getAllByRole("button", { name: "business.missionGenerate" })[0]);
  await screen.findByText("练习项目介绍");
  expect(state.api.suggest).toHaveBeenCalled();
  expect(screen.getByText("面试冲刺")).toBeInTheDocument();
});

it("marks a step done and refreshes completion", async () => {
  state.todayVisible = true;
  renderPage();
  await screen.findByText("练习项目介绍");
  fireEvent.click(screen.getByRole("button", { name: "business.missionMarkDone" }));
  await waitFor(() => expect(state.api.setStep).toHaveBeenCalledWith("s1", "done"));
  await screen.findByText("100%");
  expect(state.api.today).toHaveBeenCalled();
});

it("saves an edited mission with its steps", async () => {
  state.todayVisible = true;
  renderPage();
  await screen.findByText("练习项目介绍");
  fireEvent.click(screen.getByRole("button", { name: "business.missionEdit" }));
  const title = await screen.findByLabelText("business.missionTitle");
  fireEvent.change(title, { target: { value: "修订任务" } });
  fireEvent.click(screen.getByRole("button", { name: "business.missionSave" }));
  await waitFor(() =>
    expect(state.api.save).toHaveBeenCalledWith(
      expect.objectContaining({
        date: "2026-11-26",
        title: "修订任务",
        steps: [
          expect.objectContaining({
            id: "s1",
            title: "练习项目介绍",
            status: "pending",
          }),
        ],
      }),
    ),
  );
});