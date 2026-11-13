import { Link } from "@/i18n/navigation";
import { Home } from "lucide-react";
import { WorkspaceHeading } from "@/components/layout/workspace-heading";
import { getTranslations } from "next-intl/server";

export default async function NotFound() {
  const t = await getTranslations("common");

  return (
    <main className="workspace-page">
      <WorkspaceHeading title={t("pageNotFound")} description={t("pageNotFoundDesc")} />
      <div className="workspace-section">
        <Link href="/" className="workspace-primary-link">
          <Home className="w-3.5 h-3.5" aria-hidden="true" />
          {t("backToHome")}
        </Link>
      </div>
    </main>
  );
}
