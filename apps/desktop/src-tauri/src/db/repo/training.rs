//! TrainingTask Repository + Rubric v2 确定性评分。
//!
//! - 正式分数由本模块的确定性 Rubric 计算，AI 只提供维度分与反馈。
//! - 同一任务、同一答案重复评测不新增独立证据（attempt fingerprint 唯一）。
//! - 删除/排除证据后，证据不再计入技能画像。

use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{GrowthSnapshot, TrainingTask};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub const TRAINING_RUBRIC_KEY: &str = "training.core.v2";
pub const TRAINING_RUBRIC_VERSION: &str = "2";
pub const TRAINING_WEIGHTS: [(&str, f64); 5] = [
    ("relevance", 0.25),
    ("structure", 0.20),
    ("evidence", 0.25),
    ("depth", 0.15),
    ("clarity", 0.15),
];

pub struct NewTrainingTask {
    pub title: String,
    pub target_weakness: String,
    pub skill_key: String,
    pub question_kind: String,
    pub question_text: String,
    pub case_id: Option<String>,
    pub difficulty: String,
    pub priority: String,
    pub parent_task_id: String,
}

/// 自动训练任务的生成依据。与任务同事务写入，报告与审计均可追溯。
pub struct GenerationBasis {
    pub skill_key: String,
    pub source_kind: String,
    pub source_id: String,
    pub basis: serde_json::Value,
}

pub struct TrainingEvaluation {
    pub dimensions: Vec<(String, u8)>,
    pub feedback: String,
    pub next_action: String,
    pub output_status: String,
    pub provenance: Option<EvaluationProvenance>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationProvenance {
    pub request_id: String,
    pub provider_id: String,
    pub model_id: String,
    pub model_version: Option<String>,
    pub prompt_version: String,
    pub prompt_sha256: String,
    pub parameters: Value,
}

fn fingerprint(task: &TrainingTask, answer: &str) -> String {
    let mut hasher = Sha256::new();
    for text in [&task.id, &task.question_text, answer] {
        hasher.update((text.len() as u64).to_le_bytes());
        hasher.update(text.as_bytes());
    }
    hex::encode(hasher.finalize())
}

async fn check_request<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
    request: &str,
    id: &str,
    fingerprint: &str,
) -> Result<(), AppError> {
    let stored: Option<(String, String)> = sqlx::query_as(
        "SELECT task_id, answer_fingerprint FROM training_evaluation_provenance
         WHERE owner_id=? AND request_id=?",
    )
    .bind(OWNER_ID)
    .bind(request)
    .fetch_optional(executor)
    .await
    .map_err(map_sqlx)?;
    if stored.is_some_and(|(task, answer)| task != id || answer != fingerprint) {
        return Err(AppError::conflict("训练请求 ID 已绑定其他任务或回答。"));
    }
    Ok(())
}

pub async fn replay(
    pool: &SqlitePool,
    task: &TrainingTask,
    request: &str,
    answer: &str,
) -> Result<Option<TrainingTask>, AppError> {
    check_request(pool, request, &task.id, &fingerprint(task, answer)).await?;
    Ok((task.status == "completed").then(|| task.clone()))
}

fn map_task(row: &sqlx::sqlite::SqliteRow) -> Result<TrainingTask, AppError> {
    Ok(TrainingTask {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        task_type: row
            .try_get("type")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        target_weakness: row
            .try_get("target_weakness")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        pre_score: row
            .try_get::<i64, _>("pre_score")
            .map_err(|_| AppError::database("训练任务读取失败。"))? as u8,
        post_score: row
            .try_get::<i64, _>("post_score")
            .map_err(|_| AppError::database("训练任务读取失败。"))? as u8,
        skill_key: row
            .try_get("skill_key")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        question_kind: row
            .try_get("question_kind")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        question_text: row
            .try_get("question_text")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        rubric_key: row
            .try_get("rubric_key")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        rubric_version: row
            .try_get("rubric_version")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        parent_task_id: row
            .try_get("parent_task_id")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        case_id: super::opt_string(row, "case_id"),
        role_task_id: row.try_get("role_task_id").unwrap_or_default(),
        difficulty: row
            .try_get("difficulty")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        priority: row
            .try_get("priority")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        feedback: row
            .try_get("feedback")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        next_action: row
            .try_get("next_action")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        answer_text: row.try_get("answer_text").unwrap_or_default(),
        tasks: {
            let raw: String = row
                .try_get("tasks_json")
                .map_err(|_| AppError::database("训练任务读取失败。"))?;
            serde_json::from_str(&raw)
                .map_err(|_| AppError::new("DATABASE_ERROR", "训练任务子项数据损坏。"))?
        },
        completed_at: super::opt_string(row, "completed_at"),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("训练任务读取失败。"))?,
    })
}

