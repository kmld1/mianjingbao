import { describe, expect, test } from "vitest";
import { getProviderPreset } from "@mianjingbao/ai/provider-catalog";
import { applyPreset, changeProviderAddress, createProviderDraft, draftFromStoredProvider, firstEnabledLocalId, hasCustomFields } from "./provider-form";

describe("provider form defaults and preset switching", () => {
  test("a new cloud connection never inherits Ollama's address or model", () => {
    const draft = createProviderDraft("cloud");
    expect(draft.baseURL).toBe("");
    expect(draft.model).toBe("");
    expect(draft.networkScope).toBeUndefined();
  });

  test("choosing a cloud preset applies its official address, model and scope", () => {
    const draft = applyPreset(createProviderDraft("cloud"), getProviderPreset("deepseek"));
    expect(draft.baseURL).toBe("https://api.deepseek.com/v1");
    expect(draft.model).toBe("deepseek-flash");
    expect(draft.networkScope).toBe("cloud");
  });

  test("switching from Ollama to a custom endpoint clears the implicit local scope", () => {
    const ollama = applyPreset(createProviderDraft("local"), getProviderPreset("ollama"));
    expect(ollama.networkScope).toBe("local");
    expect(ollama.baseURL).toBe("http://127.0.0.1:11434/v1");

    const custom = applyPreset(ollama, getProviderPreset("openai-compatible"));
    expect(custom.networkScope).toBeUndefined();
    expect(custom.baseURL).toBe("");
  });

  test("manual address and model are detected before a preset overwrite", () => {
    const draft = { ...draftFromStoredProvider({
      id: "manual",
      type: "openai-compatible",
      networkScope: "cloud",
      baseURL: "https://private.example/v1",
      model: "my-model",
    }) };
    expect(hasCustomFields(draft, getProviderPreset("openai-compatible"))).toBe(true);

    const preserved = applyPreset(draft, getProviderPreset("deepseek"), { preserveAddressAndModel: true });
    expect(preserved.baseURL).toBe("https://private.example/v1");
    expect(preserved.model).toBe("my-model");
    expect(preserved.networkScope).toBe("cloud");
  });

  test("stored custom providers without a scope remain unselected for an explicit choice", () => {
    const draft = draftFromStoredProvider({
      id: "legacy-custom",
      type: "openai-compatible",
      baseURL: "https://legacy.example/v1",
      model: "legacy-model",
    });
    expect(draft.networkScope).toBeUndefined();
  });

  test("a key entered for one provider is never carried to a different preset origin", () => {
    const draft = { ...applyPreset(createProviderDraft("cloud"), getProviderPreset("deepseek")), apiKey: "fixture-key" };
    const switched = applyPreset(draft, getProviderPreset("gemini"));
    expect(switched.baseURL).toBe(getProviderPreset("gemini").baseURL);
    expect(switched.apiKey).toBe("");
  });

  test("a preset region selected by the user is recognized as a preset address", () => {
    const preset = getProviderPreset("qwen");
    const draft = applyPreset(createProviderDraft("cloud"), preset, { regionId: "intl" });
    expect(draft.baseURL).not.toBe(preset.baseURL);
    expect(hasCustomFields(draft, preset)).toBe(false);
  });

  test("editing the endpoint retains a typed key only while the origin stays the same", () => {
    const draft = { ...createProviderDraft("custom"), baseURL: "https://first.example/v1", apiKey: "fixture-key" };
    expect(changeProviderAddress(draft, "https://first.example/v2").apiKey).toBe("fixture-key");
    const emptied = changeProviderAddress(draft, "");
    expect(changeProviderAddress(emptied, "https://second.example/v1").apiKey).toBe("");
  });

  test("removing the current connection can only select an enabled local fallback", () => {
    const providers = [
      { id: "saved-cloud", networkScope: "cloud" as const },
      { id: "disabled-local", networkScope: "local" as const, enabled: false },
      { id: "available-local", networkScope: "local" as const },
    ];
    expect(firstEnabledLocalId(providers)).toBe("available-local");
    expect(firstEnabledLocalId(providers.slice(0, 2))).toBeNull();
  });
});
