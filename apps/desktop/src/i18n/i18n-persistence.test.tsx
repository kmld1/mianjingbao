import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider, useI18n } from "./index";

const api = vi.hoisted(() => ({
  getLocale: vi.fn().mockResolvedValue({ locale: "en" }),
  setLocale: vi.fn().mockImplementation(async (locale: string) => ({ locale })),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  ipc: api,
}));

function Probe() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="nav">{t("nav.workbench")}</span>
      <button type="button" onClick={() => void setLocale("zh-CN")}>zh</button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("loads the persisted locale and writes language changes back", async () => {
  render(
    <I18nProvider>
      <Probe />
    </I18nProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("locale").textContent).toBe("en"));
  expect(screen.getByTestId("nav").textContent).toBe("Workbench");
  fireEvent.click(screen.getByRole("button", { name: "zh" }));
  await waitFor(() => expect(api.setLocale).toHaveBeenCalledWith("zh-CN"));
  await waitFor(() => expect(screen.getByTestId("locale").textContent).toBe("zh-CN"));
  expect(screen.getByTestId("nav").textContent).toBe("工作台");
});