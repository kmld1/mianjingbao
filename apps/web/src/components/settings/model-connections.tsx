"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, Pencil, Plus, RefreshCcw, Server, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  getProviderPreset,
  isLocalNetworkURL,
  PROVIDER_PRESETS,
  type NetworkScope,
  type ProviderGroup,
  type ProviderPreset,
  type ProviderType,
} from "@mianjingbao/ai/provider-catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { applyPreset, changeProviderAddress, createProviderDraft, draftFromStoredProvider, firstEnabledLocalId, hasCustomFields, presetRegion, providerOriginChanged, type ProviderDraft } from "@/lib/provider-form";

interface ProviderInfo {
  id: string;
  name?: string;
  type: ProviderType;
  networkScope?: NetworkScope;
  baseURL: string;
  model: string;
  proModel?: string;
  apiKeyMasked?: string | null;
  enabled?: boolean;
  apiKey?: string;
}

interface PolicyInfo {
  mode: "local_only" | "hybrid";
  activeProviderId?: string | null;
  fallback?: string[];
}

interface RuntimeInfo {
  policyMode: "local_only" | "hybrid";
  effectiveProviderId: string | null;
  effectiveProviderName: string | null;
  effectiveModel: string | null;
  cloudAllowed: boolean;
}

type TestState =
  | { status: "testing" }
  | { status: "ok"; model: string; latencyMs: number }
  | { status: "error"; code?: string; message: string };

type PendingConsent = { providerId: string; action: "activate" | "test" };

