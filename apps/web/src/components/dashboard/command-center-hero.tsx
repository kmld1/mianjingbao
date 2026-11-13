"use client";

import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import styles from "./workbench.module.css";

export interface CareerGoal {
  id: string;
  targetRole: string;
  targetCompany: string;
  targetIndustry: string;
  deadline: string | null;
}

export function CareerGoalForm({ goal, onSaved }: { goal: CareerGoal | null; onSaved: (goal: CareerGoal) => void }) {
  const t = useTranslations("dashboard");
  const tErrors = useTranslations("errors");
  const locale = useLocale();
  const [role, setRole] = useState("");
  const [company, setCompany] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function saveGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !role.trim()) return;
    setSaving(true);
    setFailed(false);
    try {
      const response = await fetch("/api/career-goal", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetRole: role.trim(), targetCompany: company.trim() }),
      });
      const json = await response.json();
      if (response.ok && json?.success && json.data?.careerGoal) {
        onSaved(json.data.careerGoal);
        return;
      }
      setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (goal) {
    return (
      <div className={styles.disclosureBody}>
        <p className="font-medium">{goal.targetRole}</p>
        {(goal.targetCompany || goal.targetIndustry || goal.deadline) && (
          <p className="mt-1 text-sm text-muted-foreground">
            {[goal.targetCompany, goal.targetIndustry, goal.deadline ? new Date(goal.deadline).toLocaleDateString(locale) : ""].filter(Boolean).join(" · ")}
          </p>
        )}
      </div>
    );
  }

  return (
    <form className={styles.disclosureBody} onSubmit={saveGoal}>
      <p className="mb-3 text-muted-foreground">{t("heroSetGoalHint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={role}
          onChange={(event) => setRole(event.target.value)}
          aria-label={t("heroRolePlaceholder")}
          placeholder={t("heroRolePlaceholder")}
          className="min-w-40 flex-1"
          required
        />
        <Input
          value={company}
          onChange={(event) => setCompany(event.target.value)}
          aria-label={t("heroCompanyPlaceholder")}
          placeholder={t("heroCompanyPlaceholder")}
          className="min-w-40 flex-1"
        />
        <button className={styles.secondaryButton} disabled={saving || !role.trim()} type="submit">
          {saving ? t("generating") : t("heroSaveGoal")}
        </button>
      </div>
      {failed && <p className={styles.actionError} role="alert">{tErrors("serviceError")}</p>}
    </form>
  );
}
