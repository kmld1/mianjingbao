const TRAINING_LABEL_KEYS: Record<string, string> = {
  personal_contribution: "skill.personalContribution",
  logic: "dimension.logic",
  expression: "dimension.expression",
  professionalism: "dimension.professionalism",
  structure: "dimension.structure",
  depth: "dimension.depth",
};

export function formatTrainingLabel(value: string, translate: (key: string) => string): string {
  return TRAINING_LABEL_KEYS[value] ? translate(TRAINING_LABEL_KEYS[value]) : value;
}
