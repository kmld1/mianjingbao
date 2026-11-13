"use client";

import { useState, useMemo, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { X, Dumbbell, ClipboardCheck, TrendingUp, AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { shouldShowReminder, saveReminderLog } from "@/lib/growth";
import { getTodayTasks, getStreakDays } from "@/lib/retention";
import { getAnalyses } from "@/lib/storage";
import { Link } from "@/i18n/navigation";
import { track } from "@/lib/tracker";

type ReminderType = "training" | "review" | "progress" | "weakness";

export function ReminderBanner() {
  const t = useTranslations("growth");
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  const [dismissed, setDismissed] = useState(false);

  const reminder = useMemo(() => {
    if (!mounted) return null;
    const tasks = getTodayTasks();
    const streak = getStreakDays();
    const analyses = getAnalyses();
    const incompleteTasks = tasks.filter(t => !t.done);
    if (incompleteTasks.length > 0 && shouldShowReminder("training")) {
      return { type: "training" as ReminderType, text: t("reminderTraining"), icon: Dumbbell, href: "/task-center" };
    }
    if (analyses.length > 0 && shouldShowReminder("review")) {
      return { type: "review" as ReminderType, text: t("reminderReview"), icon: ClipboardCheck, href: "/analysis" };
    }
    if (streak >= 3 && shouldShowReminder("progress")) {
      return { type: "progress" as ReminderType, text: t("reminderProgress"), icon: TrendingUp, href: "/profile" };
    }
    if (shouldShowReminder("weakness")) {
      return { type: "weakness" as ReminderType, text: t("reminderWeakness"), icon: AlertTriangle, href: "/training-center" };
    }
    return null;
  }, [mounted, t]);

  if (!mounted || dismissed || !reminder) return null;

  const Icon = reminder.icon;

  return (
    <div className="mb-4 p-3 rounded-xl bg-primary/5 border border-primary/10 flex items-center gap-3">
      <Icon className="w-4 h-4 text-primary flex-shrink-0" />
      <p className="text-xs text-primary/80 flex-1">{reminder.text}</p>
      <Link href={reminder.href}>
        <Button size="sm" variant="ghost" className="h-7 text-xs text-primary gap-1 rounded-lg" onClick={() => {
          track("click_reminder_cta", { type: reminder.type });
          saveReminderLog({ ts: Date.now(), type: reminder.type, dismissed: false, acted: true });
        }}>
          {t("goTrain")}
        </Button>
      </Link>
      <button
        className="text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => {
          setDismissed(true);
          track("dismiss_reminder", { type: reminder.type });
          saveReminderLog({ ts: Date.now(), type: reminder.type, dismissed: true, acted: false });
        }}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
