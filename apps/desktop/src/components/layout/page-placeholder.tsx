import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { useI18n } from "@/i18n";

/**
 * 尚未迁移页面的明确占位。
 * M1/G1-A 不实现业务界面，也不伪造数据；旧版实现仍可继续使用。
 */
export function PagePlaceholder({ titleKey, descriptionKey }: { titleKey: string; descriptionKey: string }) {
  const { t } = useI18n();

  return (
    <div className="mjb-page">
      <PageHeader title={t(titleKey)} description={t(descriptionKey)} />
      <section className="mjb-empty" aria-labelledby="placeholder-title">
        <h2 id="placeholder-title">{t("placeholder.title")}</h2>
        <p>{t("placeholder.description")}</p>
        <Link to="/library" className="mjb-ui-button" data-variant="secondary">
          {t("nav.library")}
        </Link>
      </section>
    </div>
  );
}

/** 供骨架页面复用的运行状态块；只读、等宽、可换行。 */
export function RuntimeSummary({
  items,
}: {
  items: { label: string; value: string; mono?: boolean }[];
}) {
  return <MetadataList items={items.map((item) => ({ ...item }))} />;
}