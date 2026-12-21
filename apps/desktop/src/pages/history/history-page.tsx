import {useEffect, useMemo, useState} from "react";
import {Link, useSearchParams} from "react-router-dom";
import {PageHeader} from "@/components/ui/page-header";
import {Button} from "@/components/ui/button";
import {Field} from "@/components/ui/field";
import {Input} from "@/components/ui/input";
import {LoadingState} from "@/components/ui/loading-state";
import {SegmentedControl} from "@/components/ui/segmented-control";
import {localizedError, useI18n} from "@/i18n";
import {businessIpc, isTauri, type HistoryRecord, type ReportSummary} from "@/services/ipc";
import {historyLink} from "@/pages/workbench/workbench-page";

type Filter = "all" | "analysis" | "interview" | "training" | "reports";

export function localDay(date: Date) {
  if (Number.isNaN(date.getTime())) return "";
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
}

export function HistoryPage() {
  const {t, locale} = useI18n();
  const [search] = useSearchParams();
  const [filter,setFilter] = useState<Filter>(search.has("reports") ? "reports" : "all");
  const [records,setRecords] = useState<HistoryRecord[]>([]);
  const [reports,setReports] = useState<ReportSummary[]>([]);
  const [query,setQuery] = useState("");
  const [day,setDay] = useState("");
  const [count,setCount] = useState(50);
  const [attempt,setAttempt] = useState(0);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const requested = search.get("record");
  const showReports = filter === "reports";
  useEffect(() => {
    let current = true;
    if (!isTauri()) return;
    setLoading(true);
    setError("");
    const load = async () => {
      try {
        if (filter === "reports") {
          const list = await businessIpc.reports.list({includeDeleted:true,limit:1000});
          if (current) setReports(list);
        } else {
          const list = await businessIpc.history.list(filter === "all" ? undefined : filter,1000);
          if (current) setRecords(list);
        }
      } catch (e) {
        if (current) setError(localizedError(e,t("business.loadFailed")));
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => {current = false;};
  }, [filter, attempt, t]);

  const items = useMemo(() => {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/);
    const source = showReports ? reports : records;
    const rows = source.map(item => {
      const history = "recordType" in item;
      const date = new Date(history ? item.createdAt : item.updatedAt);
      const text = (item.title + " " + (history ? item.summary : item.kind)).toLocaleLowerCase();
      return {item,date,day:localDay(date),text};
    }).filter(row => (!day || row.day === day) && terms.every(word => row.text.includes(word)));
    if (requested) rows.sort((a,b) => Number(b.item.id === requested) - Number(a.item.id === requested));
    return rows;
  }, [query, day, reports, records, requested, showReports]);
  const restore = async (id: string) => {
    setBusy(true);
    try {
      await businessIpc.reports.restore(id);
      setAttempt(n => n+1);
    } catch (e) {setError(localizedError(e,t("business.saveFailed")));}
    finally {setBusy(false);}
  };
  return <div className="mjb-page mjb-coach">
    <PageHeader title={t("business.historyTitle")}/>
    <SegmentedControl label={t("business.historyTitle")} value={filter} onChange={next => {setFilter(next); setCount(50);}}
      options={[
        {value:"all",label:t("business.all")},{value:"analysis",label:t("business.tabAnalysis")},
        {value:"interview",label:t("business.interviewTitle")},{value:"training",label:t("business.trainingTitle")},
        {value:"reports",label:t("desktop.reportHistory")},
      ]}/>
    <section className="mjb-section mjb-coach-fields">
      <Field label={t("desktop.searchHistory")}><Input type="search" value={query} onChange={event => {setQuery(event.target.value); setCount(50);}}/></Field>
      <Field label={t("desktop.reviewDate")}><Input type="date" value={day} onChange={event => {setDay(event.target.value); setCount(50);}}/></Field>
    </section>
    {error && <div role="alert" className="mjb-note" data-tone="danger">{error} <Button onClick={() => setAttempt(n => n+1)}>{t("common.retry")}</Button></div>}
    {loading ? <LoadingState/> : !items.length ? <p className="mjb-coach-hint">{t("business.historyEmpty")}</p> :
      items.slice(0,count).map(({item,date,day},i) => {
        const history = "recordType" in item;
        const deleted = !history && !!item.deletedAt;
        const url = history ? historyLink(item) : "/report/" + encodeURIComponent(item.id);
        return <div key={item.id}>
          {day !== items[i-1]?.day && <h2 className="mjb-section-title">{day}</h2>}
          <div className="mjb-business-row mjb-coach-row">
            <div className="mjb-business-main">
              {deleted ? <strong>{item.title} · {t("business.deleted")}</strong> : <Link to={url}>{item.title}</Link>}
              {history && item.summary && <p className="mjb-coach-hint">{item.summary}</p>}
            </div>
            <div className="mjb-business-actions">
              <time>{date.toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"})}</time>
              {history && <span>{item.score} / 100</span>}
              {deleted && <Button disabled={busy} onClick={() => void restore(item.id)}>{t("business.restore")}</Button>}
            </div>
          </div>
        </div>;
      })}
    {items.length > count && <Button onClick={() => setCount(n => n+50)}>{t("desktop.showMore")}</Button>}
  </div>;
}
