//! Analysis Repository。
//!
//! 写入门禁：新分析必须 `output_status = complete`，总分必须等于维度加权结果。
//! 旧版 AI 总分（`score_source = legacy_ai`）只读导入，不参与新趋势。

use serde_json::Value;
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{Analysis, AnalysisDimension, AnalysisSummary};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const COLUMNS: &str = "id, resume_id, jd_id, case_id, overall_score, score_source,
    scoring_engine_version, rubric_key, rubric_version, summary, transcript, next_best_action,
    strengths_json, weaknesses_json, suggestions_json, per_question_json, drill_plan_json,
    model_provider_id, model_name, prompt_version, output_status, legacy_extra_json,
    created_at, updated_at, deleted_at";

#[derive(Debug, Clone)]
pub struct NewAnalysis {
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub case_id: Option<String>,
    pub overall_score: u8,
    pub score_source: String,
    pub scoring_engine_version: String,
    pub rubric_key: String,
    pub rubric_version: String,
    pub summary: String,
    pub transcript: String,
    pub next_best_action: String,
    pub strengths: Vec<String>,
    pub weaknesses: Vec<String>,
    pub suggestions: Vec<String>,
    pub per_question: Value,
    pub drill_plan: Value,
    pub dimensions: Vec<AnalysisDimension>,
    pub model_provider_id: String,
    pub model_name: String,
    pub prompt_version: String,
    pub output_status: String,
}

/// 规则化总分：维度分 × 权重，四舍五入到整数。与 `services::scoring` 的公式一致。
pub fn weighted_total(dimensions: &[AnalysisDimension]) -> u8 {
    let total: f64 = dimensions
        .iter()
        .map(|dimension| f64::from(dimension.score) * dimension.weight)
        .sum();
    total.round().clamp(0.0, 100.0) as u8
}

fn parse_json_value(raw: &str, label: &str) -> Result<Value, AppError> {
    serde_json::from_str(raw)
        .map_err(|_| AppError::new("DATABASE_ERROR", format!("{label}数据损坏，无法解析。")))
}

fn parse_json_vec(raw: &str, label: &str) -> Result<Vec<String>, AppError> {
    serde_json::from_str(raw)
        .map_err(|_| AppError::new("DATABASE_ERROR", format!("{label}数据损坏，无法解析。")))
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|_| AppError::internal("分析 JSON 序列化失败。"))
}

fn map_analysis(
    row: &sqlx::sqlite::SqliteRow,
    dimensions: Vec<AnalysisDimension>,
) -> Result<Analysis, AppError> {
    let strengths_raw: String = row
        .try_get("strengths_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    let weaknesses_raw: String = row
        .try_get("weaknesses_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    let suggestions_raw: String = row
        .try_get("suggestions_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    let per_question_raw: String = row
        .try_get("per_question_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    let drill_plan_raw: String = row
        .try_get("drill_plan_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    let legacy_extra_raw: String = row
        .try_get("legacy_extra_json")
        .map_err(|_| AppError::database("分析数据读取失败。"))?;
    Ok(Analysis {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        resume_id: super::opt_string(row, "resume_id"),
        jd_id: super::opt_string(row, "jd_id"),
        case_id: super::opt_string(row, "case_id"),
        overall_score: row
            .try_get::<i64, _>("overall_score")
            .map_err(|_| AppError::database("分析数据读取失败。"))? as u8,
        score_source: row
            .try_get("score_source")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        scoring_engine_version: row
            .try_get("scoring_engine_version")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        rubric_key: row
            .try_get("rubric_key")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        rubric_version: row
            .try_get("rubric_version")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        transcript: row
            .try_get("transcript")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        next_best_action: row
            .try_get("next_best_action")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        strengths: parse_json_vec(&strengths_raw, "分析 strengths")?,
        weaknesses: parse_json_vec(&weaknesses_raw, "分析 weaknesses")?,
        suggestions: parse_json_vec(&suggestions_raw, "分析 suggestions")?,
        per_question: parse_json_value(&per_question_raw, "分析 perQuestion")?,
        drill_plan: parse_json_value(&drill_plan_raw, "分析 drillPlan")?,
        dimensions,
        model_provider_id: row
            .try_get("model_provider_id")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        model_name: row
            .try_get("model_name")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        prompt_version: row
            .try_get("prompt_version")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        output_status: row
            .try_get("output_status")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        legacy_extra: parse_json_value(&legacy_extra_raw, "分析 legacyExtra")?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("分析数据读取失败。"))?,
        deleted_at: super::opt_string(row, "deleted_at"),
    })
}

async fn load_dimensions(
    pool: &SqlitePool,
    analysis_id: &str,
) -> Result<Vec<AnalysisDimension>, AppError> {
    let rows = sqlx::query(
        "SELECT dimension, score, weight, evidence FROM analysis_dimension
         WHERE analysis_id = ?1 ORDER BY dimension",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| AnalysisDimension {
            dimension: row.get("dimension"),
            score: row.get::<i64, _>("score") as u8,
            weight: row.get("weight"),
            evidence: row.get("evidence"),
        })
        .collect())
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<Analysis>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM analysis WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    match row {
        Some(row) => {
            let dimensions = load_dimensions(pool, id).await?;
            Ok(Some(map_analysis(&row, dimensions)?))
        }
        None => Ok(None),
    }
}

pub async fn list(
    pool: &SqlitePool,
    include_deleted: bool,
    limit: i64,
) -> Result<Vec<AnalysisSummary>, AppError> {
    let sql = if include_deleted {
        "SELECT id, resume_id, jd_id, overall_score, score_source, summary, created_at, deleted_at
         FROM analysis WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2"
    } else {
        "SELECT id, resume_id, jd_id, overall_score, score_source, summary, created_at, deleted_at
         FROM analysis WHERE owner_id = ?1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT ?2"
    };
    let rows = sqlx::query(sql)
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| AnalysisSummary {
            id: row.get("id"),
            resume_id: row.get("resume_id"),
            jd_id: row.get("jd_id"),
            overall_score: row.get::<i64, _>("overall_score") as u8,
            score_source: row.get("score_source"),
            summary: row.get("summary"),
            created_at: row.get("created_at"),
            deleted_at: row.get("deleted_at"),
        })
        .collect())
}

