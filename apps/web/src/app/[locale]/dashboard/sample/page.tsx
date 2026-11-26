import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Link } from "@/i18n/navigation";
import { getTranslations } from "next-intl/server";

export default async function SamplePage() {
  const t = await getTranslations("practiceSample");

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="workspace-page workspace-document workspace-reading">
        <WorkspaceHeading title={t("title")} description={t("notice")} actions={(
          <Link href="/dashboard" className="workspace-text-link" prefetch={false}>{t("back")}</Link>
        )} />
        <section className="workspace-section space-y-3" aria-labelledby="sample-original">
          <h2 id="sample-original" className="workspace-section-title">{t("originalTitle")}</h2>
          <p className="text-sm font-medium">{t("originalQuestion")}</p>
          <blockquote className="workspace-note max-w-[78ch] text-sm leading-relaxed">{t("originalAnswer")}</blockquote>
        </section>
        <section className="workspace-section space-y-3" aria-labelledby="sample-evidence">
          <h2 id="sample-evidence" className="workspace-section-title">{t("evidenceTitle")}</h2>
          <p className="text-sm leading-relaxed">{t("evidence")}</p>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("goal")}</p>
        </section>
        <section className="workspace-section space-y-3" aria-labelledby="sample-transfer">
          <h2 id="sample-transfer" className="workspace-section-title">{t("transferTitle")}</h2>
          <p className="text-sm font-medium">{t("transferQuestion")}</p>
          <blockquote className="workspace-note max-w-[78ch] text-sm leading-relaxed">{t("transferAnswer")}</blockquote>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("transferFeedback")}</p>
        </section>
        <section className="workspace-section space-y-3" aria-labelledby="sample-next">
          <h2 id="sample-next" className="workspace-section-title">{t("nextTitle")}</h2>
          <p className="text-sm leading-relaxed">{t("next")}</p>
          <Link href="/settings#model-settings" className="workspace-primary-link" prefetch={false}>{t("connect")}</Link>
        </section>
      </main>
    </div>
  );
}