const COLUMNS: &str = "id, title, type, status, target_weakness, pre_score, post_score, skill_key,
    question_kind, question_text, rubric_key, rubric_version, parent_task_id, case_id, role_task_id,
    difficulty, priority, feedback, next_action, answer_text, tasks_json, completed_at, created_at, updated_at";

/// Rubric v2 确定性总分。缺少任一维度、未知维度或分数越界均拒绝。
pub fn rubric_v2_total(dimensions: &[(String, u8)]) -> Result<u8, AppError> {
    let mut total = 0.0;
    for (expected, weight) in TRAINING_WEIGHTS {
        let matches: Vec<&(String, u8)> = dimensions
            .iter()
            .filter(|(name, _)| name == expected)
            .collect();
        if matches.len() != 1 {
            return Err(AppError::validation(format!(
                "训练评分缺少或不唯一的维度：{expected}"
            )));
        }
        let score = matches[0].1;
        if score > 100 {
            return Err(AppError::validation("维度分数必须在 0–100 之间。"));
        }
        total += f64::from(score) * weight;
    }
    let known = |name: &str| {
        TRAINING_WEIGHTS
            .iter()
            .any(|(expected, _)| *expected == name)
    };
    if dimensions.iter().any(|(name, _)| !known(name)) {
        return Err(AppError::validation("训练评分包含未知维度。"));
    }
    Ok(total.round().clamp(0.0, 100.0) as u8)
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<TrainingTask>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM training_task WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_task).transpose()
}

pub async fn list(
    pool: &SqlitePool,
    status: Option<&str>,
    limit: i64,
) -> Result<Vec<TrainingTask>, AppError> {
    let rows = if let Some(status) = status {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM training_task WHERE owner_id = ?1 AND status = ?2
             ORDER BY created_at DESC LIMIT ?3"
        )))
        .bind(OWNER_ID)
        .bind(status)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM training_task WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2"
        )))
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    rows.iter().map(map_task).collect()
}

pub async fn create(pool: &SqlitePool, input: &NewTrainingTask) -> Result<TrainingTask, AppError> {
    create_with_gap_suggestion(pool, input, None).await
}

pub async fn create_with_gap_suggestion(
    pool: &SqlitePool,
    input: &NewTrainingTask,
    gap_result_id: Option<&str>,
) -> Result<TrainingTask, AppError> {
    validate_new(input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    if let Some(id) = gap_result_id {
        super::gap::validate_training_suggestion(
            &mut tx,
            &input.skill_key,
            id,
            &input.question_text,
        )
        .await?;
    }
    insert_task(&mut tx, input, &id, &now).await?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("训练任务写入后无法读取。"))
}

fn validate_new(input: &NewTrainingTask) -> Result<(), AppError> {
    if input.title.trim().is_empty() || input.question_text.trim().is_empty() {
        return Err(AppError::validation("训练标题与题目不能为空。"));
    }
    if input.skill_key.trim().is_empty() {
        return Err(AppError::validation("训练技能不能为空。"));
    }
    if !["easy", "medium", "hard"].contains(&input.difficulty.as_str()) {
        return Err(AppError::validation("不支持的任务难度。"));
    }
    Ok(())
}

