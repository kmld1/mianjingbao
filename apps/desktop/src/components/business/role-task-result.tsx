import { useI18n } from "@/i18n";
import { MetadataList } from "@/components/ui/metadata-list";
import type { RoleTaskResult } from "@/services/ipc";

const DIMENSION_KEYS = [
  "problemUnderstanding",
  "structuredThinking",
  "roleExpertise",
  "dataAwareness",
  "riskAwareness",
  "communication",
  "aiCollaboration",
] as const;

/**
 * 岗位任务专用评估结果：7 维分数、证据、扣分点、改进建议与证据卡。
 * 总分由 Rust `role_task.core.v1` Rubric 计算，AI 分数不直接作为正式成绩。
 */
export function RoleTaskResultView({ result }: { result: RoleTaskResult }) {
  const { t } = useI18n();
  const dimensionLabel = (name: string) =>
    (DIMENSION_KEYS as readonly string[]).includes(name)
      ? t(`business.roleDimension.${name}`)
      : name;
  const card = result.evidenceCard ?? {
    role: "",
    scenario: "",
    highlights: [],
    starStory: "",
    missingEvidence: [],
    resumeLine: "",
    reverseQuestionPrep: "",
    nextTrainingAdvice: "",
  };

  return (
    <article className="mjb-business-result" aria-label={t("business.roleResultTitle")}>
      <p className="mjb-business-score">
        {result.totalScore} <span className="mjb-business-muted">/ 100</span>
      </p>
      <MetadataList
        items={[
          { label: t("business.roleTaskRole"), value: result.roleKey || "—" },
          { label: t("business.roleResultRubric"), value: `${result.rubricKey} v${result.rubricVersion}` },
          { label: t("business.model"), value: `${result.providerId} / ${result.modelId}` },
          { label: t("business.roleResultTime"), value: result.createdAt },
        ]}
      />

      <h3 className="mjb-section-title">{t("business.roleResultDimensions")}</h3>
      <div className="mjb-ui-table-scroll">
        <table className="mjb-ui-table">
          <caption className="mjb-ui-visually-hidden">{t("business.roleResultDimensions")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("business.dimensions")}</th>
              <th scope="col">{t("business.overallScore")}</th>
              <th scope="col">{t("business.roleResultEvidence")}</th>
              <th scope="col">{t("business.roleResultDeduction")}</th>
              <th scope="col">{t("business.roleResultImprovement")}</th>
            </tr>
          </thead>
          <tbody>
            {result.dimensions.map((dimension) => (
              <tr key={dimension.dimension}>
                <td>{dimensionLabel(dimension.dimension)}</td>
                <td>{dimension.score}</td>
                <td>{dimension.evidence}</td>
                <td>{dimension.deduction}</td>
                <td>{dimension.improvement}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="mjb-section-title">{t("business.roleResultConcern")}</h3>
      <p>{result.biggestConcern}</p>
      {result.concernSource && (
        <p className="mjb-business-muted">
          {t("business.roleResultConcernSource")}：{result.concernSource}
        </p>
      )}
      {result.riskySnippets.length > 0 && (
        <>
          <h3 className="mjb-section-title">{t("business.roleResultRisky")}</h3>
          <ul>
            {result.riskySnippets.map((snippet) => (
              <li key={snippet}>{snippet}</li>
            ))}
          </ul>
        </>
      )}
      <h3 className="mjb-section-title">{t("business.roleResultAdvice")}</h3>
      <p>{result.correctionAdvice}</p>

      <h3 className="mjb-section-title">{t("business.roleResultCard")}</h3>
      <MetadataList
        items={[
          { label: t("business.roleResultRole"), value: card.role || "—" },
          { label: t("business.roleResultScenario"), value: card.scenario || "—" },
        ]}
      />
      {card.highlights.length > 0 && (
        <>
          <h4 className="mjb-section-title">{t("business.roleResultHighlights")}</h4>
          <ul>
            {card.highlights.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      <h4 className="mjb-section-title">{t("business.roleResultStar")}</h4>
      <p>{card.starStory}</p>
      {card.missingEvidence.length > 0 && (
        <>
          <h4 className="mjb-section-title">{t("business.roleResultMissingEvidence")}</h4>
          <ul>
            {card.missingEvidence.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      {card.resumeLine && (
        <>
          <h4 className="mjb-section-title">{t("business.roleResultResumeLine")}</h4>
          <p>{card.resumeLine}</p>
        </>
      )}
      {card.reverseQuestionPrep && (
        <>
          <h4 className="mjb-section-title">{t("business.roleResultReverse")}</h4>
          <p>{card.reverseQuestionPrep}</p>
        </>
      )}
      {card.nextTrainingAdvice && (
        <>
          <h4 className="mjb-section-title">{t("business.roleResultNextAdvice")}</h4>
          <p>{card.nextTrainingAdvice}</p>
        </>
      )}

      {result.improvementPlan.length > 0 && (
        <>
          <h3 className="mjb-section-title">{t("business.roleResultPlan")}</h3>
          <ul>
            {result.improvementPlan.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      {result.nextTrainingTasks.length > 0 && (
        <>
          <h3 className="mjb-section-title">{t("business.roleResultNextTasks")}</h3>
          <ul>
            {result.nextTrainingTasks.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      {result.followUpAnswers.length > 0 && (
        <>
          <h3 className="mjb-section-title">{t("business.roleResultFollowUps")}</h3>
          <ul>
            {result.followUpAnswers.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        </>
      )}
      <p className="mjb-business-muted">{result.confidenceNote}</p>
    </article>
  );
}