export function ModelConnections() {
  const t = useTranslations("settings");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [policy, setPolicy] = useState<PolicyInfo>({ mode: "local_only", fallback: [] });
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [providersKind, setProvidersKind] = useState<"ok" | "not_configured" | "auth_required" | "error" | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<ProviderDraft | null>(null);
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null);
  const [pendingPreset, setPendingPreset] = useState<ProviderPreset | null>(null);
  const [pendingConsent, setPendingConsent] = useState<PendingConsent | null>(null);
  const [testStates, setTestStates] = useState<Record<string, TestState>>({});
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelListError, setModelListError] = useState("");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [editorError, setEditorError] = useState("");
  const [keyNeedsReentry, setKeyNeedsReentry] = useState(false);
  const modelRequest = useRef<AbortController | null>(null);
  const testRequests = useRef(new Map<string, AbortController>());
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const consentHeading = useRef<HTMLHeadingElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/setup/providers", { credentials: "include", cache: "no-store", signal });
      const json = await res.json().catch(() => null);
      if (signal?.aborted) return;
      if (res.status === 401 || res.status === 403) {
        setProvidersKind("auth_required");
        return;
      }
      if (!json?.success || !json?.data) {
        setProvidersKind("error");
        return;
      }
      setProvidersKind(Array.isArray(json.data.providers) && json.data.providers.length > 0 ? "ok" : "not_configured");
      setProviders(Array.isArray(json.data.providers)
        ? json.data.providers.map((provider: ProviderInfo) => ({
            ...provider,
            // 旧配置缺少范围时按预设推断；未知自定义默认云端，必须先手动确认才能当成本地。
            networkScope: provider.networkScope ?? getProviderPreset(provider.type).networkScope ?? "cloud",
          }))
        : []);
      setPolicy({
        mode: json.data.policy?.mode === "hybrid" ? "hybrid" : "local_only",
        activeProviderId: json.data.policy?.activeProviderId ?? null,
        fallback: Array.isArray(json.data.policy?.fallback) ? json.data.policy.fallback : [],
      });
      setRuntime(json.data.runtime ?? null);
    } catch {
      if (!signal?.aborted) setProvidersKind("error");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const requests = testRequests.current;
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return load(controller.signal);
    });
    return () => {
      controller.abort();
      modelRequest.current?.abort();
      modelRequest.current = null;
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [load]);

  const editorOpen = editing !== null;
  useEffect(() => { if (editorOpen) editorHeading.current?.focus(); }, [editorOpen]);
  useEffect(() => { if (pendingConsent) consentHeading.current?.focus(); }, [pendingConsent]);

  const saveProviders = async (
    nextProviders: ProviderInfo[],
    nextPolicy: PolicyInfo,
    confirmCloud = false
  ): Promise<boolean> => {
    setSaving(true);
    try {
      const response = await fetch("/api/setup/providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...(confirmCloud ? { confirmCloud: true } : {}),
          providers: nextProviders.map((provider) => ({
            id: provider.id,
            name: provider.name,
            type: provider.type,
            networkScope: provider.networkScope,
            baseURL: provider.baseURL,
            model: provider.model,
            enabled: provider.enabled,
            ...(provider.proModel ? { proModel: provider.proModel } : {}),
            ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
          })),
          policy: {
            mode: nextPolicy.mode,
            activeProviderId: nextPolicy.activeProviderId ?? null,
            // 界面不提供隐式回退；失败时绝不偷偷改发到另一家厂商。
            fallback: [],
          },
        }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.success) {
        const message = typeof json?.error === "string" ? json.error : t("saveFailed");
        toast.error(message);
        return false;
      }
      await load();
      return true;
    } catch {
      toast.error(t("saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const resetModelList = () => {
    modelRequest.current?.abort();
    modelRequest.current = null;
    setFetchingModels(false);
    setModelOptions([]);
    setModelListError("");
  };

  const updateConnection = (next: ProviderDraft) => {
    if (editing?.apiKey && !next.apiKey && providerOriginChanged(editing.baseURL, next.baseURL)) setKeyNeedsReentry(true);
    resetModelList();
    setEditing(next);
  };

  const clearProviderTest = (id: string) => {
    testRequests.current.get(id)?.abort();
    testRequests.current.delete(id);
    setTestStates((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  };

  const startAdd = (group: ProviderGroup) => {
    editorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    updateConnection(createProviderDraft(group));
    setEditingOriginalId(null);
    setPendingPreset(null);
    setEditorError("");
    setKeyNeedsReentry(false);
    if (editorOpen) editorHeading.current?.focus();
  };

  const startEdit = (provider: ProviderInfo) => {
    editorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    updateConnection(draftFromStoredProvider(provider));
    setEditingOriginalId(provider.id);
    setPendingPreset(null);
    setEditorError("");
    setKeyNeedsReentry(false);
    if (editorOpen) editorHeading.current?.focus();
    clearProviderTest(provider.id);
  };

  const closeEditor = () => {
    resetModelList();
    setEditing(null);
    setEditingOriginalId(null);
    setPendingPreset(null);
    setEditorError("");
    editorTrigger.current?.focus();
    editorTrigger.current = null;
  };

  const currentPreset = editing?.presetId ? getProviderPreset(editing.type) : null;
  const originalProvider = editingOriginalId ? providers.find((provider) => provider.id === editingOriginalId) : undefined;
  const editingNewOrigin = Boolean(editing && originalProvider && providerOriginChanged(originalProvider.baseURL, editing.baseURL));

  const choosePreset = (preset: ProviderPreset, force = false) => {
    if (!editing) return;
    const hasManualFields = currentPreset
      ? hasCustomFields(editing, currentPreset)
      : Boolean(editing.baseURL.trim() || editing.model.trim() || editing.proModel.trim());
    if (!force && hasManualFields) {
      setPendingPreset(preset);
      return;
    }
    const previousLabel = currentPreset ? t(currentPreset.nameKey) : "";
    const nextLabel = t(preset.nameKey);
    const replaceName = !editing.name.trim() || editing.name === previousLabel;
    updateConnection(applyPreset(editing, preset, { name: replaceName ? nextLabel : editing.name }));
    setPendingPreset(null);
    setEditorError("");
  };

  const chooseRegion = (preset: ProviderPreset, regionId: string) => {
    if (!editing) return;
    updateConnection(changeProviderAddress(editing, presetRegion(preset, regionId)));
  };

  const saveDraft = async () => {
    if (!editing || saving) return;
    const preset = getProviderPreset(editing.type);
    if (editing.group !== "custom" && !editing.presetId) {
      setEditorError(t("chooseProviderFirst"));
      return;
    }
    const baseURL = editing.baseURL.trim();
    const model = editing.model.trim();
    if (!baseURL || !model) {
      setEditorError(t("baseURLAndModelRequired"));
      return;
    }
    if (!editing.networkScope) {
      setEditorError(t("networkScopeRequired"));
      return;
    }
    if (editing.networkScope === "local" && !isLocalNetworkURL(baseURL)) {
      setEditorError(t("scopeLocalPublic"));
      return;
    }
    const id = editing.id || `provider-${crypto.randomUUID()}`;
    const nextProvider: ProviderInfo = {
      id,
      name: editing.name.trim() || t(preset.nameKey),
      type: editing.type,
      networkScope: editing.networkScope,
      baseURL,
      model,
      enabled: originalProvider?.enabled,
      ...(editing.proModel.trim() ? { proModel: editing.proModel.trim() } : {}),
      ...(editing.apiKey ? { apiKey: editing.apiKey } : {}),
    };
    const index = providers.findIndex((provider) => provider.id === editingOriginalId);
    const nextProviders = [...providers];
    if (index >= 0) nextProviders[index] = nextProvider;
    else nextProviders.push(nextProvider);

    const nextPolicy = { ...policy };
    const needsNewCloudActivation = editing.networkScope === "cloud" && nextPolicy.activeProviderId === id
      && (editingNewOrigin || originalProvider?.networkScope !== "cloud");
    if (needsNewCloudActivation) nextPolicy.activeProviderId = firstEnabledLocalId(nextProviders);
    if (editing.networkScope === "local" && nextProvider.enabled !== false && !nextPolicy.activeProviderId) nextPolicy.activeProviderId = id;
    const cloudPending = editing.networkScope === "cloud" && (policy.mode === "local_only" || needsNewCloudActivation);
    const ok = await saveProviders(nextProviders, nextPolicy);
    if (ok) {
      clearProviderTest(id);
      closeEditor();
      if (needsNewCloudActivation && policy.mode === "hybrid") toast.warning(t("cloudProviderSavedForActivation"));
      else if (cloudPending) toast.warning(t("cloudProviderSavedPending"));
      else toast.success(t("saved"));
    }
  };

  const activate = async (provider: ProviderInfo, confirmCloud = false): Promise<boolean> => {
    const nextProviders = provider.enabled === false
      ? providers.map((item) => item.id === provider.id ? { ...item, enabled: true } : item)
      : providers;
    const ok = await saveProviders(nextProviders, {
      ...policy,
      activeProviderId: provider.id,
      ...(confirmCloud ? { mode: "hybrid" as const } : {}),
    }, confirmCloud);
    if (ok) toast.success(t("activeChanged", { name: provider.name || provider.id }));
    return ok;
  };

  const requestActivate = (provider: ProviderInfo) => {
    if (provider.networkScope === "cloud") {
      setPendingConsent({ providerId: provider.id, action: "activate" });
      return;
    }
    void activate(provider);
  };

  const testProvider = async (providerId: string) => {
    testRequests.current.get(providerId)?.abort();
    const controller = new AbortController();
    testRequests.current.set(providerId, controller);
    setTestStates((previous) => ({ ...previous, [providerId]: { status: "testing" } }));
    try {
      const res = await fetch("/api/setup/test-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify({ id: providerId }),
      });
      const json = await res.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (res.ok && json?.success) {
        setTestStates((previous) => ({
          ...previous,
          [providerId]: { status: "ok", model: json.data.model, latencyMs: json.data.latencyMs },
        }));
      } else {
        setTestStates((previous) => ({
          ...previous,
          [providerId]: {
            status: "error",
            code: json?.errorCode,
            message: friendlyError(t, json?.errorCode, json?.error),
          },
        }));
      }
    } catch {
      if (!controller.signal.aborted) {
        setTestStates((previous) => ({ ...previous, [providerId]: { status: "error", message: t("connectionFailed") } }));
      }
    } finally {
      if (testRequests.current.get(providerId) === controller) testRequests.current.delete(providerId);
    }
  };

  const requestTest = (provider: ProviderInfo) => {
    if (provider.networkScope === "cloud" && policy.mode !== "hybrid") {
      setPendingConsent({ providerId: provider.id, action: "test" });
      return;
    }
    void testProvider(provider.id);
  };

  const confirmConsent = async () => {
    if (!pendingConsent || saving) return;
    const provider = providers.find((item) => item.id === pendingConsent.providerId);
    if (!provider) {
      setPendingConsent(null);
      return;
    }
    const action = pendingConsent.action;
    let ok = false;
    if (action === "activate") {
      ok = await activate(provider, true);
    } else {
      ok = await saveProviders(providers, {
        ...policy,
        mode: "hybrid",
        activeProviderId: policy.activeProviderId ?? null,
      }, true);
      if (ok) toast.success(t("cloudAuthorized"));
    }
    if (ok) {
      setPendingConsent(null);
      if (action === "test") await testProvider(provider.id);
    }
  };

  const revokeCloud = async () => {
    const activeLocal = providers.find((provider) => provider.id === policy.activeProviderId && provider.networkScope === "local" && provider.enabled !== false);
    const ok = await saveProviders(providers, {
      mode: "local_only",
      activeProviderId: activeLocal?.id ?? firstEnabledLocalId(providers),
      fallback: [],
    });
    if (ok) toast.success(t("cloudRevoked"));
  };

  const removeProvider = async (provider: ProviderInfo) => {
    const nextProviders = providers.filter((item) => item.id !== provider.id);
    const ok = await saveProviders(nextProviders, {
      ...policy,
      activeProviderId: policy.activeProviderId === provider.id ? firstEnabledLocalId(nextProviders) : policy.activeProviderId,
      fallback: (policy.fallback ?? []).filter((id) => id !== provider.id),
    });
    if (ok) {
      clearProviderTest(provider.id);
      setRemovingId(null);
      toast.success(t("providerRemoved"));
    }
  };

  const fetchModels = async () => {
    if (!editing) return;
    if (!editing.type || !editing.baseURL.trim()) {
      setModelListError(t("baseURLRequiredForModels"));
      return;
    }
    if (!editing.networkScope) {
      setModelListError(t("networkScopeRequired"));
      return;
    }
    if (editing.networkScope === "cloud" && policy.mode !== "hybrid") {
      setModelListError(t("authorizeCloudForModels"));
      return;
    }
    modelRequest.current?.abort();
    const controller = new AbortController();
    modelRequest.current = controller;
    setFetchingModels(true);
    setModelOptions([]);
    setModelListError("");
    try {
      const stored = originalProvider;
      const canUseStored = stored
        && stored.type === editing.type
        && stored.baseURL === editing.baseURL.trim()
        && stored.networkScope === editing.networkScope
        && !editing.apiKey;
      const body = canUseStored
        ? { id: stored.id }
        : {
            type: editing.type,
            networkScope: editing.networkScope,
            baseURL: editing.baseURL.trim(),
            ...(editing.apiKey ? { apiKey: editing.apiKey } : {}),
          };
      const res = await fetch("/api/setup/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!res.ok || !json?.success) {
        setModelListError(friendlyError(t, json?.errorCode, json?.error) || t("modelListFailedManual"));
        return;
      }
      const models: string[] = Array.isArray(json.data.models) ? json.data.models : [];
      setModelOptions(models);
      if (models.length === 0) setModelListError(t("modelListEmptyManual"));
    } catch {
      if (!controller.signal.aborted) setModelListError(t("modelListFailedManual"));
    } finally {
      if (modelRequest.current === controller) {
        modelRequest.current = null;
        setFetchingModels(false);
      }
    }
  };

  const grouped = useMemo(() => ({
    cloud: providers.filter((provider) => getProviderPreset(provider.type).group === "cloud"),
    local: providers.filter((provider) => getProviderPreset(provider.type).group === "local"),
    custom: providers.filter((provider) => getProviderPreset(provider.type).group === "custom"),
  }), [providers]);

  const activeProvider = runtime?.effectiveProviderId
    ? providers.find((provider) => provider.id === runtime.effectiveProviderId)
    : null;
  const effectiveName = activeProvider?.name || runtime?.effectiveProviderName;
  const effectiveModel = runtime?.effectiveModel ?? activeProvider?.model;
  const pendingProvider = pendingConsent
    ? providers.find((provider) => provider.id === pendingConsent.providerId) ?? null
    : null;

  if (loading) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("loading")}</div>;
  }

  if (providersKind === "auth_required") {
    return <p className="text-sm text-muted-foreground">{t("aiAuthRequired")}</p>;
  }
  if (providersKind === "error") {
    return <div className="space-y-3 py-3 text-sm text-muted-foreground"><p>{t("aiLoadFailed")}</p><Button size="sm" variant="outline" onClick={() => void load()}>{t("retry")}</Button></div>;
  }

  return (
    <div className="space-y-5">
      <div className="border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t("currentModel")}</p>
            <p className="mt-1 text-sm font-medium">
              {effectiveName && effectiveModel ? `${effectiveName} · ${effectiveModel}` : t("noActiveModel")}
            </p>
            <p className="mt-1 max-w-3xl break-words text-xs leading-5 text-muted-foreground">
              {activeProvider?.networkScope === "cloud"
                ? t("currentCloudHint", { name: effectiveName ?? "", baseURL: activeProvider.baseURL })
                : activeProvider
                  ? t("currentLocalHint")
                  : t("noActiveModelHint")}
            </p>
          </div>
          <span className="text-xs font-medium text-muted-foreground">
            {policy.mode === "hybrid" ? t("networkAuthorizedCloud") : t("networkAuthorizedLocal")}
          </span>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium">{t("cloudAccess")}</p>
          {policy.mode === "hybrid" ? (
            <Button size="sm" variant="outline" onClick={() => void revokeCloud()} disabled={saving}>{t("revokeCloud")}</Button>
          ) : (
            <span className="text-xs text-muted-foreground">{t("cloudOffHint")}</span>
          )}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{policy.mode === "hybrid" ? t("cloudOnHint") : t("cloudConsentShort")}</p>
      </div>

      {pendingConsent && pendingProvider && (
        <div className="workspace-note text-sm">
          <h3 ref={consentHeading} tabIndex={-1} className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" />{t(pendingConsent.action === "test" ? "cloudTestConsentTitle" : "cloudConsentTitle")}</h3>
          <p className="mt-2 leading-6 text-muted-foreground">
            {t(pendingConsent.action === "test" ? "cloudTestConsentBody" : "cloudConsentBody", { name: pendingProvider.name || getProviderPreset(pendingProvider.type).name, baseURL: pendingProvider.baseURL })}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void confirmConsent()} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              {pendingConsent.action === "test" ? t("confirmAndTest") : t("confirmAndEnable")}
            </Button>
            <Button size="sm" variant="outline" disabled={saving} onClick={() => setPendingConsent(null)}>{t("cancel")}</Button>
          </div>
        </div>
      )}

      {(["cloud", "local", "custom"] as const).map((group) => (
        <ProviderGroupSection
          key={group}
          group={group}
          providers={grouped[group]}
          policy={policy}
          runtime={runtime}
          testStates={testStates}
          removingId={removingId}
          saving={saving}
          onAdd={() => startAdd(group)}
          onEdit={startEdit}
          onActivate={requestActivate}
          onTest={requestTest}
          onRemove={(provider) => setRemovingId(provider.id)}
          onConfirmRemove={(provider) => void removeProvider(provider)}
          onCancelRemove={() => setRemovingId(null)}
        />
      ))}

      {editing && (
        <form aria-labelledby="provider-editor-title" className="space-y-4 border-t border-border pt-6" onSubmit={(event) => { event.preventDefault(); void saveDraft(); }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 id="provider-editor-title" ref={editorHeading} tabIndex={-1} className="text-sm font-medium">{editing.id ? t("editProvider") : t("addProviderTitle")}</h3>
              <p className="mt-1 text-xs text-muted-foreground">{t("editorHint")}</p>
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={closeEditor} disabled={saving}>{t("cancel")}</Button>
          </div>

          <fieldset disabled={saving} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            {editing.group !== "custom" ? (
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-xs text-muted-foreground" htmlFor="provider-preset">{t("providerType")}</label>
                <select
                  id="provider-preset"
                  className="min-h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                  value={editing.presetId}
                  onChange={(event) => {
                    const preset = PROVIDER_PRESETS.find((item) => item.id === event.target.value);
                    if (preset) choosePreset(preset);
                  }}
                >
                  <option value="">{t("chooseProviderPlaceholder")}</option>
                  {PROVIDER_PRESETS.filter((preset) => preset.group === editing.group).map((preset) => (
                    <option key={preset.id} value={preset.id}>{t(preset.nameKey)}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-xs text-muted-foreground" htmlFor="provider-protocol">{t("protocol")}</label>
                <select
                  id="provider-protocol"
                  className="min-h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                  value={editing.type}
                  onChange={(event) => {
                    const type = event.target.value as ProviderType;
                    const preset = getProviderPreset(type);
                    updateConnection({
                      ...editing,
                      type,
                      presetId: preset.type,
                      name: editing.name || t(preset.nameKey),
                    });
                  }}
                >
                  <option value="openai-compatible">{t("protocolOpenAI")}</option>
                  <option value="anthropic-compatible">{t("protocolAnthropic")}</option>
                </select>
              </div>
            )}

            {pendingPreset && (
              <div className="workspace-note text-sm sm:col-span-2">
                <p>{t("presetOverwriteWarning")}</p>
                <div className="mt-2 flex gap-2">
                  <Button type="button" size="sm" onClick={() => choosePreset(pendingPreset, true)}>{t("applyPreset")}</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    updateConnection(applyPreset(editing, pendingPreset, { preserveAddressAndModel: true, name: editing.name }));
                    setPendingPreset(null);
                  }}>{t("keepCurrentFields")}</Button>
                </div>
              </div>
            )}

            {currentPreset?.regions && editing.group !== "custom" && (
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-xs text-muted-foreground" htmlFor="provider-region">{t("region")}</label>
                <select
                  id="provider-region"
                  className="min-h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
                  value={currentPreset.regions.find((region) => region.baseURL === editing.baseURL)?.id ?? ""}
                  onChange={(event) => chooseRegion(currentPreset, event.target.value)}
                >
                  <option value="" disabled>{t("customRegionAddress")}</option>
                  {currentPreset.regions.map((region) => <option key={region.id} value={region.id}>{t(region.labelKey)}</option>)}
                </select>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground" htmlFor="provider-name">{t("providerName")}</label>
              <Input id="provider-name" value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} placeholder={currentPreset ? t(currentPreset.nameKey) : ""} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground" htmlFor="provider-key">{t("apiKey")}</label>
              <Input id="provider-key" type="password" value={editing.apiKey} onChange={(event) => updateConnection({ ...editing, apiKey: event.target.value })} placeholder={(!editingNewOrigin && editing.apiKeyMasked) || (currentPreset?.requiresApiKey ? t("apiKeyPlaceholder") : t("apiKeyOptional"))} autoComplete="off" />
              {!editing.apiKey && (keyNeedsReentry || (editing.apiKeyMasked && editingNewOrigin)) && (
                <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t("apiKeyClearedOnOriginChange")}</p>
              )}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs text-muted-foreground" htmlFor="provider-base-url">{t("baseURL")}</label>
              <Input id="provider-base-url" value={editing.baseURL} onChange={(event) => updateConnection(changeProviderAddress(editing, event.target.value))} placeholder="https://api.example.com/v1" />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs text-muted-foreground" htmlFor="provider-model">{t("modelName")}</label>
              <div className="flex gap-2">
                <Input id="provider-model" list="provider-model-options" value={editing.model} onChange={(event) => setEditing({ ...editing, model: event.target.value })} placeholder={currentPreset?.modelPlaceholder ?? t("modelPlaceholder")} />
                <Button type="button" size="default" variant="outline" onClick={() => void fetchModels()} disabled={fetchingModels}>
                  {fetchingModels ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCcw className="h-3.5 w-3.5" />}
                  {t("fetchModels")}
                </Button>
              </div>
              <datalist id="provider-model-options">
                {modelOptions.map((model) => <option key={model} value={model} />)}
              </datalist>
              {currentPreset?.modelHintKey && <p className="text-xs text-muted-foreground">{t(currentPreset.modelHintKey)}</p>}
              {modelListError && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{modelListError}</p>}
            </div>

            {editing.group === "custom" && (
              <div className="space-y-1.5 sm:col-span-2">
                <p className="text-xs text-muted-foreground">{t("networkScope")}</p>
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="custom-scope" value="local" checked={editing.networkScope === "local"} onChange={() => updateConnection({ ...editing, networkScope: "local" })} />
                    {t("networkLocal")}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name="custom-scope" value="cloud" checked={editing.networkScope === "cloud"} onChange={() => updateConnection({ ...editing, networkScope: "cloud" })} />
                    {t("networkCloud")}
                  </label>
                </div>
                <p className="text-xs text-muted-foreground">{t("customScopeHint")}</p>
              </div>
            )}

            {editing.group !== "custom" && editing.networkScope && (
              <p className="text-xs text-muted-foreground sm:col-span-2">
                {t("presetNetworkScope", { scope: editing.networkScope === "local" ? t("networkLocal") : t("networkCloud") })}
              </p>
            )}

            <details className="sm:col-span-2 border-t border-border pt-3">
              <summary className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"><ChevronDown className="h-3.5 w-3.5" />{t("advancedOptions")}</summary>
              <div className="mt-3 space-y-1.5">
                <label className="text-xs text-muted-foreground" htmlFor="provider-pro-model">{t("proModel")}</label>
                <Input id="provider-pro-model" value={editing.proModel} onChange={(event) => setEditing({ ...editing, proModel: event.target.value })} placeholder={currentPreset?.proModel ?? t("proModelPlaceholder")} />
                <p className="text-xs text-muted-foreground">{t("proModelHint")}</p>
              </div>
            </details>

            {currentPreset?.noteKey && <p className="sm:col-span-2 text-xs leading-5 text-muted-foreground">{t(currentPreset.noteKey)}</p>}
          </fieldset>

          {editorError && <p role="alert" className="text-sm text-destructive">{editorError}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {t("saveProvider")}
            </Button>
            <Button type="button" variant="outline" onClick={closeEditor} disabled={saving}>{t("cancel")}</Button>
            <p className="w-full pt-1 text-xs text-muted-foreground">{t("saveBeforeTestHint")}</p>
          </div>
        </form>
      )}
    </div>
  );
}

function ProviderGroupSection({
  group,
  providers,
  policy,
  runtime,
  testStates,
  removingId,
  saving,
  onAdd,
  onEdit,
  onActivate,
  onTest,
  onRemove,
  onConfirmRemove,
  onCancelRemove,
}: {
  group: ProviderGroup;
  providers: ProviderInfo[];
  policy: PolicyInfo;
  runtime: RuntimeInfo | null;
  testStates: Record<string, TestState>;
  removingId: string | null;
  saving: boolean;
  onAdd: () => void;
  onEdit: (provider: ProviderInfo) => void;
  onActivate: (provider: ProviderInfo) => void;
  onTest: (provider: ProviderInfo) => void;
  onRemove: (provider: ProviderInfo) => void;
  onConfirmRemove: (provider: ProviderInfo) => void;
  onCancelRemove: () => void;
}) {
  const t = useTranslations("settings");
  const title = group === "cloud" ? t("cloudProviders") : group === "local" ? t("localProviders") : t("customProviders");
  const description = group === "cloud" ? t("cloudProvidersHint") : group === "local" ? t("localProvidersHint") : t("customProvidersHint");

  return (
    <section className="space-y-3 border-t border-border pt-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{description}</p>
        </div>
        <Button size="sm" variant="outline" className="gap-1" onClick={onAdd} disabled={saving}><Plus className="h-3.5 w-3.5" />{t("addProvider")}</Button>
      </div>

      {providers.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("noProvidersInGroup")}</p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {providers.map((provider) => {
            const preset = getProviderPreset(provider.type);
            const test = testStates[provider.id];
            const isEffective = runtime?.effectiveProviderId === provider.id;
            const cloudUnauthorized = provider.networkScope === "cloud" && policy.mode !== "hybrid";
            return (
              <li key={provider.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="text-sm font-medium">{provider.name || preset.name}</p>
                      <StatusTag tone="neutral">{t("saved")}</StatusTag>
                      {provider.enabled === false && <StatusTag tone="neutral">{t("providerDisabled")}</StatusTag>}
                      {isEffective && <StatusTag tone="active">{t("inUse")}</StatusTag>}
                      {cloudUnauthorized && <StatusTag tone="warning">{t("notAuthorized")}</StatusTag>}
                      {test?.status === "error" && <StatusTag tone="danger">{t("unreachable")}</StatusTag>}
                      {test?.status === "ok" && <StatusTag tone="ok">{t("reachable")}</StatusTag>}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t(preset.nameKey)} · {provider.networkScope === "cloud" ? t("networkCloud") : t("networkLocal")} · {provider.model}
                    </p>
                    <p className="mt-0.5 break-all text-xs text-muted-foreground">{provider.baseURL}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{provider.apiKeyMasked ? `${t("apiKey")}: ${provider.apiKeyMasked}` : t("apiKeyMissing")}</p>
                    {test?.status === "testing" && <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />{t("testing")}</p>}
                    {test?.status === "ok" && <p className="mt-1 flex items-center gap-1 text-xs text-emerald-600"><CheckCircle2 className="h-3 w-3" />{t("testOkWithLatency", { model: test.model, latencyMs: test.latencyMs })}</p>}
                    {test?.status === "error" && <p className="mt-1 flex max-w-2xl items-start gap-1 text-xs text-red-500"><XCircle className="mt-0.5 h-3 w-3 flex-none" />{test.message}</p>}
                  </div>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {cloudUnauthorized ? (
                      <Button size="sm" onClick={() => onActivate(provider)} disabled={saving}><ShieldCheck className="h-3.5 w-3.5" />{t("confirmAndEnable")}</Button>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => onActivate(provider)} disabled={saving || isEffective}>
                        {isEffective ? t("inUse") : t("selectActive")}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => onTest(provider)} disabled={test?.status === "testing" || saving}>
                      {test?.status === "testing" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Server className="h-3.5 w-3.5" />}
                      {t("testConnection")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => onEdit(provider)} disabled={saving}><Pencil className="h-3.5 w-3.5" />{t("editProvider")}</Button>
                    {removingId === provider.id ? (
                      <>
                        <Button size="sm" variant="destructive" onClick={() => onConfirmRemove(provider)} disabled={saving}>{t("confirmRemove")}</Button>
                        <Button size="sm" variant="ghost" onClick={onCancelRemove}>{t("cancel")}</Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" className="text-red-500" onClick={() => onRemove(provider)} disabled={saving}><Trash2 className="h-3.5 w-3.5" />{t("removeProvider")}</Button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function StatusTag({ tone, children }: { tone: "neutral" | "active" | "warning" | "danger" | "ok"; children: React.ReactNode }) {
  const classes = {
    neutral: "text-muted-foreground",
    active: "font-semibold text-primary",
    warning: "text-amber-800 dark:text-amber-300",
    danger: "text-destructive",
    ok: "text-primary",
  }[tone];
  return <span className={`text-[11px] ${classes}`}>{children}</span>;
}

function friendlyError(t: (key: string) => string, code: string | undefined, fallback: unknown): string {
  const map: Record<string, string> = {
    AI_AUTH_FAILED: "errorAuth",
    AI_MODEL_NOT_FOUND: "errorModel",
    AI_PROVIDER_UNREACHABLE: "errorUnreachable",
    AI_RATE_LIMIT: "errorRateLimit",
    AI_TIMEOUT: "errorTimeout",
    AI_PROVIDER_ERROR: "errorProvider",
    forbidden: "errorForbidden",
  };
  if (code && map[code]) return t(map[code]);
  return typeof fallback === "string" && fallback ? fallback : t("connectionFailed");
}
