import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { useI18n } from "@/i18n";
import type { AppInfo } from "@mianjingbao/contracts";
import { ipc, isTauri } from "@/services/ipc";

/**
 * F40 关于 / 隐私 / 协议。
 * 只陈述产品真实边界；不伪造认证、合规或发布状态。
 */
export function AboutPage() {
  const { t } = useI18n();
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    ipc.appInfo().then(
      (value) => {
        if (!cancelled) setInfo(value);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="mjb-page">
      <PageHeader title={t("about.title")} description={t("about.description")} />

      <section className="mjb-section" aria-labelledby="about-product">
        <h2 id="about-product" className="mjb-section-title">{t("about.productTitle")}</h2>
        <p>{t("about.productBody")}</p>
        <MetadataList
          items={[
            { label: t("about.version"), value: info?.version ?? t("common.loading"), mono: true },
            {
              label: t("about.platform"),
              value: info ? `${info.platform} · ${info.arch}` : t("common.loading"),
            },
            { label: t("about.contract"), value: info?.contractVersion ?? t("common.loading"), mono: true },
            { label: t("about.license"), value: "MIT · Copyright (c) 2026 kmld1" },
          ]}
        />
      </section>

      <section className="mjb-section" aria-labelledby="about-privacy">
        <h2 id="about-privacy" className="mjb-section-title">{t("about.privacyTitle")}</h2>
        <ul className="mjb-ui-list">
          {["local", "noAccount", "cloud", "keys", "external", "telemetry"].map((key) => (
            <li className="mjb-ui-list-item" key={key}>
              <div>
                <strong>{t(`about.privacy_${key}_title`)}</strong>
                <p className="mjb-business-muted">{t(`about.privacy_${key}_body`)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="mjb-section" aria-labelledby="about-terms">
        <h2 id="about-terms" className="mjb-section-title">{t("about.termsTitle")}</h2>
        <ul className="mjb-ui-list">
          {["personal", "backup", "ai", "noWarranty"].map((key) => (
            <li className="mjb-ui-list-item" key={key}>
              <div>
                <strong>{t(`about.terms_${key}_title`)}</strong>
                <p className="mjb-business-muted">{t(`about.terms_${key}_body`)}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="mjb-section" aria-labelledby="about-more">
        <h2 id="about-more" className="mjb-section-title">{t("about.moreTitle")}</h2>
        <p className="mjb-business-muted">{t("about.moreBody")}</p>
        <div className="mjb-business-toolbar">
          <Link className="mjb-ui-button" data-variant="secondary" to="/sample">
            {t("about.openSample")}
          </Link>
          <Link className="mjb-ui-button" data-variant="secondary" to="/library">
            {t("nav.library")}
          </Link>
          <Link className="mjb-ui-button" data-variant="secondary" to="/settings">
            {t("nav.settings")}
          </Link>
        </div>
      </section>
    </div>
  );
}