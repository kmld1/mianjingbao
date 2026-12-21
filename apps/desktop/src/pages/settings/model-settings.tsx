import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderPurpose } from "@mianjingbao/contracts";
import { onDevice } from "@/coach/private-practice";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { localizedError, useI18n } from "@/i18n";
import {
  businessIpc, coachIpc, isTauri,
  type AiSettings, type ProviderConfig, type ProviderPresetView,
} from "@/services/ipc";

const purposes: Record<ProviderPurpose, string> = {
  analysis: "desktop.purposeAnalysis", interview: "desktop.purposeInterview",
  training: "desktop.purposeTraining", assets: "desktop.purposeAssets",
  coach: "desktop.purposeCoach", history: "desktop.purposeHistory",
};

interface Configuration {
  preset: ProviderPresetView;
  saved?: ProviderConfig;
  selected: ProviderPurpose[];
  keyStored: boolean;
  mode: AiSettings["mode"];
  onSave: () => Promise<void>;
  select: (id: string) => void;
  presets: ProviderPresetView[];
}

export function ModelSettings() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [presets, setPresets] = useState<ProviderPresetView[]>([]);
  const [providerId, setProviderId] = useState("");
  const [grants, setGrants] = useState<ProviderPurpose[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const generation = useRef(0);

  const reload = useCallback(async (id?: string) => {
    if (!isTauri()) return;
    const ticket = ++generation.current;
    setProblem(null);
    try {
      const [next, items] = await Promise.all([businessIpc.ai.settings(),businessIpc.ai.presets()]);
      const desired = id || next.activeProvider || next.providers[0]?.providerId;
      const preset = items.find((item) => item.id === desired) ?? items[0];
      if (!preset || ticket !== generation.current) return;
      const row = next.providers.find((p) => p.providerId === preset.id);
      let scope: ProviderPurpose[] = [];
      if (row?.enabled && row.cloudConsent) {
        try { scope = await coachIpc.purposes(preset.id, row.baseUrl); }
        catch {
          if (ticket === generation.current) setProblem(t("desktop.grantLoadFailed"));
        }
      }
      if (ticket !== generation.current) return;
      setProviderId(preset.id);
      setPresets(items);
      setSettings(next);
      setGrants(scope);
      setVersion((v) => v + 1);
    } catch (error) {
      if (ticket === generation.current) setProblem(localizedError(error,t("business.loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    void reload();
    return () => { generation.current++; };
  }, [reload]);
  const preset = presets.find((p) => p.id === providerId);

  return <>
    {problem && <p className="mjb-note" data-tone="danger" role="alert">{problem}</p>}
    {settings && preset && (
      <ProviderEditor key={version} preset={preset} presets={presets} mode={settings.mode}
        keyStored={settings.hasKeys.includes(providerId)}
        saved={settings.providers.find((row) => row.providerId === providerId)} selected={grants}
        onSave={() => reload(providerId)} select={(id) => void reload(id)} />
    )}
  </>;
}

function ProviderEditor({ preset, presets, mode, saved, selected, keyStored, onSave, select }: Configuration) {
  const { t } = useI18n();
  const providerId = preset.id;
  const custom = preset.networkScope === "custom";
  const initialScope = (custom ? saved?.networkScope : preset.networkScope) === "cloud" ? "cloud" : "local";
  const [scope, setScope] = useState(initialScope);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? preset.baseUrl);
  const [model, setModel] = useState(saved?.model ?? preset.defaultModel);
  const [apiKey, setApiKey] = useState("");
  const [consent, setConsent] = useState(Boolean(saved?.cloudConsent && saved.enabled && (initialScope === "cloud" || !onDevice(saved.baseUrl))));
  const [allowed, setAllowed] = useState(selected);
  const [status, setStatus] = useState<InlineStatusKind>("idle");
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState("");
  const [testing, setTesting] = useState(false);
  const requestId = useRef<string | null>(null);
  const active = useRef(false);
  const busy = status === "saving" || testing;
  const privateNetwork = scope === "local" && !onDevice(baseUrl);
  const cloud = scope === "cloud" || privateNetwork;
  const sameAddress = Boolean(saved && saved.baseUrl === baseUrl && saved.model === model && initialScope === scope);
  const savedAccess = sameAddress && saved?.enabled && (!cloud || (saved.cloudConsent && consent &&
    selected.length === allowed.length && selected.every((name) => allowed.includes(name))));
  const hasAccess = savedAccess && (!cloud || mode === "hybrid") && (!preset.requiresKey || keyStored);

  const resetAccess = () => {
    setApiKey(""); setAllowed([]); setConsent(false); setTestResult(""); setError(null);
  };

  const run = async (action: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setStatus("saving"); setError(null); setTestResult("");
    try {
      await action();
      await onSave();
      setStatus("saved");
    } catch (caught) {
      setStatus("failed");
      setError(localizedError(caught,t("business.saveFailed")));
    } finally {
      setApiKey("");
      active.current = false;
    }
  };

  const save = () => run(async () => {
    await businessIpc.ai.saveProvider({
      providerId, baseUrl, model, networkScope:custom ? scope : null,
      enabled:true, cloudConsent:cloud && consent,
    }, cloud && consent ? allowed : []);
    await businessIpc.ai.setActive(providerId);
  });

  const revoke = () => run(async () => {
    if (saved) await businessIpc.ai.saveProvider({...saved,enabled:false,cloudConsent:false}, []);
    resetAccess();
  });

  const saveKey = () => run(async () => {
    if (!saved || !sameAddress || !apiKey.trim()) return;
    await businessIpc.ai.setKey({ providerId,baseUrl,model,networkScope:custom ? scope : null,apiKey:apiKey.trim() });
  });

  const cancel = useCallback(() => {
    const id = requestId.current;
    if (id) {
      requestId.current = null;
      void businessIpc.analyses.cancel(id).catch((e) => setError(localizedError(e,t("business.saveFailed"))));
    }
  },[t]);
  useEffect(() => () => cancel(), [cancel]);

  const test = async () => {
    if (active.current || !hasAccess) return;
    const id = crypto.randomUUID();
    active.current = true;
    requestId.current = id;
    setTesting(true); setStatus("idle"); setError(null); setTestResult("");
    try {
      await businessIpc.ai.test(providerId, id);
      if (id === requestId.current) setTestResult(t("desktop.probeOk"));
    } catch (caught) {
      if (id === requestId.current) setError(localizedError(caught,t("business.loadFailed")));
    } finally {
      if (id !== requestId.current) setTestResult(t("desktop.testCancelled"));
      requestId.current = null;
      active.current = false;
      setTesting(false);
    }
  };

  return (
    <div className="mjb-business-form">
      <Field label={t("business.mode")}>
        <Select value={mode} disabled={busy} onChange={(e) => void run(() =>
          businessIpc.ai.setMode(e.target.value === "hybrid" ? "hybrid" : "local_only"))}
          options={[
            {value:"local_only",label:t("business.modeLocal")},
            {value:"hybrid",label:t("business.modeHybrid")},
          ]} />
      </Field>
      <Field label={t("business.provider")}>
        <Select value={providerId} disabled={busy} onChange={(e) => {resetAccess(); select(e.target.value);}}
          options={presets.map((p) => ({value:p.id,label:p.label}))} />
      </Field>
      <Field label={t("business.baseUrl")}>
        <Input value={baseUrl} disabled={!custom || busy}
          onChange={(e) => {resetAccess(); setBaseUrl(e.target.value);}} />
      </Field>
      {custom && (
        <Field label={t("desktop.serviceScope")}>
          <Select value={scope} disabled={busy} onChange={(e) => {resetAccess(); setScope(e.target.value);}}
            options={[
              {value:"local",label:t("desktop.servicePrivate")},
              {value:"cloud",label:t("desktop.cloudScope")},
            ]} />
        </Field>
      )}
      <Field label={t("business.model")}>
        <Input value={model} disabled={busy} onChange={(e) => {resetAccess(); setModel(e.target.value);}} />
      </Field>
      {saved && !saved.enabled && <p className="mjb-note">{t("desktop.disabledProvider")}</p>}
      {privateNetwork && <p className="mjb-note" data-tone="warning">{t("desktop.lanNotice")}</p>}
      {cloud && <>
        <label className="mjb-coach-check">
          <input type="checkbox" checked={consent} disabled={busy}
            onChange={(e) => {setConsent(e.target.checked); setAllowed([]); setTestResult("");}} />
          {t("desktop.servicePermission")}
        </label>
        {consent && (
          <div role="group" aria-label={t("desktop.permissionsLabel")} className="mjb-coach-fields">
            {(Object.keys(purposes) as ProviderPurpose[]).map((name) => (
              <label key={name} className="mjb-coach-check">
                <input type="checkbox" checked={allowed.includes(name)} disabled={busy}
                  onChange={(e) => {
                    setTestResult("");
                    setAllowed(e.target.checked ? [...allowed, name] : allowed.filter((p) => p !== name));
                  }} />
                {t(purposes[name])}
              </label>
            ))}
          </div>
        )}
        <p className="mjb-note">{t("desktop.permissionHint")} {mode === "local_only" && t("desktop.cloudHidden")}</p>
      </>}
      <div className="mjb-business-toolbar">
        <Button variant="primary" disabled={busy || !baseUrl.trim() || !model.trim()} onClick={() => void save()}>
          {t("business.saveProvider")}
        </Button>
        {saved?.enabled && <Button variant="secondary" disabled={busy} onClick={() => void revoke()}>
          {t("desktop.revokeNow")}
        </Button>}
        {status !== "idle" && <InlineStatus status={status} />}
      </div>
      {(preset.requiresKey || custom || keyStored) && (
        <Field wide label={t("business.apiKey")} hint={t("desktop.keyHint")}>
          <div className="mjb-path-field">
            <Input type="password" value={apiKey} disabled={busy || !sameAddress} autoComplete="off"
              placeholder={keyStored && sameAddress ? t("business.hasKey") : ""}
              onChange={(e) => setApiKey(e.target.value)} />
            <div className="mjb-business-toolbar">
              <Button disabled={busy || !apiKey.trim() || !sameAddress} onClick={() => void saveKey()}>{t("desktop.keySave")}</Button>
              {keyStored && sameAddress && <Button disabled={busy} variant="ghost" onClick={() =>
                void run(() => businessIpc.ai.clearKey(providerId))}>{t("business.clearKey")}</Button>}
            </div>
          </div>
        </Field>
      )}
      {!savedAccess && <p className="mjb-note">{t("desktop.probeSaveFirst")}</p>}
      <div className="mjb-business-toolbar">
        <Button loading={testing} disabled={busy || !hasAccess} onClick={() => void test()}>{t("business.testConnection")}</Button>
        {testing && <>
          <Button onClick={cancel}>{t("common.cancel")}</Button>
          <span className="mjb-note" role="status">{t("desktop.probePending")}</span>
        </>}
        {testResult && <span className="mjb-note" role="status">{testResult}</span>}
      </div>
      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
    </div>
  );
}
