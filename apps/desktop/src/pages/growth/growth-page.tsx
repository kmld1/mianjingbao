import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { MetadataList } from "@/components/ui/metadata-list";
import { localizedError, useI18n } from "@/i18n";
import { levelLabel, memoryLayerLabel, skillLabel, statusLabel } from "@/i18n/labels";
import {
  businessIpc,
  extendedIpc,
  isTauri,
  type AiSettings,
  type CareerGoal,
  type GrowthSnapshot,
  type MemoryItem,
  type SaveCareerGoalInput,
  type SkillRow,
  type WeaknessAssessment,
} from "@/services/ipc";

const emptyGoal: SaveCareerGoalInput = {
  id: null,
  targetRole: "",
  targetCompany: "",
  targetIndustry: "",
  deadline: "",
  status: "active",
  notes: "",
};

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

type CoachReply = {
  source?: string;
  message?: string;
  recommendationId?: string | null;
  context?: unknown;
};

export function GrowthPage() {
  const { t } = useI18n();
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [providerId, setProviderId] = useState("");
  const [goal, setGoal] = useState("");
  const [coach, setCoach] = useState<CoachReply | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [correctTarget, setCorrectTarget] = useState<MemoryItem | null>(null);
  const [correction, setCorrection] = useState("");
  const [snapshots, setSnapshots] = useState<GrowthSnapshot[]>([]);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [comparison, setComparison] = useState<Record<string, unknown> | null>(null);
  const [careerGoals, setCareerGoals] = useState<CareerGoal[]>([]);
  const [goalDraft, setGoalDraft] = useState<SaveCareerGoalInput>(emptyGoal);
  const [goalBusy, setGoalBusy] = useState(false);
  const [weaknessSkill, setWeaknessSkill] = useState("");
  const [weakness, setWeakness] = useState<WeaknessAssessment | null>(null);
  const [weaknessBusy, setWeaknessBusy] = useState(false);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [skillList, memoryList, aiSettings, snapshotList, goalList] = await Promise.all([
        extendedIpc.training.skills(),
        extendedIpc.memory.list(),
        businessIpc.ai.settings(),
        extendedIpc.training.snapshots(),
        businessIpc.career.goals(),
      ]);
      setSkills(skillList);
      setMemories(memoryList);
      setSettings(aiSettings);
      setSnapshots(snapshotList);
      setCareerGoals(goalList);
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

  const runCoach = async () => {
    setBusy(true);
    setError(null);
    try {
      const reply = (await extendedIpc.agent.coach(providerId, goal)) as CoachReply;
      setCoach(reply);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      setBusy(false);
    }
  };

  const assessWeakness = async () => {
    if (!weaknessSkill) return;
    setWeaknessBusy(true);
    setError(null);
    try {
      setWeakness(await extendedIpc.memory.assess(weaknessSkill));
    } catch (caught) {
      setError(messageOf(caught, t("business.weaknessFailed")));
    } finally {
      setWeaknessBusy(false);
    }
  };

  const saveGoal = async () => {
    if (!goalDraft.targetRole.trim()) {
      setError(t("business.careerGoalNeedRole"));
      return;
    }
    setGoalBusy(true);
    setError(null);
    try {
      await businessIpc.career.saveGoal({
        ...goalDraft,
        targetRole: goalDraft.targetRole.trim(),
        targetCompany: goalDraft.targetCompany.trim(),
        targetIndustry: goalDraft.targetIndustry.trim(),
        notes: goalDraft.notes.trim(),
        deadline: goalDraft.deadline?.trim() || null,
      });
      setGoalDraft(emptyGoal);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
    } finally {
      setGoalBusy(false);
    }
  };

  const archiveGoal = async (id: string) => {
    setGoalBusy(true);
    setError(null);
    try {
      await businessIpc.career.archiveGoal(id);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
    } finally {
      setGoalBusy(false);
    }
  };

  const memoryAction = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      await load();
      return true;
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
      return false;
    }
  };

  const createSnapshot = async () => {
    setSnapshotBusy(true);
    setError(null);
    try {
      await extendedIpc.training.createSnapshot();
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
    } finally {
      setSnapshotBusy(false);
    }
  };

  const compareLatest = async () => {
    if (snapshots.length < 2) return;
    setSnapshotBusy(true);
    setError(null);
    try {
      setComparison(
        await extendedIpc.training.compareSnapshots(snapshots[1].id, snapshots[0].id),
      );
    } catch (caught) {
      setError(messageOf(caught, t("business.compareFailed")));
    } finally {
      setSnapshotBusy(false);
    }
  };

  const comparisonReasons = Array.isArray(comparison?.["reasons"])
    ? (comparison["reasons"] as string[])
    : [];
  const comparisonDeltas = Array.isArray(comparison?.["deltas"])
    ? (comparison["deltas"] as Array<Record<string, unknown>>)
    : [];

  return (
    <div className="mjb-page">
      <PageHeader title={t("business.growthTitle")} description={t("business.growthDescription")} actions={
        <>
          <Link className="mjb-ui-button" to="/growth/gap">{t("business.gapTitle")}</Link>
          <Link className="mjb-ui-button" to="/growth/activity">{t("insights.activityTitle")}</Link>
          <Link className="mjb-ui-button" to="/growth/achievements">{t("insights.progressTitle")}</Link>
        </>
      } />

      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}

          <section className="mjb-section" aria-labelledby="growth-skills">
            <h2 id="growth-skills" className="mjb-section-title">{t("business.growthTitle")}</h2>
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

          <section className="mjb-section" aria-labelledby="growth-weakness">
            <h2 id="growth-weakness" className="mjb-section-title">{t("business.weaknessTitle")}</h2>
            <p className="mjb-business-muted">{t("business.weaknessDescription")}</p>
            {skills.length === 0 ? (
              <p className="mjb-business-muted">{t("business.weaknessNoSkills")}</p>
            ) : (
              <>
                <div className="mjb-business-form">
                  <Field label={t("business.weaknessSkill")}>
                    <Select
                      value={weaknessSkill}
                      onChange={(event) => setWeaknessSkill(event.target.value)}
                      options={[
                        { value: "", label: t("business.weaknessSelect") },
                        ...skills.map((skill) => ({
                          value: skill.skillKey,
                          label: `${skill.skillKey} · ${skill.score}`,
                        })),
                      ]}
                    />
                  </Field>
                  <div className="mjb-business-toolbar">
                    <Button
                      variant="secondary"
                      loading={weaknessBusy}
                      disabled={!weaknessSkill}
                      onClick={() => void assessWeakness()}
                    >
                      {t("business.weaknessAssess")}
                    </Button>
                  </div>
                </div>
                {weakness && (
                  <div className="mjb-business-result" aria-live="polite">
                    <MetadataList
                      items={[
                        { label: t("business.weaknessSkill"), value: weakness.skillKey },
                        { label: t("business.weaknessStatus"), value: t(`business.weaknessStatus_${weakness.status}`) },
                        { label: t("business.coachEvidence"), value: String(weakness.evidenceCount) },
                        { label: t("business.weaknessScore"), value: weakness.score == null ? "—" : String(weakness.score) },
                        { label: t("business.weaknessConfidence"), value: weakness.confidence.toFixed(2) },
                      ]}
                    />
                    {weakness.status === "insufficient_evidence" && (
                      <p className="mjb-note" data-tone="warning">{t("business.weaknessInsufficient")}</p>
                    )}
                  </div>
                )}
              </>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="growth-career-goal">
            <h2 id="growth-career-goal" className="mjb-section-title">{t("business.careerGoalTitle")}</h2>
            <p className="mjb-business-muted">{t("business.careerGoalDescription")}</p>
            {careerGoals.length === 0 ? (
              <p className="mjb-business-muted">{t("business.careerGoalEmpty")}</p>
            ) : (
              <ul className="mjb-ui-list">
                {careerGoals.map((item) => (
                  <li className="mjb-ui-list-item" key={item.id}>
                    <div>
                      <strong>{item.targetRole}</strong>
                      <p className="mjb-business-muted">
                        {[item.targetCompany, item.targetIndustry, item.deadline]
                          .filter(Boolean)
                          .join(" · ") || t("business.careerGoalNoDetail")}
                      </p>
                      <p className="mjb-business-muted">
                        {t(`business.careerGoalStatus_${item.status}`)}
                        {item.notes ? ` · ${item.notes}` : ""}
                      </p>
                    </div>
                    <div className="mjb-business-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setGoalDraft({
                          id: item.id,
                          targetRole: item.targetRole,
                          targetCompany: item.targetCompany,
                          targetIndustry: item.targetIndustry,
                          deadline: item.deadline ?? "",
                          status: item.status,
                          notes: item.notes,
                        })}
                      >
                        {t("business.edit")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={goalBusy || item.status === "archived"}
                        onClick={() => void archiveGoal(item.id)}
                      >
                        {t("business.careerGoalArchive")}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="mjb-business-form">
              <Field label={t("business.careerGoalRole")}>
                <Input
                  value={goalDraft.targetRole}
                  onChange={(event) => setGoalDraft({ ...goalDraft, targetRole: event.target.value })}
                />
              </Field>
              <Field label={t("business.careerGoalCompany")}>
                <Input
                  value={goalDraft.targetCompany}
                  onChange={(event) => setGoalDraft({ ...goalDraft, targetCompany: event.target.value })}
                />
              </Field>
              <Field label={t("business.careerGoalIndustry")}>
                <Input
                  value={goalDraft.targetIndustry}
                  onChange={(event) => setGoalDraft({ ...goalDraft, targetIndustry: event.target.value })}
                />
              </Field>
              <Field label={t("business.careerGoalDeadline")}>
                <Input
                  type="date"
                  value={goalDraft.deadline ?? ""}
                  onChange={(event) => setGoalDraft({ ...goalDraft, deadline: event.target.value })}
                />
              </Field>
              <Field label={t("business.careerGoalStatus")}>
                <Select
                  value={goalDraft.status}
                  onChange={(event) =>
                    setGoalDraft({
                      ...goalDraft,
                      status: event.target.value as SaveCareerGoalInput["status"],
                    })
                  }
                  options={(["active", "paused", "completed", "archived"] as const).map((status) => ({
                    value: status,
                    label: t(`business.careerGoalStatus_${status}`),
                  }))}
                />
              </Field>
              <Field label={t("business.careerGoalNotes")}>
                <Textarea
                  rows={2}
                  value={goalDraft.notes}
                  onChange={(event) => setGoalDraft({ ...goalDraft, notes: event.target.value })}
                />
              </Field>
              <div className="mjb-business-toolbar">
                <Button variant="primary" loading={goalBusy} onClick={() => void saveGoal()}>
                  {goalDraft.id ? t("business.careerGoalUpdate") : t("business.careerGoalCreate")}
                </Button>
                {goalDraft.id && (
                  <Button variant="ghost" onClick={() => setGoalDraft(emptyGoal)}>
                    {t("business.cancel")}
                  </Button>
                )}
              </div>
            </div>
          </section>

          <section className="mjb-section" aria-labelledby="growth-snapshots">
            <h2 id="growth-snapshots" className="mjb-section-title">{t("business.snapshotTitle")}</h2>
            <p className="mjb-note">{t("business.snapshotDescription")}</p>
            <div className="mjb-business-toolbar">
              <Button variant="secondary" loading={snapshotBusy} onClick={() => void createSnapshot()}>
                {t("business.snapshotCreate")}
              </Button>
              <Button
                variant="ghost"
                disabled={snapshots.length < 2}
                loading={snapshotBusy}
                onClick={() => void compareLatest()}
              >
                {t("business.snapshotCompare")}
              </Button>
            </div>
            {snapshots.length === 0 ? (
              <p className="mjb-business-muted">{t("business.snapshotEmpty")}</p>
            ) : (
              <table className="mjb-ui-table">
                <caption className="mjb-ui-visually-hidden">{t("business.snapshotTitle")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t("business.snapshotPeriod")}</th>
                    <th scope="col">{t("business.trainingScore")}</th>
                    <th scope="col">{t("business.coachEvidence")}</th>
                    <th scope="col">{t("business.snapshotComparable")}</th>
                    <th scope="col">{t("business.snapshotCreated")}</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.map((snapshot) => {
                    const comparability = (snapshot.dimensions as {
                      comparability?: { comparable?: boolean };
                    })?.comparability;
                    return (
                      <tr key={snapshot.id}>
                        <td>{snapshot.period}</td>
                        <td>{snapshot.overallScore ?? "—"}</td>
                        <td>{snapshot.evidenceCount}</td>
                        <td>
                          {comparability?.comparable
                            ? t("business.snapshotComparableYes")
                            : t("business.snapshotComparableNo")}
                        </td>
                        <td>{snapshot.createdAt}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {comparison && (
              <div aria-live="polite">
                <p className="mjb-note" role="status">
                  {comparison["comparable"] === true
                    ? t("business.snapshotComparableYes")
                    : t("business.snapshotComparableNo")}
                </p>
                {comparisonReasons.length > 0 && (
                  <ul className="mjb-ui-list">
                    {comparisonReasons.map((reason) => (
                      <li className="mjb-ui-list-item" key={reason}>
                        <span>{reason}</span>
                        <span className="mjb-business-muted">
                          {reason === "RUBRIC_CHANGED" && t("business.reasonRubric")}
                          {reason === "SCORER_CHANGED" && t("business.reasonScorer")}
                          {reason === "EVIDENCE_EMPTY" && t("business.reasonEvidence")}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {comparisonDeltas.length > 0 && (
                  <table className="mjb-ui-table">
                    <thead>
                      <tr>
                        <th scope="col">{t("business.skill")}</th>
                        <th scope="col">{t("business.snapshotFrom")}</th>
                        <th scope="col">{t("business.snapshotTo")}</th>
                        <th scope="col">{t("business.snapshotDelta")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparisonDeltas.map((delta) => (
                        <tr key={String(delta.skillKey)}>
                          <td>{String(delta.skillKey)}</td>
                          <td>{String(delta.from)}</td>
                          <td>{String(delta.to)}</td>
                          <td>{String(delta.delta)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="growth-memory">
            <h2 id="growth-memory" className="mjb-section-title">{t("business.memoryTitle")}</h2>
            <p className="mjb-note">{t("business.memoryDescription")}</p>
            {memories.length === 0 ? (
              <p className="mjb-business-muted">{t("business.memoryEmpty")}</p>
            ) : (
              <ul className="mjb-ui-list">
                {memories.map((memory) => (
                  <li className="mjb-ui-list-item" key={memory.id}>
                    <div>
                      <strong>{memory.content}</strong>
                      <p className="mjb-business-muted">
                        {memoryLayerLabel(t, memory.layer)} · {statusLabel(t, memory.status)} · {memory.evidenceCount} {t("business.coachEvidence")}
                        {memory.userConfirmed ? " · confirmed" : ""}
                      </p>
                    </div>
                    <div className="mjb-business-actions">
                      {memory.status === "candidate" && (
                        <Button
                          size="sm"
                          onClick={() => void memoryAction(() => extendedIpc.memory.confirm(memory.id))}
                        >
                          {t("business.memoryConfirm")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={() => {
                          setCorrectTarget(memory);
                          setCorrection(memory.content);
                        }}
                      >
                        {t("business.memoryCorrect")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void memoryAction(() => extendedIpc.memory.pause(memory.id))}
                      >
                        {t("business.memoryPause")}
                      </Button>
                      {(memory.status === "candidate" || memory.status === "confirmed") && (
                        <Button size="sm" variant="ghost"
                          onClick={() => void memoryAction(() => extendedIpc.memory.dispute(memory.id))}>
                          {t("business.memoryExclude")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => void memoryAction(() => extendedIpc.memory.remove(memory.id))}
                      >
                        {t("business.memoryDelete")}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {correctTarget && (
              <div className="mjb-business-form">
                <Field label={t("business.memoryCorrect")}>
                  <Input value={correction} onChange={(event) => setCorrection(event.target.value)} />
                </Field>
                <div className="mjb-business-toolbar">
                  <Button
                    variant="primary"
                    onClick={() =>
                      void memoryAction(() => extendedIpc.memory.correct(correctTarget.id, correction)).then((saved) => {
                        if (saved) setCorrectTarget(null);
                      })
                    }
                  >
                    {t("business.save")}
                  </Button>
                  <Button variant="ghost" onClick={() => setCorrectTarget(null)}>
                    {t("business.cancel")}
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="growth-coach">
            <h2 id="growth-coach" className="mjb-section-title">{t("business.coachTitle")}</h2>
            <p className="mjb-note">{t("business.coachDescription")}</p>
            <div className="mjb-business-form">
              <Field label={t("business.selectProvider")}>
                <Select
                  value={providerId}
                  onChange={(event) => setProviderId(event.target.value)}
                  options={[
                    { value: "", label: t("business.coachLocalSummary") },
                    ...(settings?.providers ?? []).map((provider) => ({
                      value: provider.providerId,
                      label: `${provider.providerId} · ${provider.model}`,
                    })),
                  ]}
                />
              </Field>
              <Field label={t("business.nextAction")}>
                <Input value={goal} onChange={(event) => setGoal(event.target.value)} />
              </Field>
              <div className="mjb-business-toolbar">
                <Button variant="primary" loading={busy} onClick={() => void runCoach()}>
                  {t("business.coachAsk")}
                </Button>
              </div>
            </div>
            {coach && (
              <div aria-live="polite">
                <p>{coach.message}</p>
                {coach.source && <p className="mjb-business-muted">source: {coach.source}</p>}
                {coach.recommendationId && (
                  <p className="mjb-business-muted">
                    recommendation: {coach.recommendationId}
                  </p>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
