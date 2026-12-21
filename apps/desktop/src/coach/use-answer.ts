import {useCallback, useEffect, useRef, useState} from "react";
import {draftRegistry} from "@/app/draft-registry";
import {DraftWriteQueue} from "@/pages/role-preparation/draft-write-queue";
import {businessIpc} from "@/services/ipc";
import {localizedError, useI18n} from "@/i18n";

type Answer = {answer: string; followUps: string};
const blank: Answer = {answer: "", followUps: ""};

/** One queue per round or task. The database consumes only the matching
 * draft in the transaction that commits the formal answer. */
export function useAnswer(kind: "interview" | "training", id?: string) {
  const {t, locale} = useI18n();
  const [value, set] = useState(blank);
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const queue = useRef<DraftWriteQueue<Answer> | null>(null);
  const latest = useRef(blank);
  const timer = useRef<number | undefined>(undefined);
  const inFlight = useRef("");
  const [request, setRequest] = useState("");
  const [retry, setRetry] = useState(0);
  const en = locale === "en";
  const fail = useCallback((e: unknown) => setError(localizedError(e, t("business.saveFailed"))), [t]);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    const current = queue.current;
    const wrote = await current?.flush();
    if (current === queue.current && wrote) {
      setSaved(true);
      setError("");
    }
    return wrote;
  }, []);

  useEffect(() => {
    let active = true;
    queue.current = null;
    setLoaded("");
    setSaved(false);
    setError("");
    set(blank);
    latest.current = blank;
    if (id) {
      void businessIpc.drafts.get(kind, id).then(draft => {
        if (!active) return;
        const text = draft?.content.answer;
        const follow = draft?.content.followUps;
        const restored = {answer: typeof text === "string" ? text : "", followUps: typeof follow === "string" ? follow : ""};
        queue.current = new DraftWriteQueue(restored, draft?.version, async (data, version) => {
          const result = await businessIpc.drafts.save(kind, id, data, version);
          return result.version;
        });
        latest.current = restored;
        set(restored);
        setSaved(!!draft);
        setLoaded(id);
      }).catch(e => { if (active) fail(e); });
    }
    return () => {
      active = false;
      window.clearTimeout(timer.current);
    };
  }, [id, kind, retry]); // A locale change must not reset an unsaved answer.

  useEffect(() => draftRegistry.register("section:" + kind, async () => {
    const wrote = await flush();
    if (inFlight.current) return {status: "blocked", message: en
      ? "A request is running. Cancel it before leaving."
      : "模型正在生成，请先取消请求或等待完成。"};
    return {status: wrote ? "saved" : "clean"};
  }), [en, kind, flush]);

  function update(patch: Partial<Answer>) {
    if (inFlight.current || !queue.current || id !== loaded) return;
    const next = {...latest.current, ...patch};
    latest.current = next;
    set(next);
    setSaved(false);
    queue.current.update(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush().catch(fail); }, 180);
  }

  async function start(key: string) {
    if (inFlight.current) return false;
    inFlight.current = key;
    setRequest(key);
    try {
      await flush();
      return true;
    } catch (e) {
      finish();
      fail(e);
      return false;
    }
  }
  function finish() {
    inFlight.current = "";
    setRequest("");
  }
  async function cancel() {
    if (!request) return;
    try { await businessIpc.analyses.cancel(request); }
    catch (e) { fail(e); }
  }
  return {
    answer: id === loaded ? value.answer : "", followUps: id === loaded ? value.followUps : "",
    ready: !!id && loaded === id, request, error, saved, start, finish, cancel, flush,
    retry: () => queue.current ? void flush().catch(fail) : setRetry(n => n + 1),
    setAnswer: (answer: string) => update({answer}),
    setFollowUps: (followUps: string) => update({followUps}),
    append: (text: string) => update({answer: [latest.current.answer, text].filter(Boolean).join("\n")}),
  };
}
export type AnswerDraft = ReturnType<typeof useAnswer>;
