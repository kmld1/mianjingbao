import {Button} from "@/components/ui/button";
import {useI18n} from "@/i18n";
import type {AnswerDraft} from "./use-answer";

export function AnswerStatus({draft}: {draft: AnswerDraft}) {
  const en = useI18n().locale === "en";
  if (draft.error) return <div role="alert" className="mjb-note" data-tone="danger">
    {draft.error} <Button size="sm" onClick={draft.retry}>{en ? "Retry" : "重试"}</Button>
  </div>;
  if (draft.request) return <Button size="sm" onClick={() => void draft.cancel()}>
    {en ? "Cancel request" : "取消生成"}
  </Button>;
  if (!draft.saved) return null;
  return <span className="mjb-business-muted" role="status">{en ? "Draft saved locally" : "草稿已保存到本机"}</span>;
}
