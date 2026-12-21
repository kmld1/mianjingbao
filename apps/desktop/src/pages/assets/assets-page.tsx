import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ScheduleDialog } from "@/coach/practice";
import { PageHeader } from "@/components/ui/page-header";
import { ModelSetupNotice } from "@/components/business/model-source-field";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog } from "@/components/ui/dialog";
import { MetadataList } from "@/components/ui/metadata-list";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sheet } from "@/components/ui/sheet";
import { RoleTaskResultView } from "@/components/business/role-task-result";
import { localizedError, useI18n } from "@/i18n";
import { difficultyLabel, skillLabel } from "@/i18n/labels";
import {
  businessIpc,
  IpcError,
  isTauri,
  type CompanyProfile,
  type EvidenceOption,
  type FailureDebrief,
  type InterviewOutcome,
  type AiSettings,
  type LegacyLocalImport,
  type ReadinessSnapshot,
  type RoleTask,
  type RoleTaskResult,
  type SaveCompanyInput,
  type SaveDebriefInput,
  type SaveOutcomeInput,
  type SaveSprintInput,
  type SaveStarStoryInput,
  type SprintPlan,
  type StarStory,
} from "@/services/ipc";

type Tab = "sprint" | "outcome" | "debrief" | "roleTask" | "company" | "story" | "readiness" | "legacy";

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function displayTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];
}

function safeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return [];
  }
}

function pickText(detail: Record<string, unknown>, base: string, locale: string): string {
  const en = detail[`${base}En`];
  const zh = detail[`${base}Zh`];
  const primary = locale === "en" ? en : zh;
  const secondary = locale === "en" ? zh : en;
  return String(primary ?? secondary ?? detail[base] ?? "");
}

function linesOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (typeof item === "string") return [item];
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        return [record.question, record.riskPoint, record.item, record.title]
          .filter((entry): entry is string => typeof entry === "string" && Boolean(entry.trim()));
      }
      return [];
    });
  }
  return [];
}

const emptySprint: SaveSprintInput = {
  id: null,
  company: "",
  role: "",
  summary: "",
  status: "draft",
};

const emptyOutcome: SaveOutcomeInput = {
  id: null,
  company: "",
  role: "",
  round: "",
  outcome: "pending",
  summary: "",
};

const emptyDebrief: SaveDebriefInput = {
  id: null,
  company: "",
  role: "",
  round: "",
  result: "rejected",
  summary: "",
};

const emptyCompany: SaveCompanyInput = {
  id: null,
  companyName: "",
  industry: "",
  credibility: "unverified",
};

const emptyStory: SaveStarStoryInput = {
  id: null,
  title: "",
  situation: "",
  task: "",
  action: "",
  result: "",
  tags: [],
  source: "manual",
};

