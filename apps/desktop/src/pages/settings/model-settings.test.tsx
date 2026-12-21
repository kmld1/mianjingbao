import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ModelSettings } from "./model-settings";

const fixture = vi.hoisted(() => {
  const provider = {providerId:"openai-compatible", model:"fictional",baseUrl:"https://example.org/v1",
    enabled:true, networkScope:"cloud",cloudConsent:true};
  const preset = {id:provider.providerId, label:"Compatible", defaultModel:"", networkScope:"custom",baseUrl:""};
  return {
    provider, permissions:vi.fn().mockResolvedValue(["training"]), cancel:vi.fn().mockResolvedValue(true),
    api: {
      presets:vi.fn().mockResolvedValue([preset]),
      settings:vi.fn().mockResolvedValue({providers:[provider],activeProvider:provider.providerId,hasKeys:[],mode:"hybrid"}),
      setActive:vi.fn(), saveProvider:vi.fn(), test:vi.fn(), setKey:vi.fn(), clearKey:vi.fn(),
    },
  };
});
vi.mock("@/services/ipc", () => ({
  isTauri: () => true, businessIpc:{ai:fixture.api, analyses:{cancel:fixture.cancel}},
  coachIpc:{purposes:fixture.permissions},
}));
vi.mock("@/i18n", () => {
  const t = (key: string) => key;
  return {useI18n:() => ({t}),useOptionalI18n:() => ({t}),localizedError:(_:unknown,k:string) => k};
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("requires an explicit extra history grant and resets all grants on endpoint edits", async () => {
  render(<ModelSettings />);
  expect(await screen.findByLabelText("desktop.purposeTraining")).toBeChecked();
  expect(screen.getByLabelText("desktop.purposeHistory")).not.toBeChecked();
  fireEvent.click(screen.getByLabelText("desktop.purposeHistory"));
  expect(screen.getByRole("button",{name:"business.testConnection"})).toBeDisabled();
  fireEvent.click(screen.getByText("business.saveProvider"));
  await waitFor(() => expect(fixture.api.saveProvider).toHaveBeenCalledWith(fixture.provider,["training","history"]));
  await waitFor(() => expect(screen.getByRole("button",{name:"business.testConnection"})).toBeEnabled());
  fireEvent.change(screen.getByLabelText("business.baseUrl"), {target:{value:"https://example.com/api"}});
  expect(screen.getByLabelText("desktop.servicePermission")).not.toBeChecked();
  expect(screen.queryByLabelText("desktop.purposeTraining")).toBeNull();
  expect(screen.getByRole("button",{name:"business.testConnection"})).toBeDisabled();
  expect(screen.getByLabelText("business.apiKey")).toBeDisabled();
  fireEvent.click(screen.getByText("business.saveProvider"));
  await waitFor(() => expect(fixture.api.saveProvider).toHaveBeenLastCalledWith(
    {...fixture.provider, baseUrl:"https://example.com/api",cloudConsent:false},[]));
});

it("revokes the persisted endpoint, even after the form is edited", async () => {
  render(<ModelSettings />);
  fireEvent.change(await screen.findByLabelText("business.model"),{target:{value:"other"}});
  fireEvent.click(screen.getByText("desktop.revokeNow"));
  await waitFor(() => expect(fixture.api.saveProvider).toHaveBeenCalledWith(
    {...fixture.provider,enabled:false,cloudConsent:false},[]));
  expect(fixture.api.test).not.toHaveBeenCalled();
});

it("cancels the exact connection probe and never displays the endpoint response", async () => {
  let finish!: (text:string) => void;
  fixture.api.test.mockImplementationOnce(() => new Promise<string>((resolve) => {finish=resolve;}));
  render(<ModelSettings />);
  fireEvent.click(await screen.findByText("business.testConnection"));
  const cancel = await screen.findByText("common.cancel");
  const id = fixture.api.test.mock.calls[0][1];
  expect(id).toBeTruthy();
  fireEvent.click(cancel);
  expect(fixture.cancel).toHaveBeenCalledWith(id);
  finish("synthetic-private-response");
  await screen.findByText("desktop.testCancelled");
  expect(screen.queryByText("synthetic-private-response")).toBeNull();
});
