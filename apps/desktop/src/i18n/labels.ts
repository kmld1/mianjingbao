/**
 * 稳定枚举值 → 本地化标签。
 *
 * 未收录的值原样显示（便于诊断），不得把内部 ID 伪装成产品文案。
 */
type Translate = (key: string) => string;

function label(t: Translate, prefix: string, value: string): string {
  if (!value) return "—";
  const key = `business.${prefix}_${value}`;
  const text = t(key);
  return text === key ? value : text;
}

export const statusLabel = (t: Translate, value: string) => label(t, "status", value);
export const difficultyLabel = (t: Translate, value: string) => label(t, "difficulty", value);
export const levelLabel = (t: Translate, value: string) => label(t, "level", value);
export const memoryLayerLabel = (t: Translate, value: string) => label(t, "layer", value);
export const caseStageLabel = (t: Translate, value: string) => label(t, "stage", value);
export const skillLabel = (t: Translate, value: string) => {
  if (!value) return "—";
  const key = `business.skillName.${value}`;
  const text = t(key);
  return text === key ? value : text;
};