import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, RotateCcw, SkipForward } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorFeedback } from "@/components/ui/error-state";
import { LoadingState } from "@/components/ui/loading-state";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { localizedError, useI18n } from "@/i18n";
import {
  businessIpc,
  isTauri,
  type Mission,
  type MissionStepKind,
  type MissionStepStatus,
  type SaveMissionInput,
} from "@/services/ipc";

interface DraftStep {
  key: string;
  id?: string;
  title: string;
  description: string;
  kind: MissionStepKind;
  taskId: string;
  status: MissionStepStatus;
}

interface MissionDraft {
  date: string;
  title: string;
  summary: string;
  steps: DraftStep[];
}

const KINDS: MissionStepKind[] = ["training", "review", "mock", "prep"];
const STATUSES: MissionStepStatus[] = ["pending", "done", "skipped"];

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

function keyOf(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function toDraft(mission: Mission): MissionDraft {
  return {
    date: mission.date,
    title: mission.title,
    summary: mission.summary,
    steps: mission.steps.map((step) => ({
      key: step.id,
      id: step.id,
      title: step.title,
      description: step.description,
      kind: step.kind,
      taskId: step.taskId,
      status: step.status,
    })),
  };
}

function emptyDraft(date: string, title: string): MissionDraft {
  return {
    date,
    title,
    summary: "",
    steps: [
      {
        key: keyOf(),
        title: "",
        description: "",
        kind: "training",
        taskId: "",
        status: "pending",
      },
    ],
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function MissionPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<MissionDraft | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const enabled = isTauri();

  const today = useQuery({
    queryKey: ["mission", "today"],
    queryFn: () => businessIpc.mission.today(),
    enabled,
  });
  const history = useQuery({
    queryKey: ["mission", "list"],
    queryFn: () => businessIpc.mission.list(30),
    enabled,
  });
  const selected = useQuery({
    queryKey: ["mission", selectedId],
    queryFn: () => businessIpc.mission.get(selectedId as string),
    enabled: enabled && Boolean(selectedId),
  });
  const mission = selectedId ? selected.data : today.data;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["mission"] });
  };

  const suggest = useMutation({
    mutationFn: () => businessIpc.mission.suggest(),
    onSuccess: (created) => {
      setActionError(null);
      setSelectedId(created.id);
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error, t("business.missionGenerateFailed"))),
  });

  const toggle = useMutation({
    mutationFn: ({ id, status }: { id: string; status: MissionStepStatus }) =>
      businessIpc.mission.setStep(id, status),
    onSuccess: () => {
      setActionError(null);
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error, t("business.missionStepFailed"))),
  });

  const save = useMutation({
    mutationFn: (input: SaveMissionInput) => businessIpc.mission.save(input),
    onSuccess: (saved) => {
      setActionError(null);
      setEditing(false);
      setDraft(null);
      setSelectedId(saved.date === todayIso() ? null : saved.id);
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error, t("business.missionSaveFailed"))),
  });

  const historyItems = useMemo(
    () => (history.data ?? []).filter((item) => item.id !== mission?.id),
    [history.data, mission?.id],
  );

  const openEditor = () => {
    setActionError(null);
    setDraft(mission ? toDraft(mission) : emptyDraft(todayIso(), t("business.missionDefaultTitle")));
    setEditing(true);
  };

  const updateDraft = (patch: Partial<MissionDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const updateStep = (key: string, patch: Partial<DraftStep>) => {
    setDraft((current) =>
      current
        ? {
            ...current,
            steps: current.steps.map((step) => (step.key === key ? { ...step, ...patch } : step)),
          }
        : current,
    );
  };

  const addStep = () => {
    setDraft((current) =>
      current
        ? {
            ...current,
            steps: [
              ...current.steps,
              {
                key: keyOf(),
                title: "",
                description: "",
                kind: "training",
                taskId: "",
                status: "pending",
              },
            ],
          }
        : current,
    );
  };

  const removeStep = (key: string) => {
    setDraft((current) =>
      current ? { ...current, steps: current.steps.filter((step) => step.key !== key) } : current,
    );
  };

  const submitDraft = () => {
    if (!draft) return;
    const steps = draft.steps
      .map((step) => ({ ...step, title: step.title.trim() }))
      .filter((step) => step.title.length > 0);
    if (!draft.title.trim() || steps.length === 0) {
      setActionError(t("business.missionValidation"));
      return;
    }
    save.mutate({
      date: draft.date,
      title: draft.title.trim(),
      summary: draft.summary.trim(),
      steps: steps.map((step) => ({
        id: step.id ?? null,
        title: step.title,
        description: step.description.trim(),
        kind: step.kind,
        taskId: step.taskId,
        status: step.status,
      })),
    });
  };

  if (!enabled) {
    return (
      <div className="mjb-page">
        <PageHeader title={t("pages.mission.title")} description={t("pages.mission.description")} />
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      </div>
    );
  }

  const loading = today.isLoading || (selectedId !== null && selected.isLoading);
  const loadError = today.error ?? selected.error;

  return (
    <div className="mjb-page">
      <PageHeader
        title={t("pages.mission.title")}
        description={t("pages.mission.description")}
        actions={
          <>
            {selectedId && (
              <Button variant="secondary" onClick={() => setSelectedId(null)}>
                {t("business.missionBackToday")}
              </Button>
            )}
            {mission && (
              <Button variant="secondary" onClick={openEditor}>
                {t("business.missionEdit")}
              </Button>
            )}
            <Button
              variant="primary"
              loading={suggest.isPending}
              onClick={() => suggest.mutate()}
            >
              {mission ? t("business.missionRegenerate") : t("business.missionGenerate")}
            </Button>
          </>
        }
      />

      {actionError && (
        <p className="mjb-note" data-tone="danger" role="alert">
          {actionError}
        </p>
      )}

      {loading ? (
        <LoadingState label={t("common.loading")} />
      ) : loadError ? (
        <ErrorFeedback
          title={t("business.missionLoadFailed")}
          message={messageOf(loadError, t("business.loadFailed"))}
          onRetry={() => {
            void today.refetch();
            if (selectedId) void selected.refetch();
          }}
        />
      ) : !mission ? (
        <EmptyState
          title={t("business.missionEmptyTitle")}
          description={t("business.missionEmptyDescription")}
          action={
            <div className="mjb-mission-empty-actions">
              <Button
                variant="primary"
                loading={suggest.isPending}
                onClick={() => suggest.mutate()}
              >
                {t("business.missionGenerate")}
              </Button>
              <Button variant="secondary" onClick={openEditor}>
                {t("business.missionCreateManual")}
              </Button>
            </div>
          }
        />
      ) : (
        <>
          <section className="mjb-section" aria-labelledby="mission-progress">
            <div className="mjb-mission-heading">
              <div>
                <h2 id="mission-progress" className="mjb-section-title">
                  {mission.title}
                </h2>
                <p className="mjb-note">
                  {mission.date}
                  {mission.summary ? ` · ${mission.summary}` : ""}
                </p>
              </div>
              <span className="mjb-mission-completion" data-status={mission.status}>
                {mission.completion}%
              </span>
            </div>
            <progress
              className="mjb-mission-progress"
              value={mission.completion}
              max={100}
              aria-label={t("business.missionProgress")}
              aria-valuetext={`${mission.completion}%`}
            />
          </section>

          <section className="mjb-section" aria-labelledby="mission-steps">
            <h2 id="mission-steps" className="mjb-section-title">
              {t("business.missionSteps")}
            </h2>
            {mission.steps.length === 0 ? (
              <p className="mjb-note">{t("business.missionNoSteps")}</p>
            ) : (
              <ul className="mjb-mission-steps">
                {mission.steps.map((step) => (
                  <li key={step.id} className="mjb-mission-step" data-status={step.status}>
                    <button
                      type="button"
                      className="mjb-mission-check"
                      aria-label={
                        step.status === "done"
                          ? t("business.missionMarkPending")
                          : t("business.missionMarkDone")
                      }
                      aria-pressed={step.status === "done"}
                      disabled={toggle.isPending}
                      onClick={() =>
                        toggle.mutate({
                          id: step.id,
                          status: step.status === "done" ? "pending" : "done",
                        })
                      }
                    >
                      <Check size={14} aria-hidden />
                    </button>
                    <div className="mjb-mission-step-body">
                      <strong>{step.title}</strong>
                      {step.description && (
                        <p className="mjb-business-muted">{step.description}</p>
                      )}
                      <p className="mjb-business-muted">
                        {t(`business.missionKind_${step.kind}`)} ·{" "}
                        {t(`business.missionStatus_${step.status}`)}
                        {step.taskId && (
                          <>
                            {" · "}
                            <Link to={`/training-center?task=${encodeURIComponent(step.taskId)}`}>
                              {t("business.missionOpenTask")}
                            </Link>
                          </>
                        )}
                      </p>
                    </div>
                    {step.status === "pending" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={<SkipForward size={14} aria-hidden />}
                        disabled={toggle.isPending}
                        onClick={() => toggle.mutate({ id: step.id, status: "skipped" })}
                      >
                        {t("business.missionSkip")}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={<RotateCcw size={14} aria-hidden />}
                        disabled={toggle.isPending}
                        onClick={() => toggle.mutate({ id: step.id, status: "pending" })}
                      >
                        {t("business.missionRestore")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <section className="mjb-section" aria-labelledby="mission-history">
        <h2 id="mission-history" className="mjb-section-title">
          {t("business.missionHistory")}
        </h2>
        {historyItems.length === 0 ? (
          <p className="mjb-note">{t("business.missionNoHistory")}</p>
        ) : (
          <ul className="mjb-ui-list">
            {historyItems.map((item) => (
              <li key={item.id} className="mjb-ui-list-item">
                <div>
                  <strong>{item.title}</strong>
                  <p className="mjb-business-muted">
                    {item.date} · {t("business.missionProgress")} {item.completion}% ·{" "}
                    {t(`business.missionStatus_${item.status === "completed" ? "done" : "pending"}`)}
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => setSelectedId(item.id)}>
                  {t("business.missionView")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog
        open={editing}
        onClose={() => {
          setEditing(false);
          setDraft(null);
        }}
        title={t("business.missionEdit")}
        description={t("business.missionEditDescription")}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                setEditing(false);
                setDraft(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!draft?.title.trim() || !draft.steps.some((step) => step.title.trim())}
              onClick={submitDraft}
            >
              {t("business.missionSave")}
            </Button>
          </>
        }
      >
        {draft && (
          <div className="mjb-mission-editor">
            <Field label={t("business.missionTitle")}>
              <Input
                value={draft.title}
                onChange={(event) => updateDraft({ title: event.target.value })}
              />
            </Field>
            <Field label={t("business.missionSummary")} hint={t("business.missionSummaryHint")}>
              <Textarea
                rows={2}
                value={draft.summary}
                onChange={(event) => updateDraft({ summary: event.target.value })}
              />
            </Field>
            <div className="mjb-mission-editor-steps">
              {draft.steps.map((step, index) => (
                <div className="mjb-mission-editor-step" key={step.key}>
                  <Field label={`${t("business.missionStepTitle")} ${index + 1}`}>
                    <Input
                      value={step.title}
                      onChange={(event) => updateStep(step.key, { title: event.target.value })}
                    />
                  </Field>
                  <Field label={t("business.missionStepDescription")}>
                    <Input
                      value={step.description}
                      onChange={(event) =>
                        updateStep(step.key, { description: event.target.value })
                      }
                    />
                  </Field>
                  <div className="mjb-mission-editor-row">
                    <Field label={t("business.missionKind")}>
                      <Select
                        value={step.kind}
                        options={KINDS.map((kind) => ({
                          value: kind,
                          label: t(`business.missionKind_${kind}`),
                        }))}
                        onChange={(event) =>
                          updateStep(step.key, { kind: event.target.value as MissionStepKind })
                        }
                      />
                    </Field>
                    <Field label={t("business.missionStatus")}>
                      <Select
                        value={step.status}
                        options={STATUSES.map((status) => ({
                          value: status,
                          label: t(`business.missionStatus_${status}`),
                        }))}
                        onChange={(event) =>
                          updateStep(step.key, {
                            status: event.target.value as MissionStepStatus,
                          })
                        }
                      />
                    </Field>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeStep(step.key)}
                      aria-label={`${t("business.missionRemoveStep")} ${index + 1}`}
                    >
                      {t("business.missionRemoveStep")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <Button variant="secondary" size="sm" onClick={addStep}>
              {t("business.missionAddStep")}
            </Button>
          </div>
        )}
      </Dialog>
    </div>
  );
}