export function AssetsPage() {
  const [drill, setDrill] = useState<{source: "debrief" | "outcome"; id: string; quote: string}>();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => searchParams.get("view") === "legacy" ? "legacy" : "sprint");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sprints, setSprints] = useState<SprintPlan[]>([]);
  const [outcomes, setOutcomes] = useState<InterviewOutcome[]>([]);
  const [debriefs, setDebriefs] = useState<FailureDebrief[]>([]);
  const [roleTasks, setRoleTasks] = useState<RoleTask[]>([]);
  const [roleHistory, setRoleHistory] = useState<Record<string, RoleTaskResult[]>>({});
  const [roleHistoryOpen, setRoleHistoryOpen] = useState<RoleTask | null>(null);
  const [roleHistoryBusy, setRoleHistoryBusy] = useState<string | null>(null);
  const [removeRoleTask, setRemoveRoleTask] = useState<RoleTask | null>(null);
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [stories, setStories] = useState<StarStory[]>([]);
  const [readiness, setReadiness] = useState<ReadinessSnapshot[]>([]);
  const [imports, setImports] = useState<LegacyLocalImport[]>([]);

  const [sprint, setSprint] = useState<SaveSprintInput>(emptySprint);
  const [outcome, setOutcome] = useState<SaveOutcomeInput>(emptyOutcome);
  const [removeOutcome, setRemoveOutcome] = useState<InterviewOutcome | null>(null);
  const [outcomeExtra, setOutcomeExtra] = useState({ questionsAsked: "", stuckPoints: "", officialFeedback: "" });
  const [debrief, setDebrief] = useState<SaveDebriefInput>(emptyDebrief);
  const [debriefExtra, setDebriefExtra] = useState({ topReason: "", howToRedo: "" });
  const [evidenceOptions, setEvidenceOptions] = useState<EvidenceOption[]>([]);
  const [debriefEvidence, setDebriefEvidence] = useState<string[]>([]);
  const [company, setCompany] = useState<SaveCompanyInput>(emptyCompany);
  const [companyExtra, setCompanyExtra] = useState({ interviewStyle: "", focusPoints: "" });
  const [story, setStory] = useState<SaveStarStoryInput>(emptyStory);
  const [storyTags, setStoryTags] = useState("");
  const [legacyKind, setLegacyKind] = useState("agent_runs");
  const [legacyFile, setLegacyFile] = useState("");
  const [legacyJson, setLegacyJson] = useState("");
  const [projected, setProjected] = useState<Record<string, number> | null>(null);
  const [expandedImport, setExpandedImport] = useState<string | null>(null);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [providerId, setProviderId] = useState("");
  const [storyMaterial, setStoryMaterial] = useState("");
  const [storyBusy, setStoryBusy] = useState(false);

  const load = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const [nextSprints, nextOutcomes, nextDebriefs, nextTasks, nextCompanies, nextStories, nextReadiness, nextImports, aiSettings, nextEvidence] =
        await Promise.all([
          businessIpc.assets.sprints(),
          businessIpc.assets.outcomes(),
          businessIpc.assets.debriefs(),
          businessIpc.assets.roleTasks(),
          businessIpc.assets.companies(),
          businessIpc.assets.stories(),
          businessIpc.assets.readinessSnapshots(),
          businessIpc.assets.localImports(),
          businessIpc.ai.settings(),
          businessIpc.assets.activeEvidence(50),
        ]);
      setSprints(nextSprints);
      setOutcomes(nextOutcomes);
      setDebriefs(nextDebriefs);
      setRoleTasks(nextTasks);
      setCompanies(nextCompanies);
      setStories(nextStories);
      setReadiness(nextReadiness);
      setImports(nextImports);
      setEvidenceOptions(nextEvidence);
      setSettings(aiSettings);
      setProviderId(
        (current) => current || aiSettings.activeProvider || aiSettings.providers[0]?.providerId || "",
      );
      setError(null);
    } catch (caught) {
      setError(messageOf(caught, t("business.assetsLoadFailed")));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const generateStory = async () => {
    if (!providerId || !storyMaterial.trim()) {
      setError(t("business.storyNeedMaterial"));
      return;
    }
    setStoryBusy(true);
    setError(null);
    try {
      const saved = await businessIpc.assets.generateStory({
        providerId,
        requestId: newRequestId(),
        material: storyMaterial.trim(),
        targetRole: "",
      });
      setStory({
        id: saved.id,
        title: saved.title,
        situation: saved.situation,
        task: saved.task,
        action: saved.action,
        result: saved.result,
        tags: saved.tags,
        source: saved.source,
      });
      setStoryTags(saved.tags.join("、"));
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.storyGenerateFailed")));
    } finally {
      setStoryBusy(false);
    }
  };

  const requireProvider = () => {
    if (!providerId) {
      setError(t("business.generateNeedProvider"));
      return false;
    }
    return true;
  };

  const generateSprint = async () => {
    if (!requireProvider()) return;
    if (!sprint.company.trim() || !sprint.role.trim()) {
      setError(t("business.sprintNeedFields"));
      return;
    }
    setBusy("sprint-ai");
    setError(null);
    try {
      const saved = await businessIpc.assets.generateSprint({
        providerId,
        requestId: newRequestId(),
        company: sprint.company.trim(),
        role: sprint.role.trim(),
        biggestWorry: sprint.summary.trim(),
        interviewTime: "",
      });
      setSprint({
        id: saved.id,
        company: saved.company,
        role: saved.role,
        summary: saved.summary,
        status: saved.status,
      });
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.generateFailed")));
    } finally {
      setBusy(null);
    }
  };

  const generateDebrief = async () => {
    if (!requireProvider()) return;
    if (!debrief.summary.trim() && !debriefExtra.topReason.trim()) {
      setError(t("business.debriefNeedMaterial"));
      return;
    }
    setBusy("debrief-ai");
    setError(null);
    try {
      const saved = await businessIpc.assets.generateDebrief({
        providerId,
        requestId: newRequestId(),
        company: debrief.company.trim(),
        role: debrief.role.trim(),
        round: debrief.round.trim(),
        material: [debrief.summary, debriefExtra.topReason, debriefExtra.howToRedo].filter(Boolean).join("\n"),
        evidenceIds: debriefEvidence,
      });
      const detail = objectOf(saved.detail);
      setDebrief({
        id: saved.id,
        company: saved.company,
        role: saved.role,
        round: saved.round,
        result: saved.result,
        summary: saved.summary,
      });
      setDebriefExtra({
        topReason: stringsOf(detail.topReasons)[0] ?? "",
        howToRedo: String(detail.howToRedo ?? ""),
      });
      setDebriefEvidence(stringsOf(detail.evidenceIds));
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.generateFailed")));
    } finally {
      setBusy(null);
    }
  };

  const generateCompany = async () => {
    if (!requireProvider()) return;
    if (!company.companyName.trim()) {
      setError(t("business.companyNeedName"));
      return;
    }
    setBusy("company-ai");
    setError(null);
    try {
      const saved = await businessIpc.assets.generateCompany({
        providerId,
        requestId: newRequestId(),
        companyName: company.companyName.trim(),
        industry: company.industry.trim(),
        material: [companyExtra.interviewStyle, companyExtra.focusPoints].filter(Boolean).join("\n"),
      });
      const detail = objectOf(saved.detail);
      setCompany({
        id: saved.id,
        companyName: saved.companyName,
        industry: saved.industry,
        credibility: saved.credibility,
      });
      setCompanyExtra({
        interviewStyle: String(detail.interviewStyle ?? ""),
        focusPoints: stringsOf(detail.focusPoints).join("、"),
      });
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.generateFailed")));
    } finally {
      setBusy(null);
    }
  };

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await action();
      await load();
      return true;
    } catch (caught) {
      setError(messageOf(caught, t("business.assetsSaveFailed")));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const openRoleHistory = async (item: RoleTask) => {
    setRoleHistoryBusy(item.id);
    setError(null);
    try {
      const results = await businessIpc.assets.roleTaskResults(item.id, 50);
      setRoleHistory((current) => ({ ...current, [item.id]: results }));
      setRoleHistoryOpen(item);
    } catch (caught) {
      setError(messageOf(caught, t("business.loadFailed")));
    } finally {
      setRoleHistoryBusy(null);
    }
  };

  if (!isTauri()) {
    return (
      <div className="mjb-page">
        <PageHeader title={t("pages.assets.title")} description={t("pages.assets.description")} />
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      </div>
    );
  }

  return (
    <div className="mjb-page">
      {drill && <ScheduleDialog source={drill.source} sourceId={drill.id} initial={drill.quote}
        title={t("desktop.practiceThisSetback")} onClose={() => setDrill(undefined)} />}
      <PageHeader title={t("pages.assets.title")} description={t("pages.assets.description")} />
      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}

      <SegmentedControl
        className="mjb-asset-categories"
        label={t("pages.assets.title")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "sprint", label: t("business.assetTabSprint") },
          { value: "outcome", label: t("business.assetTabOutcome") },
          { value: "debrief", label: t("business.assetTabDebrief") },
          { value: "roleTask", label: t("business.assetTabRoleTask") },
          { value: "company", label: t("business.assetTabCompany") },
          { value: "story", label: t("business.assetTabStory") },
          { value: "readiness", label: t("business.assetTabReadiness") },
          { value: "legacy", label: t("business.assetTabLegacy") },
        ]}
      />

      <div className="mjb-business-toolbar">
        {settings?.providers.length === 0 ? <ModelSetupNotice /> : <Field label={t("business.selectProvider")}>
          <Select
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
            options={[
              { value: "", label: t("business.generateNeedProvider") },
              ...(settings?.providers ?? []).map((provider) => ({
                value: provider.providerId,
                label: `${provider.providerId} · ${provider.model}`,
              })),
            ]}
          />
        </Field>}
      </div>

      {tab === "sprint" && (
        <section className="mjb-section" aria-labelledby="assets-sprint">
          <h2 id="assets-sprint" className="mjb-section-title">{t("business.sprintTitle")}</h2>
          <p className="mjb-business-muted">{t("business.sprintDescription")}</p>
          {sprints.length === 0 ? (
            <p className="mjb-business-muted">{t("business.sprintEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {sprints.map((item) => {
                const plan = objectOf(item.plan);
                const questions = linesOf(plan.mustPracticeQuestions ?? plan.mustPractice);
                return (
                  <li className="mjb-ui-list-item" key={item.id}>
                    <div>
                      <strong>{item.company} · {item.role}</strong>
                      <p className="mjb-business-muted">
                        {t(`business.sprintStatus_${item.status}`)} · {displayTime(item.updatedAt)}{item.legacySource ? ` · ${item.legacySource}` : ""}
                      </p>
                      <p>{item.summary || String(plan.sprintSummary ?? "")}</p>
                      {questions.length > 0 && (
                        <ul>
                          {questions.slice(0, 5).map((question) => <li key={question}>{question}</li>)}
                        </ul>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setSprint({
                        id: item.id,
                        company: item.company,
                        role: item.role,
                        summary: item.summary,
                        status: item.status,
                      })}
                    >
                      {t("business.edit")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.company")}>
              <Input value={sprint.company} onChange={(event) => setSprint({ ...sprint, company: event.target.value })} />
            </Field>
            <Field label={t("business.position")}>
              <Input value={sprint.role} onChange={(event) => setSprint({ ...sprint, role: event.target.value })} />
            </Field>
            <Field label={t("business.sprintSummary")}>
              <Textarea rows={2} value={sprint.summary}
                onChange={(event) => setSprint({ ...sprint, summary: event.target.value })} />
            </Field>
            <Field label={t("business.missionStatus")}>
              <Select
                value={sprint.status}
                onChange={(event) => setSprint({ ...sprint, status: event.target.value as SaveSprintInput["status"] })}
                options={(["draft", "active", "completed", "archived"] as const).map((status) => ({
                  value: status, label: t(`business.sprintStatus_${status}`),
                }))}
              />
            </Field>
            <div className="mjb-business-toolbar">
              <Button
                variant="primary"
                loading={busy === "sprint"}
                disabled={!sprint.company.trim() || !sprint.role.trim()}
                onClick={() => void run("sprint", async () => {
                  const saved = await businessIpc.assets.saveSprint(sprint);
                  setSprint({ ...emptySprint, id: null });
                  return saved;
                })}
              >
                {sprint.id ? t("business.assetUpdate") : t("business.assetCreate")}
              </Button>
              {sprint.id && <Button variant="ghost" onClick={() => setSprint(emptySprint)}>{t("business.cancel")}</Button>}
              <Button
                variant="secondary"
                loading={busy === "sprint-ai"}
                disabled={!providerId || !sprint.company.trim() || !sprint.role.trim()}
                onClick={() => void generateSprint()}
              >
                {t("business.sprintGenerate")}
              </Button>
            </div>
          </div>
        </section>
      )}

      {tab === "outcome" && (
        <section className="mjb-section" aria-labelledby="assets-outcome">
          <h2 id="assets-outcome" className="mjb-section-title">{t("business.outcomeTitle")}</h2>
          <p className="mjb-business-muted">{t("business.outcomeDescription")}</p>
          {outcomes.length === 0 ? (
            <p className="mjb-business-muted">{t("business.outcomeEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {outcomes.map((item) => (
                <li className="mjb-ui-list-item" key={item.id}>
                  <div>
                    <strong>{item.company} · {item.role} {item.round ? `· ${item.round}` : ""}</strong>
                    <p className="mjb-business-muted">
                      {t(`business.outcomeStatus_${item.outcome}`)} · {item.summary || "—"} · {displayTime(item.createdAt)}
                    </p>
                  </div>
                  <div className="mjb-business-actions">
                    {item.summary && <Button size="sm" onClick={() => setDrill({source: "outcome", id: item.id, quote: item.summary.slice(0,600)})}>
                      {t("desktop.reviewTomorrow")}
                    </Button>}
                    <Button variant="ghost" size="sm" onClick={() => {
                      setOutcome({ id: item.id, company: item.company, role: item.role, round: item.round,
                        outcome: item.outcome, summary: item.summary, detail: item.detail });
                      const detail = objectOf(item.detail);
                      setOutcomeExtra({
                        questionsAsked: String(detail.questionsAsked ?? ""),
                        stuckPoints: String(detail.stuckPoints ?? ""),
                        officialFeedback: String(detail.officialFeedback ?? ""),
                      });
                    }}>{t("business.edit")}</Button>
                    <Button variant="ghost" size="sm" onClick={() => setRemoveOutcome(item)}>
                      {t("business.delete")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.company")}><Input value={outcome.company} onChange={(event) => setOutcome({ ...outcome, company: event.target.value })} /></Field>
            <Field label={t("business.position")}><Input value={outcome.role} onChange={(event) => setOutcome({ ...outcome, role: event.target.value })} /></Field>
            <Field label={t("business.outcomeRound")}><Input value={outcome.round} onChange={(event) => setOutcome({ ...outcome, round: event.target.value })} /></Field>
            <Field label={t("business.outcomeResult")}>
              <Select value={outcome.outcome} onChange={(event) => setOutcome({ ...outcome, outcome: event.target.value })}
                options={["pending", "offer", "rejected", "withdrawn", "unknown"].map((value) => ({ value, label: t(`business.outcomeStatus_${value}`) }))} />
            </Field>
            <Field label={t("business.outcomeSummary")}><Input value={outcome.summary} onChange={(event) => setOutcome({ ...outcome, summary: event.target.value })} /></Field>
            <Field label={t("business.outcomeQuestions")}><Input value={outcomeExtra.questionsAsked} onChange={(event) => setOutcomeExtra({ ...outcomeExtra, questionsAsked: event.target.value })} /></Field>
            <Field label={t("business.outcomeStuck")}><Input value={outcomeExtra.stuckPoints} onChange={(event) => setOutcomeExtra({ ...outcomeExtra, stuckPoints: event.target.value })} /></Field>
            <Field label={t("business.outcomeFeedback")}><Input value={outcomeExtra.officialFeedback} onChange={(event) => setOutcomeExtra({ ...outcomeExtra, officialFeedback: event.target.value })} /></Field>
            <div className="mjb-business-toolbar">
              <Button variant="primary" loading={busy === "outcome"}
                disabled={!outcome.company.trim() || !outcome.role.trim()}
                onClick={() => void run("outcome", async () => {
                  const saved = await businessIpc.assets.saveOutcome({
                    ...outcome, detail: { ...objectOf(outcome.detail), ...outcomeExtra },
                  });
                  setOutcome(emptyOutcome);
                  setOutcomeExtra({ questionsAsked: "", stuckPoints: "", officialFeedback: "" });
                  return saved;
                })}>
                {outcome.id ? t("business.assetUpdate") : t("business.assetCreate")}
              </Button>
              {outcome.id && <Button variant="ghost" onClick={() => setOutcome(emptyOutcome)}>{t("business.cancel")}</Button>}
            </div>
          </div>
          <Dialog open={Boolean(removeOutcome)} tone="danger" title={t("business.deleteOutcome")}
            description={t("business.deleteOutcomeDescription")}
            onClose={() => { if (busy !== "delete-outcome") setRemoveOutcome(null); }}
            footer={<>
              <Button disabled={busy === "delete-outcome"} onClick={() => setRemoveOutcome(null)}>{t("common.cancel")}</Button>
              <Button variant="danger" loading={busy === "delete-outcome"} onClick={() => {
                if (!removeOutcome) return;
                void run("delete-outcome", async () => {
                  await businessIpc.assets.deleteOutcome(removeOutcome.id);
                  if (outcome.id === removeOutcome.id) {
                    setOutcome(emptyOutcome);
                    setOutcomeExtra({ questionsAsked: "", stuckPoints: "", officialFeedback: "" });
                  }
                  setRemoveOutcome(null);
                });
              }}>{t("business.delete")}</Button>
            </>}>
            {removeOutcome && <p>{removeOutcome.company} · {removeOutcome.role}</p>}
            {error && <p className="mjb-note" role="alert">{error}</p>}
          </Dialog>
        </section>
      )}

      {tab === "debrief" && (
        <section className="mjb-section" aria-labelledby="assets-debrief">
          <h2 id="assets-debrief" className="mjb-section-title">{t("business.debriefTitle")}</h2>
          <p className="mjb-business-muted">{t("business.debriefDescription")}</p>
          {debriefs.length === 0 ? (
            <p className="mjb-business-muted">{t("business.debriefEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {debriefs.map((item) => (
                <li className="mjb-ui-list-item" key={item.id}>
                  <div>
                    <strong>{item.company || "—"} · {item.role || "—"} {item.round ? `· ${item.round}` : ""}</strong>
                    <p className="mjb-business-muted">
                      {t(`business.debriefStatus_${item.result}`)} · {item.summary || "—"} · {displayTime(item.createdAt)}
                    </p>
                  </div>
                  <div className="mjb-business-actions">
                    {item.summary && <Button size="sm" onClick={() => setDrill({source: "debrief", id: item.id, quote: item.summary.slice(0,600)})}>
                      {t("desktop.reviewTomorrow")}
                    </Button>}
                    <Button variant="ghost" size="sm" loading={busy === `memory-${item.id}`}
                      disabled={stringsOf(objectOf(item.detail).evidenceIds).length === 0}
                      title={stringsOf(objectOf(item.detail).evidenceIds).length === 0 ? t("business.debriefNeedEvidence") : undefined}
                      onClick={() => void run(`memory-${item.id}`, () => businessIpc.assets.proposeDebriefMemory(item.id))}>
                      {t("business.debriefProposeMemory")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => {
                      setDebrief({ id: item.id, company: item.company, role: item.role, round: item.round, result: item.result, summary: item.summary });
                      const detail = objectOf(item.detail);
                      setDebriefExtra({
                        topReason: stringsOf(detail.topReasons)[0] ?? "",
                        howToRedo: String(detail.howToRedo ?? ""),
                      });
                      setDebriefEvidence(stringsOf(detail.evidenceIds));
                    }}>{t("business.edit")}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.company")}><Input value={debrief.company} onChange={(event) => setDebrief({ ...debrief, company: event.target.value })} /></Field>
            <Field label={t("business.position")}><Input value={debrief.role} onChange={(event) => setDebrief({ ...debrief, role: event.target.value })} /></Field>
            <Field label={t("business.outcomeRound")}><Input value={debrief.round} onChange={(event) => setDebrief({ ...debrief, round: event.target.value })} /></Field>
            <Field label={t("business.debriefResult")}>
              <Select value={debrief.result} onChange={(event) => setDebrief({ ...debrief, result: event.target.value })}
                options={["rejected", "failed", "unknown"].map((value) => ({ value, label: t(`business.debriefStatus_${value}`) }))} />
            </Field>
            <Field label={t("business.debriefSummary")}><Input value={debrief.summary} onChange={(event) => setDebrief({ ...debrief, summary: event.target.value })} /></Field>
            <Field label={t("business.debriefTopReason")}><Input value={debriefExtra.topReason} onChange={(event) => setDebriefExtra({ ...debriefExtra, topReason: event.target.value })} /></Field>
            <Field label={t("business.debriefRedo")}><Input value={debriefExtra.howToRedo} onChange={(event) => setDebriefExtra({ ...debriefExtra, howToRedo: event.target.value })} /></Field>
            <fieldset className="mjb-business-form">
              <legend className="mjb-ui-field-label">{t("business.debriefEvidence")}</legend>
              <p className="mjb-business-muted">{t("business.debriefEvidenceHint")}</p>
              {evidenceOptions.length === 0 ? (
                <p className="mjb-business-muted">{t("business.debriefNoEvidence")}</p>
              ) : (
                evidenceOptions.map((option) => (
                  <label key={option.id}>
                    <input
                      type="checkbox"
                      checked={debriefEvidence.includes(option.id)}
                      onChange={(event) =>
                        setDebriefEvidence((current) =>
                          event.target.checked
                            ? [...current, option.id]
                            : current.filter((id) => id !== option.id),
                        )
                      }
                    />{" "}
                    {option.dimension || "—"} · {option.score} · {option.createdAt}
                  </label>
                ))
              )}
            </fieldset>
            <div className="mjb-business-toolbar">
              <Button variant="primary" loading={busy === "debrief"}
                disabled={!debrief.summary.trim()}
                onClick={() => void run("debrief", async () => {
                  const saved = await businessIpc.assets.saveDebrief({
                    ...debrief,
                    detail: {
                      topReasons: debriefExtra.topReason ? [debriefExtra.topReason] : [],
                      howToRedo: debriefExtra.howToRedo,
                      evidenceIds: debriefEvidence,
                    },
                  });
                  setDebrief(emptyDebrief);
                  setDebriefExtra({ topReason: "", howToRedo: "" });
                  setDebriefEvidence([]);
                  return saved;
                })}>
                {debrief.id ? t("business.assetUpdate") : t("business.assetCreate")}
              </Button>
              {debrief.id && <Button variant="ghost" onClick={() => setDebrief(emptyDebrief)}>{t("business.cancel")}</Button>}
              <Button
                variant="secondary"
                loading={busy === "debrief-ai"}
                disabled={!providerId || (!debrief.summary.trim() && !debriefExtra.topReason.trim())}
                onClick={() => void generateDebrief()}
              >
                {t("business.debriefGenerate")}
              </Button>
            </div>
          </div>
        </section>
      )}

      {tab === "roleTask" && (
        <section className="mjb-section" aria-labelledby="assets-role-task">
          <h2 id="assets-role-task" className="mjb-section-title">{t("business.roleTaskTitle")}</h2>
          <p className="mjb-business-muted">{t("business.roleTaskDescription")}</p>
          {roleTasks.length === 0 ? (
            <p className="mjb-business-muted">{t("business.roleTaskEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {roleTasks.map((item) => {
                const detail = objectOf(item.detail);
                const scenario = pickText(detail, "scenario", locale);
                const goal = pickText(detail, "businessGoal", locale);
                const known = pickText(detail, "knownInfo", locale);
                const constraints = pickText(detail, "constraints", locale);
                const output = pickText(detail, "outputReq", locale);
                const dimensions = Array.isArray(detail.scoreDimensions)
                  ? stringsOf(detail.scoreDimensions)
                  : stringsOf(safeJson(detail.scoreDimensions));
                return (
                  <li className="mjb-ui-list-item" key={item.id}>
                    <div>
                      <strong>{pickText(detail, "title", locale) || item.title}</strong>
                      <p className="mjb-business-muted">
                        {skillLabel(t, item.roleKey)} · {item.taskType || "—"} · {difficultyLabel(t, item.difficulty)}
                        {item.builtin ? ` · ${t("business.roleTaskBuiltin")}` : ""}
                        {item.legacySource ? ` · ${item.legacySource}` : ""}
                      </p>
                      <p className="mjb-business-muted">{scenario}</p>
                      <details className="mjb-role-task-detail">
                        <summary>{t("business.roleTaskDetail")}</summary>
                        {goal && <p>{t("business.roleTaskGoal")}：{goal}</p>}
                        {known && <p>{t("business.roleTaskKnown")}：{known}</p>}
                        {constraints && <p>{t("business.roleTaskConstraints")}：{constraints}</p>}
                        {output && <p>{t("business.roleTaskOutput")}：{output}</p>}
                        {dimensions.length > 0 && (
                          <p className="mjb-business-muted">
                            {t("business.roleTaskDimensions")}：{dimensions.join(" · ")}
                          </p>
                        )}
                        <p className="mjb-business-muted">
                          {t("business.roleTaskRubric")}：{item.builtin ? "role_task.core.v1" : t("business.roleTaskRubricLegacy")}
                        </p>
                      </details>
                    </div>
                    <div className="mjb-business-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy === `task-${item.id}`}
                        onClick={() =>
                          void run(`task-${item.id}`, async () => {
                            const task = await businessIpc.assets.startRoleTask(item.id, locale);
                            navigate(`/training-center?task=${encodeURIComponent(task.id)}`);
                            return task;
                          })
                        }
                      >
                        {t("business.roleTaskStart")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={roleHistoryBusy === item.id}
                        onClick={() => void openRoleHistory(item)}
                      >
                        {t("business.roleTaskHistory")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setRemoveRoleTask(item)}>
                        {t("business.roleTaskDelete")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Dialog
            open={Boolean(removeRoleTask)}
            tone="danger"
            title={t("business.roleTaskDelete")}
            description={t("business.roleTaskDeleteDescription")}
            onClose={() => setRemoveRoleTask(null)}
            footer={
              <>
                <Button onClick={() => setRemoveRoleTask(null)}>{t("common.cancel")}</Button>
                <Button
                  variant="danger"
                  loading={busy === "delete-role-task"}
                  onClick={() => {
                    if (!removeRoleTask) return;
                    void run("delete-role-task", async () => {
                      await businessIpc.assets.deleteRoleTask(removeRoleTask.id);
                      setRemoveRoleTask(null);
                      return null;
                    });
                  }}
                >
                  {t("business.delete")}
                </Button>
              </>
            }
          >
            {removeRoleTask && <p>{removeRoleTask.title}</p>}
          </Dialog>
          <Sheet
            open={Boolean(roleHistoryOpen)}
            onClose={() => setRoleHistoryOpen(null)}
            title={`${t("business.roleTaskHistory")} · ${roleHistoryOpen?.title ?? ""}`}
          >
            {roleHistoryOpen && (roleHistory[roleHistoryOpen.id]?.length ?? 0) === 0 ? (
              <p className="mjb-business-muted">{t("business.roleTaskHistoryEmpty")}</p>
            ) : (
              roleHistoryOpen &&
              (roleHistory[roleHistoryOpen.id] ?? []).map((result) => (
                <details key={result.id} className="mjb-role-task-history-item">
                  <summary>
                    {displayTime(result.createdAt)} · {result.totalScore} / 100
                  </summary>
                  <RoleTaskResultView result={result} />
                </details>
              ))
            )}
          </Sheet>
        </section>
      )}

      {tab === "company" && (
        <section className="mjb-section" aria-labelledby="assets-company">
          <h2 id="assets-company" className="mjb-section-title">{t("business.companyTitle")}</h2>
          <p className="mjb-business-muted">{t("business.companyDescription")}</p>
          {companies.length === 0 ? (
            <p className="mjb-business-muted">{t("business.companyEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {companies.map((item) => {
                const detail = objectOf(item.detail);
                return (
                  <li className="mjb-ui-list-item" key={item.id}>
                    <div>
                      <strong>{item.companyName}</strong>
                      <p className="mjb-business-muted">{item.industry || "—"} · {item.credibility} · {displayTime(item.updatedAt)}</p>
                      <p className="mjb-business-muted">{String(detail.interviewStyle ?? "")}</p>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => {
                      setCompany({ id: item.id, companyName: item.companyName, industry: item.industry, credibility: item.credibility });
                      setCompanyExtra({
                        interviewStyle: String(detail.interviewStyle ?? ""),
                        focusPoints: stringsOf(detail.focusPoints).join("、"),
                      });
                    }}>{t("business.edit")}</Button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.companyName")}><Input value={company.companyName} onChange={(event) => setCompany({ ...company, companyName: event.target.value })} /></Field>
            <Field label={t("business.careerGoalIndustry")}><Input value={company.industry} onChange={(event) => setCompany({ ...company, industry: event.target.value })} /></Field>
            <Field label={t("business.companyCredibility")}>
              <Select value={company.credibility} onChange={(event) => setCompany({ ...company, credibility: event.target.value })}
                options={["unverified", "low", "medium", "high"].map((value) => ({ value, label: value }))} />
            </Field>
            <Field label={t("business.companyStyle")}><Input value={companyExtra.interviewStyle} onChange={(event) => setCompanyExtra({ ...companyExtra, interviewStyle: event.target.value })} /></Field>
            <Field label={t("business.companyFocus")}><Input value={companyExtra.focusPoints} onChange={(event) => setCompanyExtra({ ...companyExtra, focusPoints: event.target.value })} /></Field>
            <div className="mjb-business-toolbar">
              <Button variant="primary" loading={busy === "company"}
                disabled={!company.companyName.trim()}
                onClick={() => void run("company", async () => {
                  const saved = await businessIpc.assets.saveCompany({
                    ...company,
                    detail: {
                      interviewStyle: companyExtra.interviewStyle,
                      focusPoints: companyExtra.focusPoints.split(/[、,，]/).map((value) => value.trim()).filter(Boolean),
                    },
                  });
                  setCompany(emptyCompany);
                  setCompanyExtra({ interviewStyle: "", focusPoints: "" });
                  return saved;
                })}>
                {company.id ? t("business.assetUpdate") : t("business.assetCreate")}
              </Button>
              {company.id && <Button variant="ghost" onClick={() => setCompany(emptyCompany)}>{t("business.cancel")}</Button>}
              <Button
                variant="secondary"
                loading={busy === "company-ai"}
                disabled={!providerId || !company.companyName.trim()}
                onClick={() => void generateCompany()}
              >
                {t("business.companyGenerate")}
              </Button>
            </div>
          </div>
        </section>
      )}

      {tab === "story" && (
        <section className="mjb-section" aria-labelledby="assets-story">
          <h2 id="assets-story" className="mjb-section-title">{t("business.storyTitle")}</h2>
          <p className="mjb-business-muted">{t("business.storyDescription")}</p>
          {stories.length === 0 ? (
            <p className="mjb-business-muted">{t("business.storyEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {stories.map((item) => (
                <li className="mjb-ui-list-item" key={item.id}>
                  <div>
                    <strong>{item.title}</strong>
                    <p className="mjb-business-muted">{item.source} · {item.tags.join("、") || t("business.storyNoTags")} · {displayTime(item.updatedAt)}</p>
                    <p className="mjb-business-muted">S: {item.situation} · T: {item.task}</p>
                    <p className="mjb-business-muted">A: {item.action} · R: {item.result}</p>
                  </div>
                  <div className="mjb-business-actions">
                    <Button variant="ghost" size="sm" onClick={() => {
                      setStory({ id: item.id, title: item.title, situation: item.situation, task: item.task, action: item.action, result: item.result, tags: item.tags, source: item.source });
                      setStoryTags(item.tags.join("、"));
                    }}>{t("business.edit")}</Button>
                    <Button variant="ghost" size="sm" loading={busy === `story-del-${item.id}`}
                      onClick={() => void run(`story-del-${item.id}`, () => businessIpc.assets.deleteStory(item.id))}>
                      {t("business.delete")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.storyMaterial")} hint={t("business.storyMaterialHint")}>
              <Textarea
                rows={4}
                value={storyMaterial}
                onChange={(event) => setStoryMaterial(event.target.value)}
              />
            </Field>
            <Field label={t("business.selectProvider")}>
              <Select
                value={providerId}
                onChange={(event) => setProviderId(event.target.value)}
                options={(settings?.providers ?? []).map((provider) => ({
                  value: provider.providerId,
                  label: `${provider.providerId} · ${provider.model}`,
                }))}
              />
            </Field>
            <div className="mjb-business-toolbar">
              <Button
                variant="secondary"
                loading={storyBusy}
                disabled={!providerId || !storyMaterial.trim()}
                onClick={() => void generateStory()}
              >
                {t("business.storyGenerate")}
              </Button>
            </div>
            <Field label={t("business.storyName")}><Input value={story.title} onChange={(event) => setStory({ ...story, title: event.target.value })} /></Field>
            <Field label={t("business.storySituation")}><Textarea rows={2} value={story.situation} onChange={(event) => setStory({ ...story, situation: event.target.value })} /></Field>
            <Field label={t("business.storyTask")}><Textarea rows={2} value={story.task} onChange={(event) => setStory({ ...story, task: event.target.value })} /></Field>
            <Field label={t("business.storyAction")}><Textarea rows={2} value={story.action} onChange={(event) => setStory({ ...story, action: event.target.value })} /></Field>
            <Field label={t("business.storyResult")}><Textarea rows={2} value={story.result} onChange={(event) => setStory({ ...story, result: event.target.value })} /></Field>
            <Field label={t("business.storyTags")} hint={t("business.storyTagsHint")}><Input value={storyTags} onChange={(event) => setStoryTags(event.target.value)} /></Field>
            <div className="mjb-business-toolbar">
              <Button variant="primary" loading={busy === "story"} disabled={!story.title.trim()}
                onClick={() => void run("story", async () => {
                  const saved = await businessIpc.assets.saveStory({
                    ...story,
                    tags: storyTags.split(/[、,，]/).map((value) => value.trim()).filter(Boolean),
                  });
                  setStory(emptyStory);
                  setStoryTags("");
                  return saved;
                })}>
                {story.id ? t("business.assetUpdate") : t("business.assetCreate")}
              </Button>
              {story.id && <Button variant="ghost" onClick={() => setStory(emptyStory)}>{t("business.cancel")}</Button>}
            </div>
          </div>
        </section>
      )}

      {tab === "readiness" && (
        <section className="mjb-section" aria-labelledby="assets-readiness">
          <h2 id="assets-readiness" className="mjb-section-title">{t("business.readinessTitle")}</h2>
          <p className="mjb-business-muted">{t("business.readinessDescription")}</p>
          <div className="mjb-business-toolbar">
            <Button variant="primary" loading={busy === "readiness"}
              onClick={() => void run("readiness", () => businessIpc.assets.computeReadiness())}>
              {t("business.readinessCompute")}
            </Button>
          </div>
          {readiness.length === 0 ? (
            <p className="mjb-business-muted">{t("business.readinessEmpty")}</p>
          ) : (
            <>
              <MetadataList items={[
                { label: t("business.readinessScore"), value: String(readiness[0].totalScore) },
                { label: t("business.readinessLevel"), value: readiness[0].level },
                { label: t("business.missionProgress"), value: `${String(objectOf(readiness[0].detail).dimensionCoverage ?? 0)}%` },
                { label: t("business.readinessEvidence"), value: String(objectOf(readiness[0].detail).evidenceCount ?? 0) },
              ]} />
              {(["gaps"] as const).map((key) => {
                const gaps = Array.isArray(objectOf(readiness[0].detail)[key]) ? objectOf(readiness[0].detail)[key] as unknown[] : [];
                return gaps.length > 0 ? (
                  <ul className="mjb-ui-list" key={key}>
                    {gaps.map((gap, index) => {
                      const record = objectOf(gap);
                      return (
                        <li className="mjb-ui-list-item" key={`${String(record.dimension)}-${index}`}>
                          <span>{String(record.dimension)}</span>
                          <span className="mjb-business-muted">
                            {String(record.gap)} · {String(record.evidenceCount)} · {String(record.average)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : null;
              })}
            </>
          )}
        </section>
      )}

      {tab === "legacy" && (
        <section className="mjb-section" aria-labelledby="assets-legacy">
          <h2 id="assets-legacy" className="mjb-section-title">{t("business.legacyTitle")}</h2>
          <p className="mjb-business-muted">{t("business.legacyDescription")}</p>
          <div className="mjb-business-toolbar">
            <Button
              variant="secondary"
              loading={busy === "project"}
              onClick={() => void run("project", async () => {
                const counts = await businessIpc.assets.projectLegacy();
                setProjected(counts);
                return counts;
              })}
            >
              {t("business.legacyProject")}
            </Button>
          </div>
          {projected && (
            <p className="mjb-note" role="status">
              {t("business.legacyProjectDone")} ·{" "}
              {Object.entries(projected).map(([key, value]) => `${key}: ${value}`).join(" · ")}
            </p>
          )}
          <div className="mjb-business-form">
            <Field label={t("business.legacyKind")}>
              <Select value={legacyKind} onChange={(event) => setLegacyKind(event.target.value)}
                options={["agent_runs", "orchestration_logs", "user_segments", "retention", "achievements", "usage", "company_style", "avatar_session", "rejection_debrief"].map((value) => ({ value, label: value }))} />
            </Field>
            <Field label={t("business.legacyFile")}><Input value={legacyFile} onChange={(event) => setLegacyFile(event.target.value)} /></Field>
            <Field label={t("business.legacyJson")} hint={t("business.legacyJsonHint")}>
              <Textarea rows={8} value={legacyJson} onChange={(event) => setLegacyJson(event.target.value)} />
            </Field>
            <div className="mjb-business-toolbar">
              <Button variant="primary" loading={busy === "legacy"} disabled={!legacyJson.trim()}
                onClick={() => void run("legacy", async () => {
                  let payload: unknown;
                  try {
                    payload = JSON.parse(legacyJson);
                  } catch {
                    throw new IpcError({ code: "VALIDATION_ERROR", message: t("business.legacyInvalidJson") });
                  }
                  const saved = await businessIpc.assets.importLocal({ kind: legacyKind, fileName: legacyFile, payload });
                  setLegacyJson("");
                  setLegacyFile("");
                  return saved;
                })}>
                {t("business.legacyImport")}
              </Button>
            </div>
          </div>
          {imports.length === 0 ? (
            <p className="mjb-business-muted">{t("business.legacyEmpty")}</p>
          ) : (
            <ul className="mjb-ui-list">
              {imports.map((item) => (
                <li className="mjb-ui-list-item" key={item.id}>
                  <div>
                    <strong>{item.kind}</strong>
                    <p className="mjb-business-muted">{item.fileName || "—"} · {displayTime(item.importedAt)}</p>
                    <p className="mjb-business-muted" style={{ fontFamily: "var(--mjb-font-mono)" }}>{item.sha256}</p>
                    {expandedImport === item.id && (
                      <pre className="mjb-report-body">
                        {JSON.stringify(item.payload, null, 2).slice(0, 8000)}
                      </pre>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setExpandedImport(expandedImport === item.id ? null : item.id)}
                  >
                    {expandedImport === item.id ? t("business.legacyHide") : t("business.legacyView")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
