"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertCircle } from "lucide-react";
import { Link } from "@/i18n/navigation";
import styles from "./workbench.module.css";

type Status = "checking" | "missing" | "ready" | "unknown";

/** 工作台入口：未配置模型时给出明确连接入口，不把 AI 失败藏在任务操作里。 */
export function ModelSetupNotice() {
  const t = useTranslations("dashboard");
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const response = await fetch("/api/setup/providers", {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setStatus("unknown");
          return;
        }
        const json = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok || !json?.success || !json?.data) {
          setStatus("unknown");
          return;
        }
        const providers = Array.isArray(json.data.providers) ? json.data.providers : [];
        setStatus(providers.length > 0 && json.data.runtime?.effectiveModel ? "ready" : "missing");
      } catch {
        if (!controller.signal.aborted) setStatus("unknown");
      }
    };
    void check();
    return () => controller.abort();
  }, []);

  if (status !== "missing") return null;

  return (
    <div className={styles.notice}>
      <AlertCircle size={17} aria-hidden="true" />
      <span role="status">{t("modelSetupMissing")}</span>
      <Link href="/settings#model-settings" className={styles.secondaryButton} prefetch={false}>
        {t("modelSetupAction")}
      </Link>
      <Link href="/dashboard/sample" className="workspace-text-link" prefetch={false}>
        {t("modelSetupSample")}
      </Link>
    </div>
  );
}
