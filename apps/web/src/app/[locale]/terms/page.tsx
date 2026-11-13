import { Header } from "@/components/layout/header";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { Footer } from "@/components/layout/footer";
import { getTranslations } from "next-intl/server";

export default async function TermsPage() {
  const t = await getTranslations("terms");

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="workspace-page workspace-document workspace-reading">
        <WorkspaceHeading title={t("title")} />
        <div className="prose prose-invert max-w-none space-y-6 text-sm text-muted-foreground">
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s1Title")}</h2>
            <p>{t("s1Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s2Title")}</h2>
            <p>{t("s2Intro")}</p>
            <ul className="list-disc pl-5 space-y-1">
              <li>{t("s2i1")}</li>
              <li>{t("s2i2")}</li>
              <li>{t("s2i3")}</li>
              <li>{t("s2i4")}</li>
            </ul>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s3Title")}</h2>
            <p>{t("s3Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s4Title")}</h2>
            <p>{t("s4Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s5Title")}</h2>
            <p>{t("s5Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s6Title")}</h2>
            <p>{t("s6Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s7Title")}</h2>
            <p>{t("s7Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s8Title")}</h2>
            <p>{t("s8Content")}</p>
          </section>
          <section>
            <h2 className="text-lg font-semibold text-foreground">{t("s9Title")}</h2>
            <p>{t("s9Content")}</p>
          </section>
          <p className="text-xs">{t("lastUpdated")}</p>
        </div>
      </main>
      <Footer />
    </div>
  );
}
