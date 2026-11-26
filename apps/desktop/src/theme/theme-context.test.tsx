import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ThemeProvider, useTheme } from "./theme-context";

const api = vi.hoisted(() => ({
  getTheme: vi.fn().mockResolvedValue({ mode: "system" }),
  setTheme: vi.fn().mockImplementation(async (mode: string) => ({ mode })),
  getAccent: vi.fn().mockResolvedValue({ accent: "ink" }),
  setAccent: vi.fn().mockImplementation(async (accent: string) => ({ accent })),
}));

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  ipc: api,
}));

function Probe() {
  const { accent, mode, setAccent, setMode } = useTheme();
  return (
    <div>
      <span data-testid="accent">{accent}</span>
      <span data-testid="mode">{mode}</span>
      <button type="button" onClick={() => void setAccent("amber")}>amber</button>
      <button type="button" onClick={() => void setMode("dark")}>dark</button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("persists accent and applies it to the document root", async () => {
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );
  await waitFor(() => expect(api.getAccent).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "amber" }));
  await waitFor(() => expect(api.setAccent).toHaveBeenCalledWith("amber"));
  await waitFor(() => expect(screen.getByTestId("accent").textContent).toBe("amber"));
  await waitFor(() => expect(document.documentElement.dataset.accent).toBe("amber"));

  fireEvent.click(screen.getByRole("button", { name: "dark" }));
  await waitFor(() => expect(api.setTheme).toHaveBeenCalledWith("dark"));
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
});