import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { MetadataList } from "@/components/ui/metadata-list";
import { localizedError, useI18n } from "@/i18n";
import {
  businessIpc,
  extendedIpc,
  isTauri,
  type AiSettings,
  type JdBreakdownRecord,
  type JobDescriptionSummary,
  type ResumeSummary,
  type RoleGapRecord,
} from "@/services/ipc";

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

function GapList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3 className="mjb-section-title">{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  );
}

function RoleGapView({
  record,
  onTrain,
}: {
  record: RoleGapRecord;
  onTrain: (text: string) => void;
}) {
  const { t } = useI18n();
  const result = record.result;
  return (
    <div className="mjb-business-result">
      <MetadataList
        items={[
          { label: t("business.gapScore"), value: `${result.gapScore} / 100` },
          { label: t("business.sprintReadiness"), value: `${result.sprintReadiness} / 100` },
          { label: t("business.gapSource"), value: `${record.sourceType} · ${record.confidence}` },
          { label: t("business.model"), value: `${record.providerId} / ${record.modelId}` },
          { label: t("business.gapTime"), value: displayTime(record.createdAt) },
          {
            label: t("business.gapSourceStatus"),
            value: t(`business.sourceStatus_${record.sourceStatus || "unknown"}`),
          },
        ]}
      />
      <p className="mjb-note">{t("business.gapAiEstimateNote")}</p>
      <h3 className="mjb-section-title">{t("business.gapMatched")}</h3>
      {result.matchedItems.length === 0 ? (
        <p className="mjb-note">{t("business.gapNoMatchedEvidence")}</p>
      ) : (
        <ul>
          {result.matchedItems.map((item, index) => {
            const evidence = result.matchedEvidence?.[index];
            return (
              <li key={index}>
                {item}
                {evidence && (
                  <MetadataList items={[
                    { label: t("business.gapResume"), value: evidence.resumeQuote },
                    { label: t("business.gapJd"), value: evidence.jdQuote },
                  ]} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <GapList title={t("business.gapObvious")} items={result.obviousGaps} />
      <GapList title={t("business.gapMinor")} items={result.minorGaps} />
      <GapList title={t("business.gapHighRisk")} items={result.highRiskGaps} />
      <GapList title={t("business.gapTopSkills")} items={result.top3SkillsToBuild} />
      <GapList title={t("business.gapTopWeaknesses")} items={result.top3ImpactWeaknesses} />
      <h3 className="mjb-section-title">{t("business.gapFailPoint")}</h3>
      <p>{result.mostLikelyFailPoint}</p>
      <h3 className="mjb-section-title">{t("business.gapNextSteps")}</h3>
      <ul>
        {result.nextStepPriority.map((item) => (
          <li key={item}>
            {item}{" "}
            <Button size="sm" variant="ghost" disabled={record.sourceStatus !== "valid"} onClick={() => onTrain(item)}>
              {t("business.gapTrain")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function JdBreakdownView({
  record,
  onTrain,
}: {
  record: JdBreakdownRecord;
  onTrain: (text: string) => void;
}) {
  const { t } = useI18n();
  const result = record.result;
  return (
    <div className="mjb-business-result">
      <MetadataList
        items={[
          { label: t("business.jdPosition"), value: result.positionName || "—" },
          { label: t("business.jdCompanyDirection"), value: result.companyDirection || "—" },
          { label: t("business.gapSource"), value: `${record.sourceType} · ${record.confidence}` },
          { label: t("business.model"), value: `${record.providerId} / ${record.modelId}` },
          { label: t("business.gapTime"), value: displayTime(record.createdAt) },
          {
            label: t("business.gapSourceStatus"),
            value: t(`business.sourceStatus_${record.sourceStatus || "unknown"}`),
          },
        ]}
      />
      <GapList title={t("business.jdRequired")} items={result.requiredSkills} />
      <GapList title={t("business.jdBonus")} items={result.bonusSkills} />
      <GapList title={t("business.jdResponsibilities")} items={result.coreResponsibilities} />
      <GapList title={t("business.jdInterviewFocus")} items={result.interviewFocus} />
      <h3 className="mjb-section-title">{t("business.jdMostValued")}</h3>
      <p>{result.mostValuedAbility}</p>
      <GapList title={t("business.jdRisks")} items={result.potentialRisks} />
      <GapList title={t("business.jdFollowUps")} items={result.followUpDirections} />
      <h3 className="mjb-section-title">{t("business.jdQuestionCategories")}</h3>
      <ul>
        {result.questionCategories.map((item) => (
          <li key={item}>
            {item}{" "}
            <Button size="sm" variant="ghost" disabled={record.sourceStatus !== "valid"} onClick={() => onTrain(item)}>
              {t("business.gapTrain")}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function GapPage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [resumes, setResumes] = useState<ResumeSummary[]>([]);
  const [jds, setJds] = useState<JobDescriptionSummary[]>([]);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [providerId, setProviderId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [resumeId, setResumeId] = useState("");
  const [jdId, setJdId] = useState("");
  const [gapBusy, setGapBusy] = useState(false);
  const [gapRecord, setGapRecord] = useState<RoleGapRecord | null>(null);
  const [gapHistory, setGapHistory] = useState<RoleGapRecord[]>([]);

  const [jdSource, setJdSource] = useState("");
  const [jdText, setJdText] = useState("");
  const [breakdownBusy, setBreakdownBusy] = useState(false);
  const [breakdownRecord, setBreakdownRecord] = useState<JdBreakdownRecord | null>(null);
  const [breakdownHistory, setBreakdownHistory] = useState<JdBreakdownRecord[]>([]);
  const [trainBusy, setTrainBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [resumeList, jdList, aiSettings, gaps, breakdowns] = await Promise.all([
        businessIpc.resumes.list(),
        businessIpc.jobDescriptions.list(),
        businessIpc.ai.settings(),
        businessIpc.gap.roleGaps(30),
        businessIpc.gap.jdBreakdowns(30),
      ]);
      setResumes(resumeList);
      setJds(jdList);
      setSettings(aiSettings);
      setGapHistory(gaps);
      setBreakdownHistory(breakdowns);
      setGapRecord((current) => current && (gaps.find((record) => record.id === current.id) ?? current));
      setBreakdownRecord((current) => current && (breakdowns.find((record) => record.id === current.id) ?? current));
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

  const providers = useMemo(() => settings?.providers ?? [], [settings]);

  const startTraining = async (text: string, kind: "gap" | "jd", resultId: string) => {
    setTrainBusy(text);
    setError(null);
    try {
      const task = await extendedIpc.training.create({
        title: `${t(kind === "gap" ? "business.gapTrainPrefix" : "business.jdTrainPrefix")}${text}`.slice(0, 200),
        targetWeakness: text,
        skillKey: kind === "gap" ? "role-gap" : "jd-breakdown",
        questionKind: "scenario",
        questionText: text,
        difficulty: "medium",
        priority: "high",
      }, resultId);
      navigate(`/training-center?task=${encodeURIComponent(task.id)}`);
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
    } finally {
      setTrainBusy(null);
    }
  };

  const runGap = async () => {
    if (!providerId) {
      setError(t("business.noProvider"));
      return;
    }
    if (!resumeId || !jdId) {
      setError(t("business.gapNeedSelection"));
      return;
    }
    setGapBusy(true);
    setError(null);
    try {
      const record = await businessIpc.gap.runRoleGap({
        requestId: newRequestId(),
        resumeId,
        jdId,
        providerId,
        locale,
      });
      setGapRecord(record);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      setGapBusy(false);
    }
  };

  const runBreakdown = async () => {
    if (!providerId) {
      setError(t("business.noProvider"));
      return;
    }
    if (!jdSource && jdText.trim().length < 20) {
      setError(t("business.jdTooShort"));
      return;
    }
    setBreakdownBusy(true);
    setError(null);
    try {
      const record = await businessIpc.gap.runJdBreakdown({
        requestId: newRequestId(),
        jdId: jdSource || undefined,
        jdText: jdSource ? undefined : jdText,
        providerId,
        locale,
      });
      setBreakdownRecord(record);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      setBreakdownBusy(false);
    }
  };

  return (
    <div className="mjb-page">
      <PageHeader title={t("business.gapTitle")} description={t("business.gapDescription")} />
      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}

          <section className="mjb-section" aria-labelledby="gap-role">
            <h2 id="gap-role" className="mjb-section-title">{t("business.gapRoleTitle")}</h2>
            <p className="mjb-business-muted">{t("business.gapRoleDescription")}</p>
            {resumes.length === 0 || jds.length === 0 ? (
              <p className="mjb-note" data-tone="warning">
                {t("business.gapNeedMaterials")}{" "}
                <Link to="/analysis">{t("business.gapGoPreparation")}</Link>
              </p>
            ) : (
              <div className="mjb-business-form">
                <Field label={t("business.gapResume")}>
                  <Select
                    value={resumeId}
                    onChange={(event) => setResumeId(event.target.value)}
                    options={[
                      { value: "", label: t("business.gapSelect") },
                      ...resumes.map((resume) => ({ value: resume.id, label: resume.title })),
                    ]}
                  />
                </Field>
                <Field label={t("business.gapJd")}>
                  <Select
                    value={jdId}
                    onChange={(event) => setJdId(event.target.value)}
                    options={[
                      { value: "", label: t("business.gapSelect") },
                      ...jds.map((jd) => ({
                        value: jd.id,
                        label: `${jd.company} · ${jd.position}`,
                      })),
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
                  <Button variant="primary" loading={gapBusy} onClick={() => void runGap()}>
                    {t("business.gapRun")}
                  </Button>
                </div>
              </div>
            )}
            {gapRecord && (
              <RoleGapView
                record={gapRecord}
                onTrain={(text) => {
                  if (!trainBusy) void startTraining(text, "gap", gapRecord.id);
                }}
              />
            )}
            {gapHistory.length > 0 && (
              <>
                <h3 className="mjb-section-title">{t("business.gapHistory")}</h3>
                <ul className="mjb-ui-list">
                  {gapHistory.map((record) => (
                    <li className="mjb-ui-list-item" key={record.id}>
                      <div>
                        <strong>
                          {record.result.gapScore} / 100 · {displayTime(record.createdAt)}
                        </strong>
                        <p className="mjb-business-muted">
                          {record.providerId} / {record.modelId} · {record.promptVersion}
                        </p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => setGapRecord(record)}>
                        {t("business.gapView")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="gap-jd">
            <h2 id="gap-jd" className="mjb-section-title">{t("business.jdBreakdownTitle")}</h2>
            <p className="mjb-business-muted">{t("business.jdBreakdownDescription")}</p>
            <div className="mjb-business-form">
              <Field label={t("business.jdSource")}>
                <Select
                  value={jdSource}
                  onChange={(event) => setJdSource(event.target.value)}
                  options={[
                    { value: "", label: t("business.jdManual") },
                    ...jds.map((jd) => ({
                      value: jd.id,
                      label: `${jd.company} · ${jd.position}`,
                    })),
                  ]}
                />
              </Field>
              {!jdSource && (
                <Field label={t("business.jdText")}>
                  <Textarea
                    rows={6}
                    value={jdText}
                    onChange={(event) => setJdText(event.target.value)}
                    placeholder={t("business.jdTextHint")}
                  />
                </Field>
              )}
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
                <Button variant="primary" loading={breakdownBusy} onClick={() => void runBreakdown()}>
                  {t("business.jdRun")}
                </Button>
              </div>
            </div>
            {breakdownRecord && (
              <JdBreakdownView
                record={breakdownRecord}
                onTrain={(text) => {
                  if (!trainBusy) void startTraining(text, "jd", breakdownRecord.id);
                }}
              />
            )}
            {breakdownHistory.length > 0 && (
              <>
                <h3 className="mjb-section-title">{t("business.gapHistory")}</h3>
                <ul className="mjb-ui-list">
                  {breakdownHistory.map((record) => (
                    <li className="mjb-ui-list-item" key={record.id}>
                      <div>
                        <strong>
                          {record.result.positionName || t("business.jdManual")} ·{" "}
                          {displayTime(record.createdAt)}
                        </strong>
                        <p className="mjb-business-muted">{record.jdExcerpt}</p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => setBreakdownRecord(record)}>
                        {t("business.gapView")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
