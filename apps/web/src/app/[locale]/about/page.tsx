import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Link } from "@/i18n/navigation";
import { getTranslations } from "next-intl/server";
import { version } from "../../../../package.json";

export default async function AboutPage() {
  const t = await getTranslations("about");
  const tApp = await getTranslations("app");

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="workspace-page workspace-document workspace-reading">
        <WorkspaceHeading title={t("title")} description={t("subtitle")} />

        <section className="workspace-section">
          <h2 className="workspace-section-title">{t("appInfo")}</h2>
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("appName")}</span>
              <span className="text-foreground font-medium">{tApp("title")}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("version")}</span>
              <span className="text-foreground font-medium">{version}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("build")}</span>
              <span className="text-foreground font-medium">Electron + Next.js 16 + Prisma/SQLite</span>
            </div>
          </div>
        </section>

        <section className="workspace-section">
          <h2 className="workspace-section-title">{t("mission")}</h2>
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-foreground font-medium text-base">{t("missionStatement")}</p>
            <p className="text-muted-foreground leading-relaxed">
              {t("missionDesc")}
            </p>
          </div>
        </section>

        <section className="workspace-section">
          <h2 className="workspace-section-title">{t("links")}</h2>
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">{t("privacyPolicy")}</span>
              </div>
              <Link href="/privacy" className="text-primary hover:text-primary/80 transition-colors">
                {t("view")}
              </Link>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">{t("termsOfService")}</span>
              </div>
              <Link href="/terms" className="text-primary hover:text-primary/80 transition-colors">
                {t("view")}
              </Link>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">{t("feedbackSuggestion")}</span>
              </div>
              <span className="text-muted-foreground text-xs">{t("feedbackHint")}</span>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">{t("contactEmail")}</span>
              </div>
              <a href="mailto:mianjingbao@gmail.com" className="text-primary hover:text-primary/80 transition-colors">
                mianjingbao@gmail.com
              </a>
            </div>
          </div>
        </section>

        <section className="workspace-section">
          <h2 className="workspace-section-title">{t("credits")}</h2>
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-muted-foreground">{t("creditsDesc")}</p>
            <p className="text-xs text-muted-foreground">{t("licensePending")}</p>
          </div>
        </section>
      </main>
    </div>
  );
}
