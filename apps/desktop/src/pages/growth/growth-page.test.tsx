import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GrowthPage } from "./growth-page";
import { MemoryRouter } from "react-router-dom";

const { training } = vi.hoisted(() => {
  const snapshots = [
    {
      id: "s2",
      period: "2026-02",
      overallScore: 60,
      dimensions: { comparability: { comparable: true } },
      evidenceCount: 2,
      createdAt: "2026-02-01T00:00:00.000+00:00",
    },
    {
      id: "s1",
      period: "2026-01",
      overallScore: 50,
      dimensions: { comparability: { comparable: true } },
      evidenceCount: 1,
      createdAt: "2026-01-01T00:00:00.000+00:00",
    },
  ];
  return {
    training: {
      skills: vi.fn().mockResolvedValue([]),
      snapshots: vi.fn().mockResolvedValue(snapshots),
      createSnapshot: vi.fn().mockResolvedValue(snapshots[0]),
      compareSnapshots: vi.fn().mockResolvedValue({
        comparable: true,
        reasons: [],
        deltas: [{ skillKey: "inventory", from: 50, to: 60, delta: 10 }],
      }),
    },
  };
});

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: {
    ai: { settings: async () => ({ mode: "local_only", providers: [] }) },
    career: {
      goals: vi.fn().mockResolvedValue([]),
      saveGoal: vi.fn(),
      archiveGoal: vi.fn(),
      dailySuggestion: vi.fn(),
    },
  },
  extendedIpc: {
    training,
    memory: { list: async () => [] },
    agent: { coach: vi.fn() },
  },
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {
    useI18n: () => ({ t }),
    useOptionalI18n: () => ({ t, locale: "zh-CN", setLocale: async () => {} }),
    localizedError: (_error: unknown, fallback: string) => fallback,
  };
});

it("compares the latest snapshots and shows deltas", async () => {
  render(<MemoryRouter><GrowthPage /></MemoryRouter>);
  await screen.findByRole("heading", { name: "business.snapshotTitle" });
  expect(screen.getByText("2026-02")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "business.snapshotCompare" }));
  await screen.findByText("inventory");
  expect(screen.getByText("10")).toBeInTheDocument();
  expect(training.compareSnapshots).toHaveBeenCalledWith("s1", "s2");

  fireEvent.click(screen.getByRole("button", { name: "business.snapshotCreate" }));
  await waitFor(() => expect(training.createSnapshot).toHaveBeenCalled());
});
