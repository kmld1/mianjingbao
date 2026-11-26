import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FeedbackSection } from "./feedback-section";

const feedback = vi.hoisted(() => ({
  list: vi.fn().mockResolvedValue([]),
  submit: vi.fn().mockResolvedValue({
    id: "feedback-1",
    understood: true,
    useful: true,
    comment: "合成反馈",
    status: "open",
    severity: "medium",
    sourcePage: "settings",
    createdAt: "2026-01-01T00:00:00.000+00:00",
  }),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  businessIpc: { feedback },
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

it("submits local feedback and shows the recent list", async () => {
  render(<FeedbackSection />);
  await screen.findByText("settings.feedbackEmpty");
  fireEvent.click(screen.getByLabelText("settings.feedbackUnderstood"));
  fireEvent.click(screen.getByLabelText("settings.feedbackUseful"));
  fireEvent.change(screen.getByLabelText("settings.feedbackComment"), {
    target: { value: "  合成反馈  " },
  });
  feedback.list.mockResolvedValueOnce([
    {
      id: "feedback-1",
      understood: true,
      useful: true,
      comment: "合成反馈",
      status: "open",
      severity: "medium",
      sourcePage: "settings",
      createdAt: "2026-01-01T00:00:00.000+00:00",
    },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "settings.feedbackSubmit" }));
  await waitFor(() =>
    expect(feedback.submit).toHaveBeenCalledWith({
      submissionId: expect.any(String),
      understood: true,
      useful: true,
      comment: "合成反馈",
      sourcePage: "settings",
    }),
  );
  expect(await screen.findByText("合成反馈")).toBeInTheDocument();
  expect(feedback.list).toHaveBeenCalled();
});
