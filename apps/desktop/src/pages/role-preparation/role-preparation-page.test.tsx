import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { draftRegistry } from "@/app/draft-registry";
import { RolePreparationPage } from "./role-preparation-page";

const drafts = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue(null),
  save: vi.fn().mockResolvedValue({ version: 1 }),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  businessIpc: {
    drafts,
    resumes: { list: async () => [] },
    jobDescriptions: { list: async () => [] },
    cases: { list: async () => [] },
    analyses: { list: async () => [] },
    ai: { settings: async () => ({ providers: [] }) },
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

afterEach(cleanup);

it("opens the preparation case lifecycle tab", async () => {
  render(<MemoryRouter><RolePreparationPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "business.tabCases" }));
  expect(await screen.findByText("business.emptyCases")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("button", { name: "business.newCase" })[0]);
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByLabelText("business.company")).toBeInTheDocument();
  expect(within(dialog).getByLabelText("business.caseStage")).toBeInTheDocument();
});

it("flushes a changed resume immediately through the workspace before the debounce", async () => {
  render(<MemoryRouter><RolePreparationPage /></MemoryRouter>);
  const buttons = await screen.findAllByRole("button", { name: "business.newResume" });
  fireEvent.click(buttons[0]);
  const editor = await screen.findByRole("dialog");
  expect(drafts.get).toHaveBeenCalledWith("resume", "new");
  fireEvent.change(within(editor).getByRole("textbox", { name: "business.title" }), {
    target: { value: "Draft before close" },
  });
  expect(drafts.save).not.toHaveBeenCalled();
  await act(async () => {
    expect(await draftRegistry.flush("section:analysis")).toEqual({ status: "saved" });
    expect(await draftRegistry.flush("section:preparation")).toEqual({ status: "clean" });
    expect(draftRegistry.has("section:preparation")).toBe(true);
  });
  expect(drafts.save).toHaveBeenCalledWith(
    "resume", "new", expect.objectContaining({ title: "Draft before close" }), undefined,
  );
});
