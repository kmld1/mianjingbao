import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { localizedError, useI18n } from "@/i18n";
import {
  businessIpc,
  isTauri,
  type AiSettings,
  type ProviderPresetView,
} from "@/services/ipc";

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

/**
 * 模型与联网授权。
 *
 * - 内建 Provider 的 Base URL 固定；自定义 Provider 必须选择本地/云端范围。
 * - API Key 只写入系统凭证存储；表单不保留密钥。
 * - 默认 local_only；hybrid 需要逐来源同意。
 */
export function ModelSettings() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [presets, setPresets] = useState<ProviderPresetView[]>([]);
  const [providerId, setProviderId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [scope, setScope] = useState<"local" | "cloud">("local");
  const [consent, setConsent] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<InlineStatusKind>("idle");
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const [nextSettings, nextPresets] = await Promise.all([
        businessIpc.ai.settings(),
        businessIpc.ai.presets(),
      ]);
      setSettings(nextSettings);
      setPresets(nextPresets);
      const initial = nextSettings.activeProvider ?? nextSettings.providers[0]?.providerId ?? nextPresets[0]?.id ?? "";
      if (initial) setProviderId((current) => current || initial);
      setError(null);
    } catch (caught) {
      setError(messageOf(caught, t("business.loadFailed")));
    }
  }, [t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const preset = useMemo(() => presets.find((item) => item.id === providerId), [presets, providerId]);
  const existing = useMemo(
    () => settings?.providers.find((provider) => provider.providerId === providerId),
    [settings, providerId],
  );
  const hasKey = settings?.hasKeys.includes(providerId) ?? false;

  useEffect(() => {
    if (!preset) return;
    setBaseUrl(existing?.baseUrl ?? preset.baseUrl);
    setModel(existing?.model ?? preset.defaultModel);
    setScope(
      preset.networkScope === "cloud"
        ? "cloud"
        : preset.networkScope === "local"
          ? "local"
          : (existing?.networkScope as "local" | "cloud") || "local",
    );
    setConsent(existing?.cloudConsent ?? false);
    setApiKey("");
    setTestResult(null);
  }, [preset, existing]);

  const run = async (action: () => Promise<void>) => {
    setStatus("saving");
    setError(null);
    try {
      await action();
      setStatus("saved");
      await reload();
    } catch (caught) {
      setStatus("failed");
      setError(messageOf(caught, t("business.saveFailed")));
    }
  };

  const saveProvider = () =>
    run(async () => {
      await businessIpc.ai.saveProvider({
        providerId,
        baseUrl,
        model,
        networkScope: preset?.networkScope === "custom" ? scope : null,
        enabled: true,
        cloudConsent: consent,
      });
      await businessIpc.ai.setActive(providerId);
    });

  const saveKey = () =>
    run(async () => {
      if (!apiKey.trim()) throw new Error(t("business.apiKey"));
      await businessIpc.ai.setKey({
        providerId,
        baseUrl,
        model,
        networkScope: preset?.networkScope === "custom" ? scope : null,
        apiKey: apiKey.trim(),
      });
      setApiKey("");
    });

  const testConnection = () =>
    run(async () => {
      const reply = await businessIpc.ai.test(providerId);
      setTestResult(reply);
    });

  return (
    <div className="mjb-business-form">
      <Field label={t("business.mode")}>
        <Select
          value={settings?.mode ?? "local_only"}
          onChange={(event) =>
            void run(async () => {
              await businessIpc.ai.setMode(event.target.value as "local_only" | "hybrid");
            })
          }
          options={[
            { value: "local_only", label: t("business.modeLocal") },
            { value: "hybrid", label: t("business.modeHybrid") },
          ]}
        />
      </Field>

      <Field label={t("business.provider")}>
        <Select
          value={providerId}
          onChange={(event) => setProviderId(event.target.value)}
          options={presets.map((item) => ({ value: item.id, label: item.label }))}
        />
      </Field>

      <Field label={t("business.baseUrl")}>
        <Input
          value={baseUrl}
          disabled={preset ? preset.networkScope !== "custom" : false}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </Field>

      {preset?.networkScope === "custom" && (
        <Field label={t("business.mode")}>
          <Select
            value={scope}
            onChange={(event) => setScope(event.target.value as "local" | "cloud")}
            options={[
              { value: "local", label: t("business.modeLocal") },
              { value: "cloud", label: t("business.modeHybrid") },
            ]}
          />
        </Field>
      )}

      <Field label={t("business.model")}>
        <Input value={model} onChange={(event) => setModel(event.target.value)} />
      </Field>

      <Field label={t("business.apiKey")} hint={hasKey ? t("business.hasKey") : undefined}>
        <Input
          type="password"
          value={apiKey}
          autoComplete="off"
          onChange={(event) => setApiKey(event.target.value)}
        />
      </Field>

      <label>
        <input
          type="checkbox"
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
        />{" "}
        {t("business.cloudConsent")}
      </label>

      <div className="mjb-business-toolbar">
        <Button variant="primary" onClick={() => void saveProvider()}>{t("business.saveProvider")}</Button>
        <Button variant="secondary" onClick={() => void saveKey()}>{t("business.save")}</Button>
        <Button variant="secondary" onClick={() => void testConnection()}>{t("business.testConnection")}</Button>
        <Button
          variant="ghost"
          onClick={() =>
            void run(async () => {
              await businessIpc.ai.clearKey(providerId);
              setApiKey("");
            })
          }
        >
          {t("business.clearKey")}
        </Button>
        {status !== "idle" && <InlineStatus status={status} />}
      </div>

      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
      {testResult && <p className="mjb-note" role="status">{testResult}</p>}
      {settings?.mode === "local_only" && (
        <p className="mjb-note">{t("settings.privacyLocalOnly")}</p>
      )}
    </div>
  );
}
