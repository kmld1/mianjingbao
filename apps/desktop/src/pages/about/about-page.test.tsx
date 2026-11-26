import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AboutPage } from "./about-page";
import { SamplePage } from "./sample-page";

vi.mock("@/services/ipc", () => ({
  isTauri: () => true,
  IpcError: class IpcError extends Error {},
  ipc: {
    appInfo: async () => ({
      name: "面经宝",
      version: "0.1.0",
      tauriVersion: "2",
      platform: "windows",
      arch: "x86_64",
      contractVersion: "mjb-next/1",
    }),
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

it("states the local-first privacy and license boundaries", async () => {
  render(
    <MemoryRouter>
      <AboutPage />
    </MemoryRouter>,
  );
  expect(screen.getByText("about.privacy_local_title")).toBeInTheDocument();
  expect(screen.getByText("about.privacy_telemetry_body")).toBeInTheDocument();
  expect(screen.getByText("MIT · Copyright (c) 2026 kmld1")).toBeInTheDocument();
  expect(await screen.findByText("0.1.0")).toBeInTheDocument();
});

it("labels every offline sample as synthetic and non-persistent", () => {
  render(
    <MemoryRouter>
      <SamplePage />
    </MemoryRouter>,
  );
  expect(screen.getByText("sample.banner")).toBeInTheDocument();
  expect(screen.getByText("sample.scoreNote")).toBeInTheDocument();
  expect(screen.getByText("sample.company")).toBeInTheDocument();
});