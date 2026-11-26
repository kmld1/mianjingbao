import { useEffect, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { classifyPath } from "@/app/tab-policy";
import { PageHeader } from "@/components/ui/page-header";
import { MetadataList } from "@/components/ui/metadata-list";
import { InlineStatus, type InlineStatusKind } from "@/components/ui/inline-status";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { storageUnavailableResolver, type ObjectResolution as LocalResolution } from "@/app/object-resolution";
import { businessIpc, isTauri, type Analysis, type JobDescription, type ReportDocument, type Resume } from "@/services/ipc";
import type { WorkspaceController } from "@/app/workspace-controller";

type Status = LocalResolution["status"];

const STATUS_MAP: Record<Status, { key: string; tone: "muted" | "success" | "warning" | "danger" }> = {
  VALID: { key: "object.statusValid", tone: "success" },
  CONFIRMED_DELETED: { key: "object.statusDeleted", tone: "danger" },
  TEMPORARILY_UNAVAILABLE: { key: "object.statusTemporarilyUnavailable", tone: "warning" },
  STORAGE_UNAVAILABLE: { key: "object.statusStorageUnavailable", tone: "warning" },
  READ_ERROR: { key: "object.statusReadError", tone: "danger" },
};

type Detail =
  | { kind: "resume"; value: Resume }
  | { kind: "jd"; value: JobDescription }
  | { kind: "analysis"; value: Analysis }
  | { kind: "report"; value: ReportDocument }
  | null;

export function ObjectPage() {
  const { t } = useI18n();
  const location = useLocation();
  const controller = useOutletContext<WorkspaceController | null>();
  const view = classifyPath(location.pathname);
  const parsed = view.type === "object" ? view : null;
  const [status, setStatus] = useState<Status | null>(null);
  const [detail, setDetail] = useState<Detail>(null);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const kind = parsed?.kind;
  const entityId = parsed?.entityId;

  useEffect(() => {
    if (!kind || !entityId) return;
    let cancelled = false;
    setChecking(true);
    setStatus(null);
    setDetail(null);
    const run = async () => {
      if (!isTauri()) {
        const fallback = await storageUnavailableResolver(kind, entityId);
        if (!cancelled) setStatus(fallback.status as Status);
        return;
      }
      try {
        const resolution = await businessIpc.objects.resolve(kind, entityId);
        if (cancelled) return;
        setStatus(resolution.status);
        if (resolution.status !== "VALID") return;
        if (kind === "resume") {
          setDetail({ kind, value: await businessIpc.resumes.get(entityId) });
        } else if (kind === "jd") {
          setDetail({ kind, value: await businessIpc.jobDescriptions.get(entityId) });
        } else if (kind === "analysis") {
          setDetail({ kind, value: await businessIpc.analyses.get(entityId) });
        } else if (kind === "report") {
          setDetail({ kind, value: await businessIpc.reports.get(entityId) });
        }
      } catch {
        if (!cancelled) setStatus("READ_ERROR");
      }
    };
    void run().finally(() => {
      if (!cancelled) setChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, [kind, entityId, attempt]);

  if (!parsed) {
    return (
      <div className="mjb-page">
        <PageHeader title={t("pages.object.title")} description={t("pages.object.description")} />
        <p className="mjb-note" data-tone="danger" role="alert">
          {t("object.statusReadError")}
        </p>
        <Link to="/dashboard" className="mjb-ui-button" data-variant="secondary">
          {t("palette.goHome")}
        </Link>
      </div>
    );
  }

  const current = status ?? "STORAGE_UNAVAILABLE";
  const mapped = STATUS_MAP[current];

  return (
    <div className="mjb-page">
      <PageHeader title={t(`object.kind.${parsed.kind}`)} description={t("pages.object.description")} />

      <section className="mjb-section" aria-labelledby="object-identity">
        <h2 id="object-identity" className="mjb-section-title">{t("object.identity")}</h2>
        <MetadataList
          items={[
            { label: t("object.fieldKind"), value: kind, mono: true },
            { label: t("object.fieldEntityId"), value: entityId, mono: true },
          ]}
        />
      </section>

      <section className="mjb-section" aria-labelledby="object-status">
        <h2 id="object-status" className="mjb-section-title">{t("object.statusTitle")}</h2>
        <InlineStatus
          status={(current === "VALID" ? "saved" : current === "CONFIRMED_DELETED" ? "failed" : "idle") as InlineStatusKind}
          message={t(mapped.key)}
        />
        {current === "STORAGE_UNAVAILABLE" && (
          <p className="mjb-note mjb-object-status">{t("object.storageUnavailableDetail")}</p>
        )}
        <div className="mjb-object-status">
          <Button variant="secondary" loading={checking} onClick={() => setAttempt((value) => value + 1)}>
            {t("object.retry")}
          </Button>
        </div>
      </section>

      {detail?.kind === "resume" && (
        <section className="mjb-section" aria-labelledby="object-content">
          <h2 id="object-content" className="mjb-section-title">{detail.value.title}</h2>
          <p className="mjb-business-muted">{detail.value.updatedAt}</p>
          <pre className="mjb-report-body">{detail.value.content}</pre>
        </section>
      )}

      {detail?.kind === "jd" && (
        <section className="mjb-section" aria-labelledby="object-content">
          <h2 id="object-content" className="mjb-section-title">
            {detail.value.company} · {detail.value.position}
          </h2>
          <p className="mjb-business-muted">
            {detail.value.location ?? ""} {detail.value.category}
          </p>
          <pre className="mjb-report-body">{detail.value.content}</pre>
        </section>
      )}

      {detail?.kind === "analysis" && (
        <section className="mjb-section" aria-labelledby="object-content">
          <h2 id="object-content" className="mjb-section-title">{t("business.tabAnalysis")}</h2>
          <p className="mjb-business-score">{detail.value.overallScore} <span className="mjb-business-muted">/ 100</span></p>
          <p className="mjb-business-muted">
            {t("business.model")}：{detail.value.modelProviderId} / {detail.value.modelName} ·{" "}
            {t("business.rubric")}：{detail.value.rubricKey} v{detail.value.rubricVersion}
          </p>
          <table className="mjb-ui-table">
            <caption className="mjb-ui-visually-hidden">{t("business.dimensions")}</caption>
            <thead><tr><th scope="col">{t("business.dimensions")}</th><th scope="col">{t("business.overallScore")}</th></tr></thead>
            <tbody>
              {detail.value.dimensions.map((dimension) => (
                <tr key={dimension.dimension}><td>{dimension.dimension}</td><td>{dimension.score}</td></tr>
              ))}
            </tbody>
          </table>
          <h3 className="mjb-section-title">{t("business.summary")}</h3>
          <p>{detail.value.summary}</p>
          <h3 className="mjb-section-title">{t("business.strengths")}</h3>
          <ul>{detail.value.strengths.map((item) => <li key={item}>{item}</li>)}</ul>
          <h3 className="mjb-section-title">{t("business.weaknesses")}</h3>
          <ul>{detail.value.weaknesses.map((item) => <li key={item}>{item}</li>)}</ul>
          <h3 className="mjb-section-title">{t("business.nextAction")}</h3>
          <p>{detail.value.nextBestAction}</p>
        </section>
      )}

      {detail?.kind === "report" && (
        <section className="mjb-section" aria-labelledby="object-content">
          <h2 id="object-content" className="mjb-section-title">{detail.value.title}</h2>
          {detail.value.externalModified && (
            <p className="mjb-note" data-tone="warning" role="alert">
              {t("business.externalModified")}
            </p>
          )}
          <pre className="mjb-report-body">{detail.value.markdown}</pre>
        </section>
      )}

      {current !== "VALID" && (
        <section className="mjb-section" aria-labelledby="object-content">
          <h2 id="object-content" className="mjb-section-title">{t("object.notMounted")}</h2>
          <p className="mjb-note">{t("object.notMountedDescription")}</p>
          {controller && (
            <p className="mjb-note">{t("object.identity")}：{parsed.kind}:{parsed.entityId}</p>
          )}
        </section>
      )}
    </div>
  );
}