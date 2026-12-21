import { useCallback, useEffect, useRef, useState } from "react";
import type { CoachAction, CoachView } from "@mianjingbao/contracts";
import { businessIpc, coachIpc, isTauri, type PreparationCase } from "@/services/ipc";
import { localizedError, useI18n } from "@/i18n";

const changed = "mjb:coach-changed";
export const refreshCoach = () => window.dispatchEvent(new Event(changed));

export async function selectCase(id: string) {
  const item = await coachIpc.view(id);
  await coachIpc.change(item, {type: "select"});
  refreshCoach();
}

/** Never keep a cross-library profile in the query cache or web storage. */
export function useCoach(caseId?: string, query?: string) {
  const {t} = useI18n();
  const [data, setData] = useState<CoachView>();
  const [cases, setCases] = useState<PreparationCase[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    if (!isTauri()) return;
    const n = ++request.current;
    try {
      const [next, roles] = await Promise.all([coachIpc.view(caseId, query), businessIpc.cases.list()]);
      if (request.current !== n) return;
      setCases(roles.filter(item => !item.deletedAt));
      setData(next);
      setError("");
    } catch (e) {
      if (request.current !== n) return;
      setData(undefined);
      setCases([]);
      setError(localizedError(e, t("business.loadFailed")));
    }
  }, [caseId, query, t]);
  useEffect(() => {
    const reload = () => { void load(); };
    reload();
    window.addEventListener(changed, reload);
    return () => {
      ++request.current;
      window.removeEventListener(changed, reload);
    };
  }, [load]);

  async function act(action: CoachAction, target?: string) {
    if (lock.current || !data) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const id = await coachIpc.change(target ? {...data, caseId: target} : data, action);
      refreshCoach();
      return id;
    } catch (e) {
      await load();
      setError(localizedError(e, t("business.saveFailed")));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const view = caseId && data?.caseId !== caseId ? undefined : data;
  return {data: view, cases, role: cases.find(item => item.id === view?.caseId), act, load, error, busy};
}
export type Coach = ReturnType<typeof useCoach>;
