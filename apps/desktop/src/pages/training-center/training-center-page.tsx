import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { Sheet } from "@/components/ui/sheet";
import { ReportView } from "@/components/ui/report-view";
import { VoiceInput, VoiceOutput } from "@/components/voice/voice-controls";
import { RoleTaskResultView } from "@/components/business/role-task-result";
import { localizedError, useI18n } from "@/i18n";
import { difficultyLabel, levelLabel, skillLabel, statusLabel } from "@/i18n/labels";
import {
  businessIpc,
  extendedIpc,
  isTauri,
  type AiSettings,
  type GenerateTasksOutcome,
  type ReportDocument,
  type RoleTaskResult,
  type SkillRow,
  type TrainingTask,
} from "@/services/ipc";

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function TrainingCenterPage() {
  const { t, locale } = useI18n();
  const [searchParams] = useSearchParams();
  const [tasks, setTasks] = useState<TrainingTask[]>([]);
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [active, setActive] = useState<TrainingTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<InlineStatusKind>("idle");

  const [providerId, setProviderId] = useState("");
  const [title, setTitle] = useState("");
  const [skillKey, setSkillKey] = useState("");
  const [weakness, setWeakness] = useState("");
  const [questionText, setQuestionText] = useState("");
  const [difficulty, setDifficulty] = useState("medium");
  const [priority, setPriority] = useState("medium");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [variantBusy, setVariantBusy] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);
  const [generation, setGeneration] = useState<GenerateTasksOutcome | null>(null);
  const [report, setReport] = useState<ReportDocument | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [roleResult, setRoleResult] = useState<RoleTaskResult | null>(null);
  const [roleResultBusy, setRoleResultBusy] = useState(false);
  const [followUps, setFollowUps] = useState("");

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [taskList, skillList, aiSettings] = await Promise.all([
        extendedIpc.training.list(),
        extendedIpc.training.skills(),
        businessIpc.ai.settings(),
      ]);
      setTasks(taskList);
      setSkills(skillList);
      setSettings(aiSettings);
      setProviderId(
        (current) => current || aiSettings.activeProvider || aiSettings.providers[0]?.providerId || "",
      );
      setError(null);
    } catch (caught) {
      setError(messageOf(caught, t("business.loadFailed")));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openTask = useCallback(async (task: TrainingTask) => {
    setActive(task);
    setRoleResult(null);
    if (task.questionKind === "role-task" && task.status === "completed") {
      setRoleResultBusy(true);
      try {
        const results = await businessIpc.assets.roleTaskResults(task.roleTaskId || undefined, 100);
        setRoleResult(results.find((item) => item.trainingTaskId === task.id) ?? null);
      } catch {
        setRoleResult(null);
      } finally {
        setRoleResultBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    const id = searchParams.get("task");
    if (!id || !isTauri()) return;
    let cancelled = false;
    extendedIpc.training
      .get(id)
      .then((task) => {
        if (!cancelled) void openTask(task);
      })
      .catch((caught) => {
        if (!cancelled) setError(messageOf(caught, t("business.loadFailed")));
      });
    return () => {
      cancelled = true;
    };
  }, [searchParams, openTask, t]);

  const providers = useMemo(() => settings?.providers ?? [], [settings]);

  const create = async () => {
    setStatus("saving");
    setError(null);
    try {
      const task = await extendedIpc.training.create({
        title,
        targetWeakness: weakness,
        skillKey,
        questionKind: "scenario",
        questionText,
        difficulty,
        priority,
      });
      setActive(task);
      setStatus("saved");
      await load();
    } catch (caught) {
      setStatus("failed");
      setError(messageOf(caught, t("business.saveFailed")));
    }
  };

  const generateVariant = async () => {
    if (!active || !providerId) {
      setError(t("business.noProvider"));
      return;
    }
    setVariantBusy(true);
    setError(null);
    try {
      const task = await extendedIpc.training.generateVariant({
        parentId: active.id,
        providerId,
        requestId: newRequestId(),
      });
      setActive(task);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.variantFailed")));
    } finally {
      setVariantBusy(false);
    }
  };

  const evaluate = async () => {
    if (!active || !providerId) {
      setError(t("business.noProvider"));
      return;
    }
    if (active.questionKind === "role-task" && !answer.trim()) {
      setError(t("business.answerRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (active.questionKind === "role-task") {
        const outcome = await businessIpc.assets.evaluateRoleTask({
          taskId: active.id,
          answer,
          followUpAnswers: followUps
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
          providerId,
          requestId: newRequestId(),
          locale,
        });
        setActive(outcome.task);
        setRoleResult(outcome.result);
        setAnswer("");
        setFollowUps("");
      } else {
        const task = await extendedIpc.training.evaluate({
          taskId: active.id,
          answer,
          providerId,
          requestId: newRequestId(),
        });
        setActive(task);
        setAnswer("");
      }
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      setBusy(false);
    }
  };

  const toggleSkill = (skillKey: string) => {
    setSelectedSkills((current) =>
      current.includes(skillKey)
        ? current.filter((key) => key !== skillKey)
        : [...current, skillKey],
    );
  };

  const generate = async () => {
    setGenerating(true);
    setError(null);
    setGeneration(null);
    try {
      const outcome = await extendedIpc.training.generate({
        skillKeys: selectedSkills,
        priority: "high",
      });
      setGeneration(outcome);
      if (outcome.created.length > 0) {
        setActive(outcome.created[0]);
      }
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.generateFailed")));
    } finally {
      setGenerating(false);
    }
  };

  const openReport = async (id: string) => {
    setReportBusy(true);
    setError(null);
    try {
      setReport(await extendedIpc.training.report(id));
    } catch (caught) {
      setError(messageOf(caught, t("business.reportFailed")));
    } finally {
      setReportBusy(false);
    }
  };

  const generationReason = (reason: string): string => {
    switch (reason) {
      case "INSUFFICIENT_EVIDENCE":
        return t("business.generateInsufficient");
      case "NO_VERIFIED_GAP":
        return t("business.generateNoGap");
      case "ALREADY_OPEN":
        return t("business.generateOpen");
      case "SKILL_NOT_FOUND":
        return t("business.generateMissing");
      default:
        return reason;
    }
  };

  return (
    <div className="mjb-page">
      <PageHeader title={t("business.trainingTitle")} description={t("business.trainingDescription")} />

      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          <section className="mjb-section" aria-labelledby="training-new">
            <h2 id="training-new" className="mjb-section-title">{t("business.newTraining")}</h2>
            <div className="mjb-business-form">
              <Field label={t("business.title")}>
                <Input value={title} onChange={(event) => setTitle(event.target.value)} />
              </Field>
              <Field label={t("business.skill")}>
                <Input value={skillKey} onChange={(event) => setSkillKey(event.target.value)} />
              </Field>
              <Field label={t("business.weaknesses")}>
                <Input value={weakness} onChange={(event) => setWeakness(event.target.value)} />
              </Field>
              <Field label={t("business.question")}>
                <textarea
                  className="mjb-ui-textarea"
                  rows={4}
                  value={questionText}
                  onChange={(event) => setQuestionText(event.target.value)}
                />
              </Field>
              <Field label={t("business.difficulty")}>
                <Select
                  value={difficulty}
                  onChange={(event) => setDifficulty(event.target.value)}
                  options={(["easy", "medium", "hard"] as const).map((value) => ({
                    value,
                    label: difficultyLabel(t, value),
                  }))}
                />
              </Field>
              <Field label={t("business.trainingPriority")}>
                <Select
                  value={priority}
                  onChange={(event) => setPriority(event.target.value)}
                  options={[
                    { value: "low", label: t("business.priorityLow") },
                    { value: "medium", label: t("business.priorityMedium") },
                    { value: "high", label: t("business.priorityHigh") },
                  ]}
                />
              </Field>
              <Field label={t("business.selectProvider")}>
                <Select
                  value={providerId}
                  onChange={(event) => setProviderId(event.target.value)}
                  options={providers.map((provider) => ({
                    value: provider.providerId,
                    label: `${provider.providerId} · ${provider.model}`,
                  }))}
                />
              </Field>
              <div className="mjb-business-toolbar">
                <Button variant="primary" loading={status === "saving"} onClick={() => void create()}>
                  {t("business.newTraining")}
                </Button>
                {status !== "idle" && <InlineStatus status={status} />}
              </div>
            </div>
            {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
          </section>

          <section className="mjb-section" aria-labelledby="training-generate">
            <h2 id="training-generate" className="mjb-section-title">{t("business.generateTitle")}</h2>
            <p className="mjb-note">{t("business.generateDescription")}</p>
            {skills.length === 0 ? (
              <p className="mjb-business-muted">{t("business.generateNoSkills")}</p>
            ) : (
              <ul className="mjb-ui-list">
                {skills.map((skill) => (
                  <li className="mjb-ui-list-item" key={skill.skillKey}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selectedSkills.includes(skill.skillKey)}
                        onChange={() => toggleSkill(skill.skillKey)}
                      />{" "}
                      <strong>{skill.skillKey}</strong>{" "}
                      <span className="mjb-business-muted">
                        {skill.score} / 100 · {t("business.coachEvidence")} {skill.evidenceCount}
                        {skill.score < 85 ? "" : ` · ${t("business.generateNoGap")}`}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <div className="mjb-business-toolbar">
              <Button
                variant="primary"
                loading={generating}
                disabled={selectedSkills.length === 0}
                onClick={() => void generate()}
              >
                {t("business.generateAction")}
              </Button>
            </div>
            {generation && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">
                  {t("business.generateCreated")}: {generation.created.length}
                </p>
                {generation.skipped.length > 0 && (
                  <ul className="mjb-ui-list">
                    {generation.skipped.map((skip) => (
                      <li className="mjb-ui-list-item" key={skip.skillKey}>
                        <span>{skip.skillKey}</span>
                        <span className="mjb-business-muted">{generationReason(skip.reason)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          {active && (
            <section className="mjb-section" aria-labelledby="training-active">
              <h2 id="training-active" className="mjb-section-title">{active.title}</h2>
              <p>{active.questionText}</p>
              <p className="mjb-business-muted">
                {skillLabel(t, active.skillKey)} · {difficultyLabel(t, active.difficulty)} · {statusLabel(t, active.status)}
                {active.questionKind === "role-task"
                  ? ` · ${t("business.roleTaskDedicatedRubric")}`
                  : ""}
                {active.status === "completed" ? ` · ${active.postScore} / 100` : ""}
              </p>
              {active.status !== "completed" && (
                <div className="mjb-business-form">
                  <div className="mjb-business-toolbar">
                    <VoiceOutput key={active.id} locale={locale} text={active.questionText} />
                    <VoiceInput
                      key={active.id}
                      locale={locale}
                      onTranscript={(text) =>
                        setAnswer((current) => (current ? `${current}\n${text}` : text))
                      }
                    />
                  </div>
                  <Field label={t("business.answer")}>
                    <Textarea
                      rows={6}
                      value={answer}
                      onChange={(event) => setAnswer(event.target.value)}
                    />
                  </Field>
                  {active.questionKind === "role-task" && (
                    <Field label={t("business.roleTaskFollowUps")}>
                      <Textarea
                        rows={3}
                        value={followUps}
                        onChange={(event) => setFollowUps(event.target.value)}
                        placeholder={t("business.roleTaskFollowUpsHint")}
                      />
                    </Field>
                  )}
                  <div className="mjb-business-toolbar">
                    {active.status === "pending" && (
                      <Button
                        variant="secondary"
                        onClick={() => void extendedIpc.training.start(active.id).then(setActive)}
                      >
                        {t("business.startTraining")}
                      </Button>
                    )}
                    <Button variant="primary" loading={busy} onClick={() => void evaluate()}>
                      {active.questionKind === "role-task"
                        ? t("business.roleTaskSubmit")
                        : t("business.submitTraining")}
                    </Button>
                  </div>
                  {!providerId && <p className="mjb-note" data-tone="warning">{t("business.noProvider")}</p>}
                </div>
              )}
              {active.status === "completed" && active.questionKind === "role-task" && (
                <div>
                  {roleResultBusy ? (
                    <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
                  ) : roleResult ? (
                    <RoleTaskResultView result={roleResult} />
                  ) : (
                    <p className="mjb-note" data-tone="warning">{t("business.roleResultMissing")}</p>
                  )}
                  <Button variant="ghost" loading={reportBusy} onClick={() => void openReport(active.id)}>
                    {t("business.viewReport")}
                  </Button>
                </div>
              )}
              {active.status === "completed" && active.questionKind !== "role-task" && (
                <div>
                  <p className="mjb-business-score">{active.postScore} <span className="mjb-business-muted">/ 100</span></p>
                  <p>{active.feedback}</p>
                  <p className="mjb-business-muted">{active.nextAction}</p>
                  <Button
                    variant="secondary"
                    onClick={() => void extendedIpc.training.retest(active.id).then((task) => { void openTask(task); void load(); })}
                  >
                    {t("business.retest")}
                  </Button>
                  <Button
                    variant="secondary"
                    loading={variantBusy}
                    disabled={!providerId}
                    onClick={() => void generateVariant()}
                  >
                    {t("business.variantGenerate")}
                  </Button>
                  {!providerId && (
                    <p className="mjb-note" data-tone="warning">{t("business.variantProviderHint")}</p>
                  )}
                  <Button variant="ghost" loading={reportBusy} onClick={() => void openReport(active.id)}>
                    {t("business.viewReport")}
                  </Button>
                </div>
              )}
            </section>
          )}

          <section className="mjb-section" aria-labelledby="training-list">
            <h2 id="training-list" className="mjb-section-title">{t("business.trainingTitle")}</h2>
            {tasks.length === 0 ? (
              <EmptyState title={t("business.trainingEmpty")} description={t("business.trainingDescription")} />
            ) : (
              <ul className="mjb-ui-list">
                {tasks.map((task) => (
                  <li className="mjb-ui-list-item" key={task.id}>
                    <div>
                      <strong>{task.title}</strong>
                      <p className="mjb-business-muted">
                        {skillLabel(t, task.skillKey)} · {statusLabel(t, task.status)} · {difficultyLabel(t, task.difficulty)}
                        {task.questionKind === "role-task" ? ` · ${t("business.roleTaskLabel")}` : ""}
                        {task.status === "completed" ? ` · ${task.postScore} / 100` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      onClick={() =>
                        void extendedIpc.training.get(task.id).then((value) => openTask(value))
                      }
                    >
                      {t("business.edit")}
                    </Button>
                    {task.status === "completed" && (
                      <Button size="sm" variant="ghost" onClick={() => void openReport(task.id)}>
                        {t("business.viewReport")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="training-skills">
            <h2 id="training-skills" className="mjb-section-title">{t("business.growthTitle")}</h2>
            {skills.length === 0 ? (
              <p className="mjb-business-muted">{t("business.growthEmpty")}</p>
            ) : (
              <table className="mjb-ui-table">
                <caption className="mjb-ui-visually-hidden">{t("business.growthTitle")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("business.skill")}</th>
                    <th scope="col">{t("business.trainingScore")}</th>
                    <th scope="col">{t("business.level")}</th>
                    <th scope="col">{t("business.coachEvidence")}</th>
                  </tr>
                </thead>
                <tbody>
                  {skills.map((skill) => (
                    <tr key={skill.skillKey}>
                      <td>{skillLabel(t, skill.skillKey)}</td>
                      <td>{skill.score}</td>
                      <td>{levelLabel(t, skill.level)}</td>
                      <td>{skill.evidenceCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <Sheet open={report !== null} onClose={() => setReport(null)} title={report?.title ?? t("business.reportTitle")}>
        {report && <ReportView report={report} />}
      </Sheet>
    </div>
  );
}
