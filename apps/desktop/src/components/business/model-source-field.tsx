import { Link } from "react-router-dom";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { useI18n } from "@/i18n";

export function ModelSetupNotice() {
  const { t } = useI18n();
  return (
    <p className="mjb-model-source-empty">
      {t("business.noProvider")}{" "}
      <Link className="mjb-ui-button" data-variant="link" to="/settings#models">
        {t("nav.settings")}
      </Link>
    </p>
  );
}

interface ModelSourceFieldProps {
  value: string;
  onChange: (value: string) => void;
  providers: ReadonlyArray<{ providerId: string; model: string }>;
}

export function ModelSourceField({ value, onChange, providers }: ModelSourceFieldProps) {
  const { t } = useI18n();
  if (providers.length === 0) return <ModelSetupNotice />;

  return (
    <Field label={t("business.selectProvider")}>
      <Select value={value} onChange={(event) => onChange(event.target.value)}
        options={providers.map((provider) => ({
          value: provider.providerId,
          label: `${provider.providerId} · ${provider.model}`,
        }))}
      />
    </Field>
  );
}
