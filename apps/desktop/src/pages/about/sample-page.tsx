import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { useI18n } from "@/i18n";

/**
 * F35 离线虚构样例。
 * 所有内容均为合成数据，不读取资料库、不写入数据库、不产生正式成绩。
 */
export function SamplePage() {
  const { t } = useI18n();

  return (
    <div className="mjb-page">
      <PageHeader title={t("sample.title")} description={t("sample.description")} />

      <p className="mjb-note" data-tone="warning" role="note">
        {t("sample.banner")}
      </p>

      <section className="mjb-section" aria-labelledby="sample-case">
        <h2 id="sample-case" className="mjb-section-title">{t("sample.caseTitle")}</h2>
        <MetadataList
          items={[
            { label: t("business.company"), value: t("sample.company") },
            { label: t("business.position"), value: t("sample.role") },
            { label: t("sample.stage"), value: t("sample.stageValue") },
          ]}
        />
      </section>

      <section className="mjb-section" aria-labelledby="sample-analysis">
        <h2 id="sample-analysis" className="mjb-section-title">{t("sample.analysisTitle")}</h2>
        <p className="mjb-business-muted">{t("sample.analysisSummary")}</p>
        <MetadataList
          items={[
            { label: t("business.overallScore"), value: t("sample.sampleScore") },
            { label: t("sample.dimensionLogic"), value: t("sample.sampleScore") },
            { label: t("sample.dimensionEvidence"), value: t("sample.sampleScore") },
          ]}
        />
        <p className="mjb-note">{t("sample.scoreNote")}</p>
      </section>

      <section className="mjb-section" aria-labelledby="sample-question">
        <h2 id="sample-question" className="mjb-section-title">{t("sample.questionTitle")}</h2>
        <p>{t("sample.question")}</p>
        <p className="mjb-business-muted">{t("sample.questionHint")}</p>
      </section>

      <section className="mjb-section" aria-labelledby="sample-training">
        <h2 id="sample-training" className="mjb-section-title">{t("sample.trainingTitle")}</h2>
        <ul className="mjb-ui-list">
          {["one", "two", "three"].map((key) => (
            <li className="mjb-ui-list-item" key={key}>
              <div>
                <strong>{t(`sample.training_${key}_title`)}</strong>
                <p className="mjb-business-muted">{t(`sample.training_${key}_body`)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="mjb-section" aria-labelledby="sample-next">
        <h2 id="sample-next" className="mjb-section-title">{t("sample.nextTitle")}</h2>
        <p className="mjb-business-muted">{t("sample.nextBody")}</p>
        <div className="mjb-business-toolbar">
          <Link className="mjb-ui-button" data-variant="primary" to="/analysis">
            {t("sample.startPreparation")}
          </Link>
          <Link className="mjb-ui-button" data-variant="secondary" to="/about">
            {t("about.title")}
          </Link>
        </div>
      </section>
    </div>
  );
}