pub(crate) async fn insert_task(
    conn: &mut sqlx::SqliteConnection,
    input: &NewTrainingTask,
    id: &str,
    now: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO training_task(id, owner_id, title, type, status, target_weakness, pre_score,
             post_score, skill_key, question_kind, question_text, rubric_key, rubric_version,
             parent_task_id, case_id, difficulty, priority, tasks_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'practice', 'pending', ?4, 0, 0, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, '[]', ?14, ?14)",
    )
    .bind(id)
    .bind(OWNER_ID)
    .bind(input.title.trim())
    .bind(&input.target_weakness)
    .bind(&input.skill_key)
    .bind(&input.question_kind)
    .bind(&input.question_text)
    .bind(TRAINING_RUBRIC_KEY)
    .bind(TRAINING_RUBRIC_VERSION)
    .bind(&input.parent_task_id)
    .bind(input.case_id.as_deref())
    .bind(&input.difficulty)
    .bind(&input.priority)
    .bind(now)
    .execute(&mut *conn)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

/// 自动生成训练任务：任务行与生成依据同事务提交。
pub async fn create_generated(
    pool: &SqlitePool,
    input: &NewTrainingTask,
    basis: &GenerationBasis,
) -> Result<Option<TrainingTask>, AppError> {
    validate_new(input)?;
    if basis.source_id.trim().is_empty() {
        return Err(AppError::validation("自动训练任务缺少生成来源。"));
    }
    let basis_json = serde_json::to_string(&basis.basis)
        .map_err(|_| AppError::internal("训练生成依据序列化失败。"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    if open_generated_exists(&mut tx, &basis.skill_key, &basis.source_id).await? {
        tx.commit().await.map_err(map_sqlx)?;
        return Ok(None);
    }
    insert_task(&mut tx, input, &id, &now).await?;
    sqlx::query(
        "INSERT INTO training_generation(task_id, owner_id, skill_key, source_kind, source_id,
             basis_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(&basis.skill_key)
    .bind(&basis.source_kind)
    .bind(&basis.source_id)
    .bind(&basis_json)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .map(Some)
        .ok_or_else(|| AppError::internal("训练任务写入后无法读取。"))
}

/// 同一技能与来源是否已有未完成的自动生成任务。
async fn open_generated_exists(
    conn: &mut sqlx::SqliteConnection,
    skill_key: &str,
    source_id: &str,
) -> Result<bool, AppError> {
    let exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM training_generation g
         JOIN training_task t ON t.id = g.task_id
         WHERE g.owner_id = ?1 AND g.skill_key = ?2 AND g.source_id = ?3
           AND t.status IN ('pending', 'active')",
    )
    .bind(OWNER_ID)
    .bind(skill_key)
    .bind(source_id)
    .fetch_one(conn)
    .await
    .map_err(map_sqlx)?;
    Ok(exists > 0)
}

pub async fn generation_basis(
    pool: &SqlitePool,
    task_id: &str,
) -> Result<Option<serde_json::Value>, AppError> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT skill_key, source_kind, source_id, basis_json, created_at
         FROM training_generation WHERE task_id = ?1 AND owner_id = ?2",
    )
    .bind(task_id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(row.map(|row| {
        let basis: serde_json::Value = serde_json::from_str(&row.get::<String, _>("basis_json"))
            .unwrap_or_else(|_| serde_json::json!({"status":"CORRUPT_BASIS"}));
        serde_json::json!({
            "skillKey": row.get::<String, _>("skill_key"),
            "sourceKind": row.get::<String, _>("source_kind"),
            "sourceId": row.get::<String, _>("source_id"),
            "basis": basis,
            "createdAt": row.get::<String, _>("created_at"),
        })
    }))
}

/// 创建成长快照：只基于活跃证据；记录 Rubric 与评分来源，供可比性判断。
pub async fn create_growth_snapshot(
    pool: &SqlitePool,
    period: &str,
) -> Result<GrowthSnapshot, AppError> {
    use sqlx::Row;
    let period = period.trim();
    if period.is_empty() || period.len() > 32 {
        return Err(AppError::validation("成长快照周期无效。"));
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let overall: Option<i64> = sqlx::query_scalar(
        "SELECT CAST(ROUND(AVG(score)) AS INTEGER) FROM evidence_chain
         WHERE owner_id = ?1 AND memory_status = 'active'",
    )
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let evidence_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'",
    )
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let rows = sqlx::query(
        "SELECT dimension, COUNT(*) AS n, CAST(ROUND(AVG(score)) AS INTEGER) AS score,
                GROUP_CONCAT(DISTINCT COALESCE(rubric_key,'') || '@' || COALESCE(rubric_version,'')) AS rubrics,
                GROUP_CONCAT(DISTINCT COALESCE(scorer_provider_id,'deterministic') || '/' || COALESCE(scorer_model,'')) AS scorers
         FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'
         GROUP BY dimension ORDER BY dimension",
    )
    .bind(OWNER_ID)
    .fetch_all(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let scorer_rows = sqlx::query(
        "SELECT DISTINCT COALESCE(scorer_provider_id,'deterministic') AS provider,
                COALESCE(scorer_model,'') AS model
         FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'
         ORDER BY provider, model",
    )
    .bind(OWNER_ID)
    .fetch_all(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let mut rubric_versions = std::collections::BTreeSet::new();
    let skills: Vec<serde_json::Value> = rows
        .iter()
        .map(|row| {
            let raw: String = row.get("rubrics");
            let mut own_rubrics = Vec::new();
            for item in raw.split(',') {
                if !item.trim().is_empty() {
                    rubric_versions.insert(item.trim().to_string());
                    own_rubrics.push(item.trim().to_string());
                }
            }
            own_rubrics.sort();
            let mut own_scorers: Vec<String> = row
                .get::<String, _>("scorers")
                .split(',')
                .filter(|item| !item.trim().is_empty())
                .map(|item| item.trim().to_string())
                .collect();
            own_scorers.sort();
            serde_json::json!({
                "skillKey": row.get::<String, _>("dimension"),
                "evidenceCount": row.get::<i64, _>("n"),
                "score": row.get::<i64, _>("score"),
                "rubricVersions": own_rubrics,
                "scorers": own_scorers,
            })
        })
        .collect();
    let scorers: Vec<serde_json::Value> = scorer_rows
        .iter()
        .map(|row| {
            serde_json::json!({
                "providerId": row.get::<String, _>("provider"),
                "model": row.get::<String, _>("model"),
            })
        })
        .collect();
    let rubrics: Vec<String> = rubric_versions.into_iter().collect();
    let comparable = evidence_count > 0;
    let dimensions = serde_json::json!({
        "skills": skills,
        "comparability": {
            "rubricVersions": rubrics,
            "scorers": scorers,
            "comparable": comparable,
            "reasons": if evidence_count == 0 {
                vec!["EVIDENCE_EMPTY"]
            } else {
                Vec::<&str>::new()
            },
        },
    });
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO growth_snapshot(id, owner_id, period, overall_score, dimensions_json,
             evidence_count, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(period)
    .bind(overall)
    .bind(dimensions.to_string())
    .bind(evidence_count)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(GrowthSnapshot {
        id,
        period: period.to_string(),
        overall_score: overall.map(|value| value.clamp(0, 100) as u8),
        dimensions,
        evidence_count,
        created_at: now,
    })
}

pub async fn list_growth_snapshots(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<GrowthSnapshot>, AppError> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT id, period, overall_score, dimensions_json, evidence_count, created_at
         FROM growth_snapshot WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter()
        .map(|row| {
            Ok(GrowthSnapshot {
                id: row.get("id"),
                period: row.get("period"),
                overall_score: row
                    .get::<Option<i64>, _>("overall_score")
                    .map(|value| value.clamp(0, 100) as u8),
                dimensions: serde_json::from_str(&row.get::<String, _>("dimensions_json"))
                    .map_err(|_| AppError::database("成长快照数据损坏。"))?,
                evidence_count: row.get("evidence_count"),
                created_at: row.get("created_at"),
            })
        })
        .collect()
}

pub async fn get_growth_snapshot(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<GrowthSnapshot>, AppError> {
    Ok(list_growth_snapshots(pool, 200)
        .await?
        .into_iter()
        .find(|snapshot| snapshot.id == id))
}

pub async fn start(pool: &SqlitePool, id: &str) -> Result<TrainingTask, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE training_task SET status = 'active', updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND status = 'pending'",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("训练任务不是待开始状态。"));
    }
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("训练任务更新后无法读取。"))
}

/// 完成训练：确定性评分 + 证据（幂等）+ 技能画像重算 + 历史记录。
pub async fn complete(
    pool: &SqlitePool,
    id: &str,
    answer: &str,
    evaluation: &TrainingEvaluation,
) -> Result<TrainingTask, AppError> {
    if evaluation.output_status != "complete" {
        return Err(AppError::new(
            "AI_OUTPUT_INCOMPLETE",
            "模型输出未确认完整，训练评分未写入。",
        ));
    }
    if answer.trim().is_empty() {
        return Err(AppError::validation("训练回答不能为空。"));
    }
    let task = get(pool, id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "训练任务不存在。"))?;
    let attempt_fingerprint = fingerprint(&task, answer);
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    if let Some(p) = &evaluation.provenance {
        check_request(&mut *tx, &p.request_id, id, &attempt_fingerprint).await?;
    }
    if task.status == "completed" {
        return Ok(task);
    }
    if !["pending", "active"].contains(&task.status.as_str()) {
        return Err(AppError::conflict("训练任务当前状态不能完成。"));
    }
    let score = rubric_v2_total(&evaluation.dimensions)?;
    let dimensions = serde_json::to_string(
        &evaluation
            .dimensions
            .iter()
            .map(|(name, score)| serde_json::json!({ "dimension": name, "score": score }))
            .collect::<Vec<Value>>(),
    )
    .map_err(|_| AppError::internal("训练维度序列化失败。"))?;
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE training_task SET status = 'completed', post_score = ?1, feedback = ?2,
             next_action = ?3, answer_text = ?4, completed_at = ?5, updated_at = ?5
         WHERE id = ?6 AND owner_id = ?7 AND status IN ('pending', 'active')",
    )
    .bind(i64::from(score))
    .bind(&evaluation.feedback)
    .bind(&evaluation.next_action)
    .bind(answer)
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        tx.rollback().await.map_err(map_sqlx)?;
        return get(pool, id)
            .await?
            .ok_or_else(|| AppError::new("NOT_FOUND", "训练任务不存在。"));
    }

    let evidence_id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO evidence_chain(id, owner_id, case_id, task_id, dimension, score, evidence,
             feedback, improvement, question_fingerprint, attempt_fingerprint, attempt_kind,
             source_kind, score_source, rubric_key, rubric_version, rubric_breakdown_json,
             question_text, answer_excerpt, memory_status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'original', 'training',
             'rust_scoring', ?12, ?13, ?14, ?15, ?16, 'active', ?17)
         ON CONFLICT(owner_id, task_id, attempt_fingerprint) DO NOTHING",
    )
    .bind(&evidence_id)
    .bind(OWNER_ID)
    .bind(task.case_id.as_deref().unwrap_or(""))
    .bind(id)
    .bind(if task.skill_key.is_empty() {
        "training"
    } else {
        &task.skill_key
    })
    .bind(i64::from(score))
    .bind(&evaluation.feedback)
    .bind(&evaluation.feedback)
    .bind(&evaluation.next_action)
    .bind(format!("question:{id}"))
    .bind(&attempt_fingerprint)
    .bind(TRAINING_RUBRIC_KEY)
    .bind(TRAINING_RUBRIC_VERSION)
    .bind(&dimensions)
    .bind(&task.question_text)
    .bind(answer.chars().take(280).collect::<String>())
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    // 技能画像：按活跃证据重算，删除/排除的证据不参与。
    let (evidence_count, average): (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), AVG(score) FROM evidence_chain
         WHERE owner_id = ?1 AND dimension = ?2 AND memory_status = 'active'",
    )
    .bind(OWNER_ID)
    .bind(if task.skill_key.is_empty() {
        "training"
    } else {
        &task.skill_key
    })
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let level = match average.unwrap_or(0.0) {
        score if score >= 85.0 => "strong",
        score if score >= 70.0 => "ready",
        score if score >= 50.0 => "developing",
        _ => "weak",
    };
    sqlx::query(
        "INSERT INTO skill_profile(id, owner_id, skill_key, score, level, evidence_count, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(owner_id, skill_key) DO UPDATE SET score = excluded.score,
             level = excluded.level, evidence_count = excluded.evidence_count,
             updated_at = excluded.updated_at",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(if task.skill_key.is_empty() { "training" } else { &task.skill_key })
    .bind(average.unwrap_or(0.0).round() as i64)
    .bind(level)
    .bind(evidence_count)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    let mut comparison = "unknown";
    if let Some(p) = &evaluation.provenance {
        let parameters = p.parameters.to_string();
        sqlx::query("INSERT INTO training_evaluation_provenance
           (task_id,owner_id,request_id,evidence_id,provider_id,model_id,model_version,prompt_version,
            prompt_sha256,rubric_key,rubric_version,parameters_json,answer_fingerprint)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .bind(id).bind(OWNER_ID).bind(&p.request_id).bind(&evidence_id).bind(&p.provider_id)
            .bind(&p.model_id).bind(&p.model_version).bind(&p.prompt_version).bind(&p.prompt_sha256)
            .bind(TRAINING_RUBRIC_KEY).bind(TRAINING_RUBRIC_VERSION).bind(&parameters)
            .bind(&attempt_fingerprint).execute(&mut *tx).await.map_err(map_sqlx)?;
        sqlx::query(
            "UPDATE evidence_chain SET scorer_provider_id=?, scorer_model=?, operation_id=?
            WHERE id=? AND owner_id=?",
        )
        .bind(&p.provider_id)
        .bind(&p.model_id)
        .bind(&p.request_id)
        .bind(&evidence_id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        let parent = sqlx::query_as::<_, (bool, Option<String>)>(
            "SELECT provider_id=? AND model_id=? AND prompt_version=? AND prompt_sha256=?
               AND rubric_key=? AND rubric_version=? AND parameters_json=?, model_version
             FROM training_evaluation_provenance WHERE owner_id=? AND task_id=?",
        )
        .bind(&p.provider_id)
        .bind(&p.model_id)
        .bind(&p.prompt_version)
        .bind(&p.prompt_sha256)
        .bind(TRAINING_RUBRIC_KEY)
        .bind(TRAINING_RUBRIC_VERSION)
        .bind(&parameters)
        .bind(OWNER_ID)
        .bind(&task.parent_task_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        comparison = match parent {
            Some((false, _)) => "different",
            Some((true, Some(version))) => match &p.model_version {
                Some(current) if *current == version => "same",
                Some(_) => "different",
                None => "unknown",
            },
            _ => "unknown",
        };
    }
    let detail = serde_json::json!({
        "taskId": id,
        "skillKey": task.skill_key,
        "preScore": task.pre_score,
        "postScore": score,
        "attemptFingerprint": attempt_fingerprint,
        "evidenceId": evidence_id,
        "provenance": evaluation.provenance,
        "rubricKey": TRAINING_RUBRIC_KEY,
        "rubricVersion": TRAINING_RUBRIC_VERSION,
        "comparisonToParent": comparison,
    });
    sqlx::query(
        "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json, created_at)
         VALUES (?1, ?2, 'training', ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(&task.title)
    .bind(super::excerpt(&evaluation.feedback, 200))
    .bind(i64::from(score))
    .bind(serde_json::to_string(&detail).unwrap_or_else(|_| "{}".into()))
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    tx.commit().await.map_err(map_sqlx)?;
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("训练完成结果无法读取。"))
}

/// 换题复测：创建子任务，继承技能与目标短板，`pre_score` 取自父任务完成分。
pub async fn create_retest(pool: &SqlitePool, parent_id: &str) -> Result<TrainingTask, AppError> {
    let parent = get(pool, parent_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "父训练任务不存在。"))?;
    if parent.status != "completed" {
        return Err(AppError::conflict("父训练任务尚未完成，不能复测。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO training_task(id, owner_id, title, type, status, target_weakness, pre_score,
             post_score, skill_key, question_kind, question_text, rubric_key, rubric_version,
             parent_task_id, case_id, difficulty, priority, tasks_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'retest', 'pending', ?4, ?5, 0, ?6, 'retest', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(format!("{}（复测）", parent.title))
    .bind(&parent.target_weakness)
    .bind(i64::from(parent.post_score))
    .bind(&parent.skill_key)
    .bind(&parent.question_text)
    .bind(TRAINING_RUBRIC_KEY)
    .bind(TRAINING_RUBRIC_VERSION)
    .bind(parent_id)
    .bind(parent.case_id.as_deref())
    .bind(&parent.difficulty)
    .bind(&parent.priority)
    .bind(serde_json::to_string(&parent.tasks).unwrap_or_else(|_| "[]".into()))
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("复测任务写入后无法读取。"))
}

pub async fn skip(pool: &SqlitePool, id: &str) -> Result<TrainingTask, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE training_task SET status = 'skipped', updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND status IN ('pending', 'active')",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("训练任务当前状态不能跳过。"));
    }
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("训练任务更新后无法读取。"))
}

pub async fn list_skills(pool: &SqlitePool) -> Result<Vec<(String, u8, String, i64)>, AppError> {
    let rows = sqlx::query(
        "SELECT skill_key, score, level, evidence_count FROM skill_profile WHERE owner_id = ?1 ORDER BY skill_key",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| {
            (
                row.get("skill_key"),
                row.get::<i64, _>("score") as u8,
                row.get("level"),
                row.get("evidence_count"),
            )
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn task() -> NewTrainingTask {
        NewTrainingTask {
            title: "库存一致性训练".into(),
            target_weakness: "深度".into(),
            skill_key: "inventory".into(),
            question_kind: "scenario".into(),
            question_text: "如何保证库存一致性？".into(),
            case_id: None,
            difficulty: "medium".into(),
            priority: "high".into(),
            parent_task_id: String::new(),
        }
    }

    fn evaluation(score: u8) -> TrainingEvaluation {
        TrainingEvaluation {
            dimensions: vec![
                ("relevance".into(), score),
                ("structure".into(), score),
                ("evidence".into(), score),
                ("depth".into(), score),
                ("clarity".into(), score),
            ],
            feedback: "结构清晰，证据可更具体。".into(),
            next_action: "补充幂等键与补偿流程。".into(),
            output_status: "complete".into(),
            provenance: None,
        }
    }

    #[tokio::test]
    async fn persists_model_prompt_and_compatibility_for_training_history() {
        let db = Database::open_in_memory().await.unwrap();
        let pool = db.pool();
        let first_task = create(pool, &task()).await.unwrap();
        let make = |request: &str, model: &str, prompt: &str| EvaluationProvenance {
            request_id: request.into(),
            provider_id: "test-vault".into(),
            model_id: model.into(),
            model_version: None,
            prompt_version: prompt.into(),
            prompt_sha256: "f".repeat(64),
            parameters: serde_json::json!({"temperature":0.2}),
        };
        let mut scored = evaluation(78);
        scored.provenance = Some(make("one", "model-a", "prompt-v1"));
        complete(pool, &first_task.id, "synthetic answer", &scored)
            .await
            .unwrap();
        assert!(
            complete(pool, &first_task.id, "different answer", &scored)
                .await
                .is_err()
        );
        complete(pool, &first_task.id, "synthetic answer", &scored)
            .await
            .unwrap();
        let child = create_retest(pool, &first_task.id).await.unwrap();
        assert!(complete(pool, &child.id, "retest", &scored).await.is_err());
        scored.provenance = Some(make("two", "model-b", "prompt-v2"));
        complete(pool, &child.id, "retest", &scored).await.unwrap();
        let detail: String = sqlx::query_scalar(
            "SELECT detail_json FROM history_record WHERE json_extract(detail_json,'$.taskId')=?",
        )
        .bind(&child.id)
        .fetch_one(pool)
        .await
        .unwrap();
        let fields: Value = serde_json::from_str(&detail).unwrap();
        assert_eq!(fields["comparisonToParent"], "different");
        assert_eq!(fields["provenance"]["modelId"], "model-b");
        assert_eq!(fields["provenance"]["promptVersion"], "prompt-v2");
        assert_eq!(fields["provenance"]["modelVersion"], Value::Null);
        let evidence_link: i64 = sqlx::query_scalar("SELECT count(*) FROM training_evaluation_provenance p
            JOIN evidence_chain e ON e.id=p.evidence_id AND e.operation_id=p.request_id AND e.scorer_model=p.model_id")
            .fetch_one(pool).await.unwrap();
        assert_eq!(evidence_link, 2);

        let historical = create(pool, &task()).await.unwrap();
        complete(pool, &historical.id, "legacy test", &evaluation(50))
            .await
            .unwrap();
        let retest = create_retest(pool, &historical.id).await.unwrap();
        scored.provenance = Some(make("three", "model-b", "prompt-v2"));
        complete(pool, &retest.id, "fresh test", &scored)
            .await
            .unwrap();
        let comparison: String = sqlx::query_scalar(
            "SELECT json_extract(detail_json,'$.comparisonToParent') FROM history_record
             WHERE json_extract(detail_json,'$.taskId')=?",
        )
        .bind(&retest.id)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(comparison, "unknown");
    }

    #[tokio::test]
    async fn deterministic_score_and_completion() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(db.pool(), &task()).await.unwrap();
        start(db.pool(), &created.id).await.unwrap();
        let completed = complete(
            db.pool(),
            &created.id,
            "使用事务与幂等键。",
            &evaluation(80),
        )
        .await
        .unwrap();
        assert_eq!(completed.post_score, 80);
        assert_eq!(completed.status, "completed");
        let skills = list_skills(db.pool()).await.unwrap();
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].0, "inventory");
        assert_eq!(skills[0].1, 80);
        assert_eq!(skills[0].3, 1);
    }

    #[tokio::test]
    async fn same_answer_does_not_duplicate_evidence() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(db.pool(), &task()).await.unwrap();
        complete(db.pool(), &created.id, "同一答案", &evaluation(70))
            .await
            .unwrap();
        let evidence: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM evidence_chain")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(evidence, 1);

        // 同一任务重新打开并再次完成（模拟重评）：不应追加证据。
        complete(db.pool(), &created.id, "同一答案", &evaluation(90))
            .await
            .unwrap();
        let evidence: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM evidence_chain")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(evidence, 1);
    }

    #[tokio::test]
    async fn retest_inherits_pre_score() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(db.pool(), &task()).await.unwrap();
        complete(db.pool(), &created.id, "回答", &evaluation(70))
            .await
            .unwrap();
        let retest = create_retest(db.pool(), &created.id).await.unwrap();
        assert_eq!(retest.pre_score, 70);
        assert_eq!(retest.parent_task_id, created.id);
        assert_eq!(retest.task_type, "retest");
    }

    #[test]
    fn rubric_rejects_missing_or_unknown_dimensions() {
        let mut dimensions = vec![
            ("relevance".to_string(), 80),
            ("structure".to_string(), 80),
            ("evidence".to_string(), 80),
            ("depth".to_string(), 80),
            ("clarity".to_string(), 80),
        ];
        assert_eq!(rubric_v2_total(&dimensions).unwrap(), 80);
        dimensions.pop();
        assert_eq!(
            rubric_v2_total(&dimensions).unwrap_err().code,
            "VALIDATION_ERROR"
        );
        let mut dimensions = vec![
            ("relevance".to_string(), 80),
            ("structure".to_string(), 80),
            ("evidence".to_string(), 80),
            ("depth".to_string(), 80),
            ("clarity".to_string(), 80),
            ("unknown".to_string(), 80),
        ];
        assert_eq!(
            rubric_v2_total(&dimensions).unwrap_err().code,
            "VALIDATION_ERROR"
        );
        dimensions.pop();
        dimensions[0].1 = 101;
        assert_eq!(
            rubric_v2_total(&dimensions).unwrap_err().code,
            "VALIDATION_ERROR"
        );
    }
}
