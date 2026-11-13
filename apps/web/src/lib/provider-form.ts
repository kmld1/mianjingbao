import {
  getProviderPreset,
  type NetworkScope,
  type ProviderGroup,
  type ProviderPreset,
  type ProviderType,
} from "@mianjingbao/ai/provider-catalog";

export interface ProviderDraft {
  id: string;
  group: ProviderGroup;
  presetId: string;
  type: ProviderType;
  name: string;
  networkScope?: NetworkScope;
  baseURL: string;
  model: string;
  proModel: string;
  apiKey: string;
  apiKeyMasked?: string | null;
}

export function createProviderDraft(group: ProviderGroup): ProviderDraft {
  return {
    id: "",
    group,
    presetId: "",
    type: "openai-compatible",
    name: "",
    networkScope: group === "local" ? "local" : undefined,
    baseURL: "",
    model: "",
    proModel: "",
    apiKey: "",
  };
}

export function draftFromStoredProvider(provider: {
  id: string;
  name?: string;
  type: ProviderType;
  networkScope?: NetworkScope;
  baseURL: string;
  model: string;
  proModel?: string;
  apiKeyMasked?: string | null;
}): ProviderDraft {
  const preset = getProviderPreset(provider.type);
  return {
    id: provider.id,
    group: preset.group,
    presetId: preset.type,
    type: provider.type,
    name: provider.name ?? "",
    // 旧配置缺少范围时按预设推断，但新保存必须使用接口返回的明确值。
    networkScope: provider.networkScope ?? preset.networkScope,
    baseURL: provider.baseURL,
    model: provider.model,
    proModel: provider.proModel ?? "",
    apiKey: "",
    apiKeyMasked: provider.apiKeyMasked,
  };
}

export function presetRegion(preset: ProviderPreset, regionId?: string): string {
  if (!regionId) return preset.baseURL;
  return preset.regions?.find((region) => region.id === regionId)?.baseURL ?? preset.baseURL;
}

export function providerOriginChanged(previous: string, next: string): boolean {
  let previousOrigin: string;
  try { previousOrigin = new URL(previous).origin; } catch { return false; }
  try { return previousOrigin !== new URL(next).origin; } catch { return true; }
}

export function changeProviderAddress(draft: ProviderDraft, baseURL: string): ProviderDraft {
  return { ...draft, baseURL, apiKey: providerOriginChanged(draft.baseURL, baseURL) ? "" : draft.apiKey };
}

export function applyPreset(
  draft: ProviderDraft,
  preset: ProviderPreset,
  {
    regionId,
    preserveAddressAndModel = false,
    name,
  }: { regionId?: string; preserveAddressAndModel?: boolean; name?: string } = {}
): ProviderDraft {
  const address = preserveAddressAndModel ? draft : changeProviderAddress(draft, presetRegion(preset, regionId));
  return {
    ...address,
    presetId: preset.type,
    type: preset.type,
    name: name ?? (draft.name.trim() || preset.name),
    // 自定义接口必须保留空 scope，强制用户自行选择；预设则使用官方范围。
    networkScope: preset.networkScope,
    model: preserveAddressAndModel ? draft.model : preset.model,
    proModel: preserveAddressAndModel ? draft.proModel : preset.proModel ?? "",
  };
}

/** 切换厂商时只有字段仍等于当前预设（未被手填改过）才直接覆盖。 */
export function hasCustomFields(draft: ProviderDraft, preset: ProviderPreset): boolean {
  const address = draft.baseURL.trim();
  return (Boolean(address) && address !== preset.baseURL && !preset.regions?.some((region) => region.baseURL === address))
    || (Boolean(draft.model.trim()) && draft.model.trim() !== preset.model)
    || (Boolean(draft.proModel.trim()) && draft.proModel.trim() !== (preset.proModel ?? ""));
}

export function firstEnabledLocalId(providers: readonly {
  id: string;
  networkScope?: NetworkScope;
  enabled?: boolean;
}[]): string | null {
  return providers.find((provider) => provider.networkScope === "local" && provider.enabled !== false)?.id ?? null;
}