pub async fn create(pool: &SqlitePool, input: NewAnalysis) -> Result<Analysis, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let analysis = insert(&mut tx, input, None).await?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(analysis)
}

pub(crate) struct SourceVersions<'a> {
    pub resume: &'a crate::db::models::Resume,
    pub jd: &'a crate::db::models::JobDescription,
}

pub(crate) async fn insert(
    tx: &mut sqlx::SqliteConnection,
    input: NewAnalysis,
    source: Option<&SourceVersions<'_>>,
) -> Result<Analysis, AppError> {
    if input.output_status != "complete" {
        return Err(AppError::new(
            "AI_OUTPUT_INCOMPLETE",
            "模型输出未确认完整，分析结果未写入正式数据。",
        )
        .with_details(serde_json::json!({ "outputStatus": input.output_status })));
    }
    if input.summary.trim().is_empty() {
        return Err(AppError::validation("分析摘要不能为空。"));
    }
    if input.dimensions.is_empty() {
        return Err(AppError::validation("分析缺少维度评分。"));
    }
    let mut seen = std::collections::HashSet::new();
    for dimension in &input.dimensions {
        if !seen.insert(dimension.dimension.as_str()) {
            return Err(AppError::validation("分析维度重复。"));
        }
        if dimension.score > 100 {
            return Err(AppError::validation("维度分数必须在 0–100 之间。"));
        }
        if !(0.0..=1.0).contains(&dimension.weight) {
            return Err(AppError::validation("维度权重必须在 0–1 之间。"));
        }
    }
    let weight_sum: f64 = input.dimensions.iter().map(|d| d.weight).sum();
    if (weight_sum - 1.0).abs() > 0.001 {
        return Err(AppError::validation("维度权重之和必须为 1。"));
    }
    if input.score_source == "rust_scoring"
        && weighted_total(&input.dimensions) != input.overall_score
    {
        return Err(AppError::new(
            "SCORE_INTEGRITY_ERROR",
            "分析总分与维度加权结果不一致，已拒绝写入。",
        ));
    }

    for (id, table, label) in [
        (input.resume_id.as_deref(), "resume", "简历"),
        (input.jd_id.as_deref(), "job_description", "JD"),
        (input.case_id.as_deref(), "preparation_case", "岗位准备"),
    ] {
        if let Some(id) = id {
            let sql = format!(
                "SELECT COUNT(*) FROM {table} WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL"
            );
            let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .bind(id)
                .bind(OWNER_ID)
                .fetch_one(&mut *tx)
                .await
                .map_err(map_sqlx)?;
            if count == 0 {
                return Err(AppError::validation(format!(
                    "关联的{label}不存在或已被删除。"
                )));
            }
        }
    }

    if let Some(source) = source {
        let unchanged: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM resume WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL
                AND title = ?3 AND content = ?4 AND updated_at = ?5)
             AND EXISTS(SELECT 1 FROM job_description WHERE id = ?6 AND owner_id = ?2 AND deleted_at IS NULL
                AND company = ?7 AND position = ?8 AND content = ?9 AND updated_at = ?10)",
        )
        .bind(&source.resume.id)
        .bind(OWNER_ID)
        .bind(&source.resume.title)
        .bind(&source.resume.content)
        .bind(&source.resume.updated_at)
        .bind(&source.jd.id)
        .bind(&source.jd.company)
        .bind(&source.jd.position)
        .bind(&source.jd.content)
        .bind(&source.jd.updated_at)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        if !unchanged {
            return Err(AppError::conflict("源简历或 JD 已更改，请重新发起分析。"));
        }
    }

    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let strengths = to_json(&input.strengths)?;
    let weaknesses = to_json(&input.weaknesses)?;
    let suggestions = to_json(&input.suggestions)?;
    let per_question = to_json(&input.per_question)?;
    let drill_plan = to_json(&input.drill_plan)?;

    sqlx::query(
        "INSERT INTO analysis(id, owner_id, resume_id, jd_id, case_id, overall_score, score_source,
             scoring_engine_version, rubric_key, rubric_version, summary, transcript, next_best_action,
             strengths_json, weaknesses_json, suggestions_json, per_question_json, drill_plan_json,
             model_provider_id, model_name, prompt_version, output_status, legacy_extra_json,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18,
                 ?19, ?20, ?21, ?22, '{}', ?23, ?23)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.resume_id.as_deref())
    .bind(input.jd_id.as_deref())
    .bind(input.case_id.as_deref())
    .bind(i64::from(input.overall_score))
    .bind(&input.score_source)
    .bind(&input.scoring_engine_version)
    .bind(&input.rubric_key)
    .bind(&input.rubric_version)
    .bind(input.summary.trim())
    .bind(&input.transcript)
    .bind(&input.next_best_action)
    .bind(&strengths)
    .bind(&weaknesses)
    .bind(&suggestions)
    .bind(&per_question)
    .bind(&drill_plan)
    .bind(&input.model_provider_id)
    .bind(&input.model_name)
    .bind(&input.prompt_version)
    .bind(&input.output_status)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    for dimension in &input.dimensions {
        sqlx::query(
            "INSERT INTO analysis_dimension(analysis_id, dimension, score, weight, evidence)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .bind(&id)
        .bind(&dimension.dimension)
        .bind(i64::from(dimension.score))
        .bind(dimension.weight)
        .bind(&dimension.evidence)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }

    if let Some(case_id) = &input.case_id {
        sqlx::query(
            "UPDATE preparation_case SET latest_analysis_id = ?1, current_stage = 'analysis', updated_at = ?2
             WHERE id = ?3 AND owner_id = ?4",
        )
        .bind(&id)
        .bind(&now)
        .bind(case_id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }

    let history_id = uuid::Uuid::new_v4().to_string();
    let history_detail = serde_json::json!({
        "analysisId": id,
        "resumeId": input.resume_id,
        "jdId": input.jd_id,
        "caseId": input.case_id,
        "scoreSource": input.score_source,
        "resumeUpdatedAt": source.map(|source| &source.resume.updated_at),
        "jdUpdatedAt": source.map(|source| &source.jd.updated_at),
        "dimensions": input.dimensions,
    });
    let history_title: String = input.summary.chars().take(80).collect();
    sqlx::query(
        "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json, analysis_id, created_at)
         VALUES (?1, ?2, 'analysis', ?3, ?4, ?5, ?6, ?7, ?8)",
    )
    .bind(&history_id)
    .bind(OWNER_ID)
    .bind(&history_title)
    .bind(super::excerpt(&input.summary, 200))
    .bind(i64::from(input.overall_score))
    .bind(serde_json::to_string(&history_detail).unwrap_or_else(|_| "{}".into()))
    .bind(&id)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM analysis WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let mut dimensions = input.dimensions;
    dimensions.sort_by(|a, b| a.dimension.cmp(&b.dimension));
    map_analysis(&row, dimensions)
}

pub async fn soft_delete(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE analysis SET deleted_at = ?1, updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND deleted_at IS NULL",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "分析不存在或已删除。"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::{CreateJobDescriptionInput, CreateResumeInput};
    use crate::db::{Database, repo};

    async fn seed(db: &Database) -> (String, String) {
        let resume = repo::resume::create(
            db.pool(),
            &CreateResumeInput {
                title: "简历".into(),
                content: "五年后端经验".into(),
                is_default: true,
            },
        )
        .await
        .unwrap();
        let jd = repo::jd::create(
            db.pool(),
            &CreateJobDescriptionInput {
                company: "示例".into(),
                position: "后端".into(),
                location: None,
                category: "backend".into(),
                content: "Rust 后端".into(),
            },
        )
        .await
        .unwrap();
        (resume.id, jd.id)
    }

    fn new_analysis(resume_id: String, jd_id: String) -> NewAnalysis {
        let dimensions = vec![
            AnalysisDimension {
                dimension: "logic".into(),
                score: 80,
                weight: 0.5,
                evidence: "结构清晰".into(),
            },
            AnalysisDimension {
                dimension: "depth".into(),
                score: 60,
                weight: 0.5,
                evidence: "深度一般".into(),
            },
        ];
        NewAnalysis {
            resume_id: Some(resume_id),
            jd_id: Some(jd_id),
            case_id: None,
            overall_score: weighted_total(&dimensions),
            score_source: "rust_scoring".into(),
            scoring_engine_version: "analysis.v1".into(),
            rubric_key: "analysis.match.v1".into(),
            rubric_version: "1".into(),
            summary: "整体匹配良好，深度待提升。".into(),
            transcript: "分析记录正文。".into(),
            next_best_action: "补一个高并发项目案例。".into(),
            strengths: vec!["结构清晰".into()],
            weaknesses: vec!["深度不足".into()],
            suggestions: vec!["补充量化指标".into()],
            per_question: serde_json::json!([{ "question": "介绍项目", "score": 70 }]),
            drill_plan: serde_json::json!([{ "focus": "深度" }]),
            dimensions,
            model_provider_id: "fake".into(),
            model_name: "fake-model".into(),
            prompt_version: "analysis.v1".into(),
            output_status: "complete".into(),
        }
    }

    #[tokio::test]
    async fn persists_analysis_dimensions_and_history() {
        let db = Database::open_in_memory().await.unwrap();
        let (resume_id, jd_id) = seed(&db).await;
        let created = create(db.pool(), new_analysis(resume_id, jd_id))
            .await
            .unwrap();
        assert_eq!(created.overall_score, 70);
        assert_eq!(created.dimensions.len(), 2);
        let history = repo::history::list(db.pool(), None, 10).await.unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].record_type, "analysis");
        assert_eq!(history[0].score, 70);
    }

    #[tokio::test]
    async fn rejects_truncated_output() {
        let db = Database::open_in_memory().await.unwrap();
        let (resume_id, jd_id) = seed(&db).await;
        let mut input = new_analysis(resume_id, jd_id);
        input.output_status = "truncated".into();
        let err = create(db.pool(), input).await.unwrap_err();
        assert_eq!(err.code, "AI_OUTPUT_INCOMPLETE");
        assert!(
            repo::analysis::list(db.pool(), false, 10)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn rejects_ai_total_that_disagrees_with_dimensions() {
        let db = Database::open_in_memory().await.unwrap();
        let (resume_id, jd_id) = seed(&db).await;
        let mut input = new_analysis(resume_id, jd_id);
        input.overall_score = 99;
        let err = create(db.pool(), input).await.unwrap_err();
        assert_eq!(err.code, "SCORE_INTEGRITY_ERROR");
    }

    #[tokio::test]
    async fn rejects_empty_dimensions_and_bad_weights() {
        let db = Database::open_in_memory().await.unwrap();
        let (resume_id, jd_id) = seed(&db).await;
        let mut input = new_analysis(resume_id, jd_id);
        input.dimensions.clear();
        assert_eq!(
            create(db.pool(), input).await.unwrap_err().code,
            "VALIDATION_ERROR"
        );

        let (resume_id, jd_id) = seed(&db).await;
        let mut input = new_analysis(resume_id, jd_id);
        input.dimensions[0].weight = 0.9;
        input.overall_score = weighted_total(&input.dimensions);
        assert_eq!(
            create(db.pool(), input).await.unwrap_err().code,
            "VALIDATION_ERROR"
        );
    }

    #[test]
    fn weighted_total_rounds_half_up() {
        let dims = vec![
            AnalysisDimension {
                dimension: "a".into(),
                score: 75,
                weight: 0.5,
                evidence: String::new(),
            },
            AnalysisDimension {
                dimension: "b".into(),
                score: 76,
                weight: 0.5,
                evidence: String::new(),
            },
        ];
        assert_eq!(weighted_total(&dims), 76);
    }
}
