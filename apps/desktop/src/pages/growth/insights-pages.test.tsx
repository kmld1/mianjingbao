import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { type ActivityInsights, type ProgressInsights } from "@/services/ipc";
import { ActivityPage, ProgressPage } from "./insights-pages";

const { activityInsights, progressInsights } = vi.hoisted(() => ({
  activityInsights: vi.fn(),
  progressInsights: vi.fn(),
}));

vi.mock("@/services/ipc", () => ({ businessIpc: { assets: { activityInsights, progressInsights } } }));
vi.mock("@/i18n", () => ({
  useI18n: () => ({ locale: "en", t: (key: string) => key }),
  useOptionalI18n: () => ({ locale: "en", t: (key: string) => key, setLocale: async () => {} }),
  localizedError: (_error: unknown, fallback: string) => fallback,
}));

beforeEach(() => {
  activityInsights.mockReset();
  progressInsights.mockReset();
});

it("shows the observed and unknown return states, then refreshes the selected window", async () => {
  const report: ActivityInsights = {
    segment: "returning", firstRecordedDay: "2026-11-20", lastRecordedDay: "2026-11-21",
    activeDays: 2, reviews: 2, drills: 0, interviews: 0,
    returns: [{ day: 1, status: "observed" }, { day: 7, status: "insufficient" }],
    archivedSegments: [{ day: "2026-11-20", segment: "shared" }],
    archivedActivity: [{ day: "2026-11-15", eventType: "daily_checkin", count: 1 }],
    invalidArchiveRecords: 1,
  };
  activityInsights.mockResolvedValueOnce(report).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...report, archivedActivity: [] });
  render(<MemoryRouter><ActivityPage /></MemoryRouter>);
  expect(await screen.findByText("insights.observed")).toBeVisible();
  expect(screen.getByText("insights.insufficient")).toBeVisible();
  expect(screen.getByText("insights.eventLabel.daily_checkin")).toBeVisible();
  expect(screen.getByRole("link", { name: "insights.openArchive" })).toHaveAttribute("href", "/assets?view=legacy");
  fireEvent.change(screen.getByRole("combobox", { name: "insights.range" }), { target: { value: "30" } });
  expect(await screen.findByRole("alert")).toBeVisible();
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "insights.refresh" }));
  expect(await screen.findByText("insights.noEvents")).toBeVisible();
  expect(activityInsights.mock.calls).toEqual([[null, 0], [30, 0], [30, 0]]);
});

it("shows unknown usage beside measured zero and updates the usage page", async () => {
  const report: ProgressInsights = {
    achievements: [{ id: "first_review", progress: 1, target: 1, unlockedOn: "2026-11-20", archivedUnlock: null }],
    archivedUsage: [{ month: "2026-11", observedMin: 3, observedMax: 5 }],
    invalidArchiveRecords: 0,
    totalRecords: 51, pageSize: 50,
    usage: [{
      id: "call", taskType: "analysis", model: "fixture", providerId: "local",
      promptTokens: 0, completionTokens: null, totalTokens: null, estimatedCostCny: null,
      requestCount: 1, usageStatus: "partial", success: false, createdAt: "2026-11-21T00:00:00Z",
    }],
  };
  progressInsights.mockResolvedValue(report);
  render(<MemoryRouter><ProgressPage /></MemoryRouter>);
  const table = await screen.findByRole("table", { name: "insights.usage" });
  expect(within(table).getByText("0")).toBeVisible();
  expect(within(table).getAllByText("insights.unknown")).toHaveLength(3);
  expect(within(table).getByText("insights.requestFailed")).toBeVisible();
  expect(screen.getByText("3–5")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "insights.next" }));
  expect(await screen.findByText("2 / 2")).toBeVisible();
  expect(screen.getByRole("button", { name: "insights.next" })).toBeDisabled();
  expect(progressInsights).toHaveBeenLastCalledWith(null, 1);
});
