import { useCallback, useEffect, useMemo, useState } from "react";
import {useSearchParams} from "react-router-dom";
import {CasePicker, EvidenceLinks} from "@/coach/recommendation";
import {useCoach, refreshCoach} from "@/coach/use-coach";
import {useAnswer} from "@/coach/use-answer";
import {AnswerStatus} from "@/coach/answer-status";
import {Textarea} from "@/components/ui/textarea";
import { PrivatePracticeButton } from "@/coach/private-practice";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { MetadataList } from "@/components/ui/metadata-list";
import { ModelSourceField } from "@/components/business/model-source-field";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { VoiceInput, VoiceOutput } from "@/components/voice/voice-controls";
import { Sheet } from "@/components/ui/sheet";
import { ReportView } from "@/components/ui/report-view";
import { localizedError, useI18n } from "@/i18n";
import { statusLabel } from "@/i18n/labels";
import {
  businessIpc,
  extendedIpc,
  isTauri,
  type AiSettings,
  type CompanyProfile,
  type InterviewComparison,
  type InterviewSession,
  type ReportDocument,
} from "@/services/ipc";

function messageOf(error: unknown, fallback: string): string {
  return localizedError(error, fallback);
}

function newRequestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function MockInterviewPage() {
  const { t, locale } = useI18n();
  const [sessions, setSessions] = useState<InterviewSession[]>([]);
  const [active, setActive] = useState<InterviewSession | null>(null);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<InlineStatusKind>("idle");

  const [providerId, setProviderId] = useState("");
  const [companies, setCompanies] = useState<CompanyProfile[]>([]);
  const [companyProfileId, setCompanyProfileId] = useState("");
  const [targetRole, setTargetRole] = useState("");
  const [jdSummary, setJdSummary] = useState("");
  const [mode, setMode] = useState("technical");
  const [totalRounds, setTotalRounds] = useState(3);

  const [search, setSearch] = useSearchParams();
  const coach = useCoach();
  const [later, setLater] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [report, setReport] = useState<ReportDocument | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [compareFrom, setCompareFrom] = useState("");
  const [compareTo, setCompareTo] = useState("");
  const [comparison, setComparison] = useState<InterviewComparison | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isTauri()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [list, aiSettings, companyList] = await Promise.all([
        extendedIpc.interviews.list(),
        businessIpc.ai.settings(),
        businessIpc.assets.companies(),
      ]);
      setSessions(list);
      setSettings(aiSettings);
      setCompanies(companyList);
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
  const completedSessions = useMemo(
    () => sessions.filter((session) => session.status === "completed"),
    [sessions],
  );
  const openRound = active?.rounds.find((round) => !round.answer.trim()) ?? null;

  const draft = useAnswer("interview", openRound?.id);
  const {answer, setAnswer} = draft;
  const sessionId = search.get("session");
  useEffect(() => {
    let current = true;
    if (sessionId && isTauri()) {
      void extendedIpc.interviews.get(sessionId).then(session => {
        if (current) {
          setActive(session);
          if (session.providerId) setProviderId(session.providerId);
        }
      }).catch(e => {if (current) setError(messageOf(e,t("business.loadFailed")));});
    } else setActive(null);
    return () => {current = false;};
  }, [sessionId, t]);
  const role = coach.role;
  const wait = coach.data?.enabled && (!active || active.caseId === role?.id) && coach.data.preferences.waitForAnswer;
  useEffect(() => {
    let current = true;
    if (!role) return;
    setTargetRole(role.role);
    setCompanyProfileId("");
    setJdSummary("");
    if (role.jdId) void businessIpc.jobDescriptions.get(role.jdId).then(jd => {
      if (current) setJdSummary(text => text || jd.content.slice(0, 3000));
    }).catch(e => { if (current) setError(messageOf(e,t("business.loadFailed"))); });
    return () => { current = false; };
  }, [role?.id, role?.jdId]);

  const create = async () => {
    if (!providerId) {
      setError(t("business.noProvider"));
      return;
    }
    if (!(await draft.start("interview:new"))) return;
    setStatus("saving");
    setError(null);
    try {
      const session = await extendedIpc.interviews.create({
        providerId,
        caseId: role?.id,
        companyProfileId: companyProfileId || undefined,
        targetRole: targetRole || t("business.interviewDefaultRole"),
        jdSummary,
        mode,
        totalRounds,
      });
      setActive(session);
      await load();
      setStatus("saved");
      draft.finish();
      setSearch({session: session.id}, {replace: true});
    } catch (caught) {
      draft.finish();
      setStatus("failed");
      setError(messageOf(caught, t("business.analysisFailed")));
    }
  };

  const submit = async () => {
    if (!active || !openRound || !providerId || !draft.ready || !answer.trim()) return;
    const requestId = newRequestId();
    if (!(await draft.start(requestId))) return;
    setSubmitting(true);
    setError(null);
    try {
      const session = await extendedIpc.interviews.submit({
        sessionId: active.id,
        roundIndex: openRound.roundIndex,
        answer,
        providerId,
        requestId,
      });
      setActive(session);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      draft.finish();
      setSubmitting(false);
    }
  };

  const complete = async () => {
    if (!active) return;
    setSubmitting(true);
    try {
      const session = await extendedIpc.interviews.complete(active.id);
      refreshCoach();
      setActive(session);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.analysisFailed")));
    } finally {
      setSubmitting(false);
    }
  };

  const transition = async (operation: "pause" | "resume" | "abort") => {
    if (!active || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await draft.flush();
      const session = await extendedIpc.interviews[operation](active.id);
      setActive(session);
      await load();
    } catch (caught) {
      setError(messageOf(caught, t("business.saveFailed")));
    } finally {
      setSubmitting(false);
    }
  };

  const compare = async () => {
    if (!compareFrom || !compareTo || compareFrom === compareTo) {
      setCompareError(t("business.comparePickTwo"));
      return;
    }
    setCompareBusy(true);
    setCompareError(null);
    try {
      setComparison(await extendedIpc.interviews.compare(compareFrom, compareTo));
    } catch (caught) {
      setCompareError(messageOf(caught, t("business.compareFailed")));
    } finally {
      setCompareBusy(false);
    }
  };

  const openReport = async (id: string) => {
    setReportBusy(true);
    setError(null);
    try {
      setReport(await extendedIpc.interviews.report(id));
    } catch (caught) {
      setError(messageOf(caught, t("business.reportFailed")));
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div className="mjb-page">
      <PageHeader title={t("business.interviewTitle")} actions={active
        ? <Button disabled={submitting} onClick={() => {setLater(false); setSearch({});}}>{t("business.newInterview")}</Button>
        : <><CasePicker coach={coach} disabled={!!draft.request} /><PrivatePracticeButton /></>} />

      {!isTauri() ? (
        <EmptyState title={t("common.offline")} description={t("errors.notInDesktop")} />
      ) : loading ? (
        <p className="mjb-note" aria-busy="true">{t("common.loading")}</p>
      ) : (
        <>
          {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
          {!active && <section className="mjb-section" aria-labelledby="interview-new">
            <h2 id="interview-new" className="mjb-section-title">{t("business.newInterview")}</h2>
            <div className="mjb-business-form">
              <ModelSourceField value={providerId} onChange={setProviderId} providers={providers} />
              <Field label={t("business.targetRole")}>
                <Input readOnly={!!role} value={targetRole} onChange={(event) => setTargetRole(event.target.value)} />
              </Field>
              <Field label={t("business.companyProfileOptional")}>
                <Select
                  value={companyProfileId}
                  onChange={(event) => setCompanyProfileId(event.target.value)}
                  options={[
                    { value: "", label: t("business.companyProfileNone") },
                    ...companies.map((item) => ({
                      value: item.id,
                      label: `${item.companyName}${item.industry ? ` · ${item.industry}` : ""}`,
                    })),
                  ]}
                />
              </Field>
              <Field label={t("business.interviewJdSummary")}>
                <Textarea rows={3} value={jdSummary} onChange={(event) => setJdSummary(event.target.value)} />
              </Field>
              <Field label={t("business.interviewMode")}>
                <Select
                  value={mode}
                  onChange={(event) => setMode(event.target.value)}
                  options={[
                    { value: "technical", label: t("business.interviewTechnical") },
                    { value: "hr", label: "HR" },
                    { value: "pressure", label: t("business.interviewPressure") },
                    { value: "mixed", label: t("business.interviewMixed") },
                  ]}
                />
              </Field>
              <Field label={t("business.rounds")}>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={totalRounds}
                  onChange={(event) => setTotalRounds(Number(event.target.value))}
                />
              </Field>
              {coach.data && <EvidenceLinks view={coach.data} />}
              <label className="mjb-coach-check">
                <input type="checkbox" checked={later || !!wait} disabled={!!wait} onChange={event => setLater(event.target.checked)} />
                {t("desktop.showFeedbackOnlyAtThe")}
              </label>
              <div className="mjb-business-toolbar">
                <Button variant="primary" disabled={!providerId} loading={status === "saving"} onClick={() => void create()}>
                  {t("business.newInterview")}
                </Button>
                {status !== "idle" && <InlineStatus status={status} />}
                <AnswerStatus draft={draft} />
              </div>
            </div>
          </section>}

          {active && (
            <section className="mjb-section" aria-labelledby="interview-active">
              <h2 id="interview-active" className="mjb-section-title">
                {active.targetRole} · {statusLabel(t, active.status)} · {Math.min(active.currentRound + (openRound ? 1 : 0), active.totalRounds)}/{active.totalRounds}
              </h2>
              {active.overallScore != null && (
                <p className="mjb-business-score">
                  {active.overallScore} <span className="mjb-business-muted">/ 100</span>
                </p>
              )}
              {active.status === "active" && openRound && <h3>{openRound.question}</h3>}
              {active.rounds.some(r => !!r.answer) && <details className="mjb-fold" open={!openRound || !(later || wait)}>
              <summary>{t("desktop.submittedAnswers")}</summary>
              <ol className="mjb-ui-list">
                {active.rounds.filter(r => r.answer).map((round) => (
                  <li className="mjb-ui-list-item" key={round.id}>
                    <div>
                      <strong>{t("business.question")} {round.roundIndex + 1}：{round.question}</strong>
                      {round.answer && (
                        <p className="mjb-business-muted">{t("business.answer")}：{round.answer}</p>
                      )}
                      {round.feedback && (active.status === "completed" || !(later || wait)) && (
                        <p className="mjb-business-muted">
                          {round.score} / 100 · {round.feedback}
                          {round.improvementTip && ` · ${round.improvementTip}`}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              </details>}
              {active.status === "active" && openRound && (
                <div className="mjb-business-form">
                  <div className="mjb-business-toolbar">
                    <VoiceOutput key={"out-" + openRound.id} locale={locale} text={openRound.question} />
                    <VoiceInput
                      key={"in-" + openRound.id}
                      locale={locale}
                      disabled={submitting || !draft.ready}
                      onTranscript={draft.append}
                    />
                  </div>
                  <ModelSourceField value={providerId} onChange={setProviderId} providers={providers} />
                  <Field label={t("business.answer")}>
                    <Textarea
                      disabled={!draft.ready || submitting}
                      rows={6}
                      value={answer}
                      onChange={(event) => setAnswer(event.target.value)}
                    />
                  </Field>
                  <div className="mjb-business-toolbar">
                    <Button variant="primary" loading={submitting} disabled={!providerId || !answer.trim() || !draft.ready} onClick={() => void submit()}>
                      {t("business.submitAnswer")}
                    </Button>
                    <AnswerStatus draft={draft} />
                    <Button
                      variant="secondary"
                      disabled={submitting}
                      onClick={() => void transition("pause")}
                    >
                      {t("business.interviewPause")}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={submitting}
                      onClick={() => void transition("abort")}
                    >
                      {t("business.interviewAbort")}
                    </Button>
                  </div>
                </div>
              )}
              {active.status === "active" && !openRound && (
                <div className="mjb-business-toolbar">
                  <Button variant="primary" loading={submitting} onClick={() => void complete()}>
                    {t("business.completeInterview")}
                  </Button>
                </div>
              )}
              {active.status === "paused" && (
                <Button
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => void transition("resume")}
                >
                  {t("business.interviewResume")}
                </Button>
              )}
              {active.status === "completed" && (
                <div className="mjb-business-toolbar">
                  <Button
                    variant="secondary"
                    loading={reportBusy}
                    onClick={() => void openReport(active.id)}
                  >
                    {t("business.viewReport")}
                  </Button>
                  <span className="mjb-business-muted">
                    {t("business.reportProvenance")}: {active.providerId} / {active.modelId} ·{" "}
                    {active.rubricKey}@{active.rubricVersion}
                  </span>
                </div>
              )}
            </section>
          )}

          <section className="mjb-section" aria-labelledby="interview-compare">
            <h2 id="interview-compare" className="mjb-section-title">{t("business.compareTitle")}</h2>
            <p className="mjb-business-muted">{t("business.compareDescription")}</p>
            {completedSessions.length < 2 ? (
              <p className="mjb-note">{t("business.compareNeedTwo")}</p>
            ) : (
              <div className="mjb-business-form">
                <Field label={t("business.compareFrom")}>
                  <Select
                    value={compareFrom}
                    onChange={(event) => setCompareFrom(event.target.value)}
                    options={[
                      { value: "", label: t("business.compareSelect") },
                      ...completedSessions.map((session) => ({
                        value: session.id,
                        label: `${session.targetRole || session.id} · ${session.overallScore ?? "-"} / 100`,
                      })),
                    ]}
                  />
                </Field>
                <Field label={t("business.compareTo")}>
                  <Select
                    value={compareTo}
                    onChange={(event) => setCompareTo(event.target.value)}
                    options={[
                      { value: "", label: t("business.compareSelect") },
                      ...completedSessions.map((session) => ({
                        value: session.id,
                        label: `${session.targetRole || session.id} · ${session.overallScore ?? "-"} / 100`,
                      })),
                    ]}
                  />
                </Field>
                <div className="mjb-business-toolbar">
                  <Button
                    variant="primary"
                    loading={compareBusy}
                    disabled={!compareFrom || !compareTo || compareFrom === compareTo}
                    onClick={() => void compare()}
                  >
                    {t("business.compareAction")}
                  </Button>
                </div>
              </div>
            )}
            {compareError && <p className="mjb-note" data-tone="danger" role="alert">{compareError}</p>}
            {comparison && (
              <div className="mjb-business-result" aria-live="polite">
                <p className="mjb-note" data-tone={comparison.comparable ? undefined : "warning"}>
                  {comparison.comparable ? t("business.compareComparable") : t("business.compareIncomparable")}
                </p>
                {comparison.reasons.length > 0 && (
                  <ul>
                    {comparison.reasons.map((reason) => (
                      <li key={reason}>{t(`business.compareReason_${reason}`)}</li>
                    ))}
                  </ul>
                )}
                <MetadataList
                  items={[
                    { label: t("business.compareFrom"), value: `${comparison.from.createdAt} · ${comparison.from.overallScore ?? "-"}` },
                    { label: t("business.compareTo"), value: `${comparison.to.createdAt} · ${comparison.to.overallScore ?? "-"}` },
                    {
                      label: t("business.compareDelta"),
                      value:
                        comparison.overallDelta == null
                          ? t("business.compareNoDelta")
                          : `${comparison.overallDelta > 0 ? "+" : ""}${comparison.overallDelta}`,
                    },
                    { label: t("business.compareEvidence"), value: `${comparison.evidence.from} → ${comparison.evidence.to}` },
                  ]}
                />
                <table className="mjb-ui-table">
                  <caption className="mjb-ui-visually-hidden">{t("business.compareRounds")}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("business.rounds")}</th>
                      <th scope="col">{t("business.compareFrom")}</th>
                      <th scope="col">{t("business.compareTo")}</th>
                      <th scope="col">{t("business.compareDelta")}</th>
                      <th scope="col">{t("business.compareDimensions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.rounds.map((round) => (
                      <tr key={round.roundIndex}>
                        <td>{round.roundIndex + 1}</td>
                        <td>{round.scoreFrom ?? "-"}</td>
                        <td>{round.scoreTo ?? "-"}</td>
                        <td>{round.delta == null ? "-" : `${round.delta > 0 ? "+" : ""}${round.delta}`}</td>
                        <td>
                          {round.dimensions
                            .filter((dimension) => dimension.delta != null)
                            .map((dimension) => `${dimension.dimension} ${dimension.delta! > 0 ? "+" : ""}${dimension.delta}`)
                            .join(" · ") || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="mjb-section" aria-labelledby="interview-list">
            <h2 id="interview-list" className="mjb-section-title">{t("business.interviewTitle")}</h2>
            {sessions.length === 0 ? (
              <EmptyState title={t("business.interviewEmpty")} description={t("business.interviewDescription")} />
            ) : (
              <ul className="mjb-ui-list">
                {sessions.map((session) => (
                  <li className="mjb-ui-list-item" key={session.id}>
                    <div>
                      <strong>{session.targetRole || t("business.interviewTitle")}</strong>
                      <p className="mjb-business-muted">
                        {statusLabel(t, session.status)} · {session.currentRound}/{session.totalRounds}
                        {session.overallScore != null ? ` · ${session.overallScore} / 100` : ""}
                      </p>
                    </div>
                    <Button size="sm" disabled={submitting} onClick={() => {setLater(false); setSearch({session: session.id});}}>
                      {t("business.edit")}
                    </Button>
                    {session.status === "completed" && (
                      <Button size="sm" variant="ghost" onClick={() => void openReport(session.id)}>
                        {t("business.viewReport")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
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
