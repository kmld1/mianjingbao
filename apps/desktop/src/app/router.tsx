import { createHashRouter, Navigate } from "react-router-dom";
import { AppShell } from "@/app/app-shell";
import { WorkbenchPage } from "@/pages/workbench/workbench-page";
import { MissionPage } from "@/pages/mission/mission-page";
import { AboutPage } from "@/pages/about/about-page";
import { SamplePage } from "@/pages/about/sample-page";
import { AssetsPage } from "@/pages/assets/assets-page";
import { RolePreparationPage } from "@/pages/role-preparation/role-preparation-page";
import { MockInterviewPage } from "@/pages/mock-interview/mock-interview-page";
import { TrainingCenterPage } from "@/pages/training-center/training-center-page";
import { GrowthPage } from "@/pages/growth/growth-page";
import { GapPage } from "@/pages/growth/gap-page";
import { ActivityPage, ProgressPage } from "@/pages/growth/insights-pages";
import { HistoryPage } from "@/pages/history/history-page";
import { SettingsPage } from "@/pages/settings/settings-page";
import { LibraryPage } from "@/pages/library/library-page";
import { AuditPage } from "@/pages/audit/audit-page";
import { ObjectPage } from "@/pages/object/object-page";
import { ErrorFeedback } from "@/components/ui/error-state";
import { useI18n } from "@/i18n";

function RouteErrorPage() {
  const { t } = useI18n();
  return (
    <div className="mjb-page">
      <ErrorFeedback
        title={t("business.routeErrorTitle")}
        message={t("business.loadFailed")}
        retryLabel={t("insights.refresh")}
        onRetry={() => window.location.reload()}
      />
    </div>
  );
}

// 静态构建由 Tauri 以 file 协议加载，使用 hash 路由避免服务端 rewrite 依赖。
// Section Landing 与对象路由分开注册：`/analysis` 是 Section，`/analysis/:id` 是对象。
export const router = createHashRouter([
  {
    path: "/",
    element: <AppShell />,
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: "dashboard", element: <WorkbenchPage /> },
      { path: "mission", element: <MissionPage /> },
      { path: "assets", element: <AssetsPage /> },

      { path: "analysis", element: <RolePreparationPage /> },
      { path: "mock-interview", element: <MockInterviewPage /> },
      { path: "training-center", element: <TrainingCenterPage /> },
      { path: "growth", element: <GrowthPage /> },
      { path: "growth/gap", element: <GapPage /> },
      { path: "growth/activity", element: <ActivityPage /> },
      { path: "growth/achievements", element: <ProgressPage /> },
      { path: "history", element: <HistoryPage /> },
      { path: "library", element: <LibraryPage /> },
      { path: "audit", element: <AuditPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "about", element: <AboutPage /> },
      { path: "sample", element: <SamplePage /> },

      { path: "case/:id", element: <ObjectPage /> },
      { path: "resume/:id", element: <ObjectPage /> },
      { path: "jd/:id", element: <ObjectPage /> },
      { path: "analysis/:id", element: <ObjectPage /> },
      { path: "interview/:id", element: <ObjectPage /> },
      { path: "training/:id", element: <ObjectPage /> },
      { path: "report/:id", element: <ObjectPage /> },

      { path: "*", element: <Navigate to="/dashboard" replace /> },
    ],
  },
]);
