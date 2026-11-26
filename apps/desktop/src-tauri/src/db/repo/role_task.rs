//! F29 岗位任务专用评分与训练会话持久化。
//!
//! - 正式总分由 `role_task.core.v1` 确定性 Rubric 计算，AI 只给 7 个维度分与证据卡。
//! - 同一训练任务、同一答案只产生一条证据；请求号绑定任务与答案指纹。
//! - 结果写入与训练任务完成、证据链、技能画像同一事务提交。

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::TrainingTask;
use crate::db::now_iso;
use crate::db::repo::{OWNER_ID, assets, training};
use crate::error::AppError;

pub const ROLE_TASK_RUBRIC_KEY: &str = "role_task.core.v1";
pub const ROLE_TASK_RUBRIC_VERSION: &str = "1";
pub const ROLE_TASK_DIMENSIONS: [&str; 7] = [
    "problemUnderstanding",
    "structuredThinking",
    "roleExpertise",
    "dataAwareness",
    "riskAwareness",
    "communication",
    "aiCollaboration",
];

/// 旧合同未规定权重；采用等权并把规则固定在版本化 Rubric 中。
pub const ROLE_TASK_WEIGHTS: [(&str, f64); 7] = [
    ("problemUnderstanding", 1.0 / 7.0),
    ("structuredThinking", 1.0 / 7.0),
    ("roleExpertise", 1.0 / 7.0),
    ("dataAwareness", 1.0 / 7.0),
    ("riskAwareness", 1.0 / 7.0),
    ("communication", 1.0 / 7.0),
    ("aiCollaboration", 1.0 / 7.0),
];

pub fn rubric_total(dimensions: &[(String, u8)]) -> Result<u8, AppError> {
    let mut total = 0.0;
    for (expected, weight) in ROLE_TASK_WEIGHTS {
        let matches: Vec<&(String, u8)> = dimensions
            .iter()
            .filter(|(name, _)| name == expected)
            .collect();
        if matches.len() != 1 {
            return Err(AppError::validation(format!(
                "岗位任务评分缺少或不唯一的维度：{expected}"
            )));
        }
        let score = matches[0].1;
        if score > 100 {
            return Err(AppError::validation("岗位维度分数必须在 0–100 之间。"));
        }
        total += f64::from(score) * weight;
    }
    if dimensions
        .iter()
        .any(|(name, _)| !ROLE_TASK_DIMENSIONS.contains(&name.as_str()))
    {
        return Err(AppError::validation("岗位任务评分包含未知维度。"));
    }
    Ok(total.round().clamp(0.0, 100.0) as u8)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoleTaskDimensionScore {
    pub dimension: String,
    pub score: u8,
    pub evidence: String,
    pub deduction: String,
    pub improvement: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RoleTaskResultDetail {
    pub dimensions: Vec<RoleTaskDimensionScore>,
    pub biggest_concern: String,
    pub concern_source: String,
    pub risky_snippets: Vec<String>,
    pub correction_advice: String,
    pub evidence_card: Value,
    pub improvement_plan: Vec<String>,
    pub next_training_tasks: Vec<String>,
    pub confidence_note: String,
    pub follow_up_answers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoleTaskResultView {
    pub id: String,
    pub role_task_id: String,
    pub role_task_title: String,
    pub role_key: String,
    pub training_task_id: String,
    pub total_score: u8,
    pub dimensions: Vec<RoleTaskDimensionScore>,
    pub biggest_concern: String,
    pub concern_source: String,
    pub risky_snippets: Vec<String>,
    pub correction_advice: String,
    pub evidence_card: Value,
    pub improvement_plan: Vec<String>,
    pub next_training_tasks: Vec<String>,
    pub confidence_note: String,
    pub follow_up_answers: Vec<String>,
    pub provider_id: String,
    pub model_id: String,
    pub rubric_key: String,
    pub rubric_version: String,
    pub request_id: String,
    #[serde(skip)]
    pub attempt_fingerprint: String,
    pub created_at: String,
}

pub struct Completion<'a> {
    pub answer: &'a str,
    pub evaluation: &'a RoleTaskResultDetail,
    pub total_score: u8,
    pub request_id: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub prompt_version: &'a str,
    pub prompt_sha256: &'a str,
    pub parameters: Value,
}

pub(crate) fn answer_fingerprint(task: &TrainingTask, answer: &str) -> String {
    fingerprint(task, answer)
}

fn fingerprint(task: &TrainingTask, answer: &str) -> String {
    let mut hasher = Sha256::new();
    for text in [&task.id, &task.question_text, answer] {
        hasher.update((text.len() as u64).to_le_bytes());
        hasher.update(text.as_bytes());
    }
    hex::encode(hasher.finalize())
}

fn localized(detail: &Value, field: &str, locale: &str) -> String {
    let (first, second) = if locale == "en" {
        (format!("{field}En"), format!("{field}Zh"))
    } else {
        (format!("{field}Zh"), format!("{field}En"))
    };
    assets::role_task_detail_text(detail, &[first.as_str(), second.as_str(), field])
}

fn build_question(task: &assets::RoleTask, locale: &str) -> String {
    let detail = &task.detail;
    let scenario = localized(detail, "scenario", locale);
    let goal = localized(detail, "businessGoal", locale);
    let known = localized(detail, "knownInfo", locale);
    let constraints = localized(detail, "constraints", locale);
    let output = localized(detail, "outputReq", locale);
    let title = if locale == "en" {
        assets::role_task_detail_text(detail, &["titleEn", "titleZh", "title"])
    } else {
        assets::role_task_detail_text(detail, &["titleZh", "titleEn", "title"])
    };
    let heading = if locale == "en" {
        (
            "Goal",
            "Known information",
            "Constraints",
            "Output requirements",
        )
    } else {
        ("业务目标", "已知信息", "约束条件", "输出要求")
    };
    let mut question = if scenario.is_empty() {
        if title.is_empty() {
            task.title.clone()
        } else {
            title
        }
    } else {
        scenario
    };
    let separator = if locale == "en" { ": " } else { "：" };
    if !goal.is_empty() {
        question.push_str(&format!("\n\n{}{separator}{goal}", heading.0));
    }
    if !known.is_empty() {
        question.push_str(&format!("\n\n{}{separator}{known}", heading.1));
    }
    if !constraints.is_empty() {
        question.push_str(&format!("\n\n{}{separator}{constraints}", heading.2));
    }
    if !output.is_empty() {
        question.push_str(&format!("\n\n{}{separator}{output}", heading.3));
    }
    question
}

/// 开始练习：同一岗位任务已有未完成会话时复用，避免重复堆积训练任务。
pub async fn start_session(
    pool: &SqlitePool,
    role_task_id: &str,
    locale: &str,
) -> Result<TrainingTask, AppError> {
    crate::db::role_task_seeds::ensure_seeded(pool).await?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let role_task = assets::read_role_task(&mut *tx, role_task_id).await?;
    if let Some(id) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM training_task WHERE owner_id = ?1 AND role_task_id = ?2
           AND status IN ('pending', 'active')
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .bind(role_task_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?
    {
        tx.commit().await.map_err(map_sqlx)?;
        return training::get(pool, &id)
            .await?
            .ok_or_else(|| AppError::new("NOT_FOUND", "训练任务不存在。"));
    }
    let question = build_question(&role_task, locale);
    if question.trim().is_empty() {
        return Err(AppError::validation("岗位任务缺少题目内容。"));
    }
    let title = if locale == "en" {
        assets::role_task_detail_text(&role_task.detail, &["titleEn", "titleZh", "title"])
    } else {
        assets::role_task_detail_text(&role_task.detail, &["titleZh", "titleEn", "title"])
    };
    let title = if title.is_empty() {
        role_task.title.clone()
    } else {
        title
    };
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO training_task(id, owner_id, title, type, status, target_weakness, pre_score,
             post_score, skill_key, question_kind, question_text, rubric_key, rubric_version,
             parent_task_id, case_id, difficulty, priority, tasks_json, role_task_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'practice', 'pending', ?4, 0, 0, ?5, 'role-task', ?6, ?7, ?8,
             '', NULL, ?9, 'high', '[]', ?10, ?11, ?11)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(title.trim())
    .bind(&role_task.task_type)
    .bind(&role_task.role_key)
    .bind(&question)
    .bind(ROLE_TASK_RUBRIC_KEY)
    .bind(ROLE_TASK_RUBRIC_VERSION)
    .bind(&role_task.difficulty)
    .bind(role_task_id)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    training::get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("岗位任务会话写入后无法读取。"))
}

/// 读取会话对应的岗位任务；会话必须由岗位任务发起且未删除。
pub async fn session_role_task(
    pool: &SqlitePool,
    task: &TrainingTask,
) -> Result<assets::RoleTask, AppError> {
    if task.question_kind != "role-task" {
        return Err(AppError::validation("该训练任务不是岗位任务。"));
    }
    if task.role_task_id.trim().is_empty() {
        return Err(AppError::validation("岗位任务会话缺少来源。"));
    }
    assets::get_role_task(pool, &task.role_task_id).await
}

fn detail_json(evaluation: &RoleTaskResultDetail) -> Result<String, AppError> {
    serde_json::to_string(evaluation).map_err(|_| AppError::internal("岗位任务评估序列化失败。"))
}

fn view_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<RoleTaskResultView, AppError> {
    let detail: RoleTaskResultDetail =
        serde_json::from_str(&row.try_get::<String, _>("detail_json").unwrap_or_default())
            .map_err(|_| AppError::database("岗位任务评估记录损坏。"))?;
    Ok(RoleTaskResultView {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("岗位任务评估读取失败。"))?,
        role_task_id: row.try_get("role_task_id").unwrap_or_default(),
        role_task_title: row.try_get("role_task_title").unwrap_or_default(),
        role_key: row.try_get("role_key").unwrap_or_default(),
        training_task_id: row.try_get("training_task_id").unwrap_or_default(),
        total_score: row
            .try_get::<i64, _>("total_score")
            .unwrap_or(0)
            .clamp(0, 100) as u8,
        dimensions: detail.dimensions,
        biggest_concern: detail.biggest_concern,
        concern_source: detail.concern_source,
        risky_snippets: detail.risky_snippets,
        correction_advice: detail.correction_advice,
        evidence_card: detail.evidence_card,
        improvement_plan: detail.improvement_plan,
        next_training_tasks: detail.next_training_tasks,
        confidence_note: detail.confidence_note,
        follow_up_answers: detail.follow_up_answers,
        provider_id: row.try_get("provider_id").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        rubric_key: row.try_get("rubric_key").unwrap_or_default(),
        rubric_version: row.try_get("rubric_version").unwrap_or_default(),
        request_id: row.try_get("request_id").unwrap_or_default(),
        attempt_fingerprint: row.try_get("attempt_fingerprint").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("岗位任务评估读取失败。"))?,
    })
}

async fn find_by_request<'e>(
    executor: impl sqlx::SqliteExecutor<'e>,
    request_id: &str,
) -> Result<Option<RoleTaskResultView>, AppError> {
    let row = sqlx::query(
        "SELECT r.id, r.role_task_id, COALESCE(t.title, '') AS role_task_title, r.role_key,
             r.training_task_id, r.total_score, r.detail_json, r.provider_id, r.model_id,
             r.rubric_key, r.rubric_version, r.request_id, r.attempt_fingerprint, r.created_at
         FROM role_task_result r LEFT JOIN role_task t ON t.id = r.role_task_id
         WHERE r.owner_id = ?1 AND r.request_id = ?2",
    )
    .bind(OWNER_ID)
    .bind(request_id)
    .fetch_optional(executor)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(view_from_row).transpose()
}

pub async fn completed_for_task<'e>(
    executor: impl sqlx::SqliteExecutor<'e>,
    training_task_id: &str,
) -> Result<Option<RoleTaskResultView>, AppError> {
    let row = sqlx::query(
        "SELECT r.id, r.role_task_id, COALESCE(t.title, '') AS role_task_title, r.role_key,
             r.training_task_id, r.total_score, r.detail_json, r.provider_id, r.model_id,
             r.rubric_key, r.rubric_version, r.request_id, r.attempt_fingerprint, r.created_at
         FROM role_task_result r LEFT JOIN role_task t ON t.id = r.role_task_id
         WHERE r.owner_id = ?1 AND r.training_task_id = ?2
         ORDER BY r.created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .bind(training_task_id)
    .fetch_optional(executor)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(view_from_row).transpose()
}

pub async fn replay(
    connection: &mut sqlx::SqliteConnection,
    task: &TrainingTask,
    request_id: &str,
    answer: &str,
    follow_up_answers: &[String],
) -> Result<Option<RoleTaskResultView>, AppError> {
    let existing = match find_by_request(&mut *connection, request_id).await? {
        Some(result) => Some(result),
        None => completed_for_task(&mut *connection, &task.id).await?,
    };
    if let Some(result) = &existing {
        if result.training_task_id != task.id {
            return Err(AppError::conflict("岗位任务请求 ID 已绑定其他会话。"));
        }
        if result.attempt_fingerprint != answer_fingerprint(task, answer)
            || result.follow_up_answers != follow_up_answers
        {
            return Err(AppError::conflict("岗位任务请求 ID 已绑定其他回答。"));
        }
    }
    Ok(existing)
}

pub async fn list_results(
    pool: &SqlitePool,
    role_task_id: Option<&str>,
    limit: i64,
) -> Result<Vec<RoleTaskResultView>, AppError> {
    let rows = sqlx::query(
        "SELECT r.id, r.role_task_id, COALESCE(t.title, '') AS role_task_title, r.role_key,
             r.training_task_id, r.total_score, r.detail_json, r.provider_id, r.model_id,
             r.rubric_key, r.rubric_version, r.request_id, r.attempt_fingerprint, r.created_at
         FROM role_task_result r LEFT JOIN role_task t ON t.id = r.role_task_id
         WHERE r.owner_id = ?1 AND (?2 = '' OR r.role_task_id = ?2)
         ORDER BY r.created_at DESC LIMIT ?3",
    )
    .bind(OWNER_ID)
    .bind(role_task_id.unwrap_or(""))
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(view_from_row).collect()
}

/// 完成岗位任务会话：训练任务、评估、证据链、技能画像与溯源同一事务提交。
pub async fn complete_session(
    pool: &SqlitePool,
    task: &TrainingTask,
    completion: &Completion<'_>,
) -> Result<RoleTaskResultView, AppError> {
    if completion.answer.trim().is_empty() {
        return Err(AppError::validation("岗位任务回答不能为空。"));
    }
    if completion.request_id.trim().is_empty() || completion.request_id.len() > 256 {
        return Err(AppError::validation("岗位任务请求 ID 无效。"));
    }
    let attempt_fingerprint = fingerprint(task, completion.answer);
    let detail = detail_json(completion.evaluation)?;
    let now = now_iso();
    let result_id = uuid::Uuid::new_v4().to_string();
    let evidence_id = uuid::Uuid::new_v4().to_string();
    let dimension_rows = serde_json::to_string(
        &completion
            .evaluation
            .dimensions
            .iter()
            .map(|item| json!({ "dimension": item.dimension, "score": item.score }))
            .collect::<Vec<Value>>(),
    )
    .map_err(|_| AppError::internal("岗位任务维度序列化失败。"))?;
    let evidence_text = completion
        .evaluation
        .evidence_card
        .get("highlights")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("；")
        })
        .unwrap_or_default();
    let evidence_text = if evidence_text.trim().is_empty() {
        completion.evaluation.biggest_concern.clone()
    } else {
        evidence_text
    };
    let skill_key = if task.skill_key.is_empty() {
        "role-task"
    } else {
        &task.skill_key
    };
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    if let Some(existing) = replay(
        &mut tx,
        task,
        completion.request_id,
        completion.answer,
        &completion.evaluation.follow_up_answers,
    )
    .await?
    {
        tx.commit().await.map_err(map_sqlx)?;
        return Ok(existing);
    }
    let affected = sqlx::query(
        "UPDATE training_task SET status = 'completed', post_score = ?1, feedback = ?2,
             next_action = ?3, answer_text = ?4, completed_at = ?5, updated_at = ?5,
             rubric_key = ?6, rubric_version = ?7
         WHERE id = ?8 AND owner_id = ?9 AND status IN ('pending', 'active')",
    )
    .bind(i64::from(completion.total_score))
    .bind(&completion.evaluation.biggest_concern)
    .bind(&completion.evaluation.correction_advice)
    .bind(completion.answer)
    .bind(&now)
    .bind(ROLE_TASK_RUBRIC_KEY)
    .bind(ROLE_TASK_RUBRIC_VERSION)
    .bind(&task.id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        tx.rollback().await.map_err(map_sqlx)?;
        return Err(AppError::conflict("岗位任务会话已被其他操作完成。"));
    }
    sqlx::query(
        "INSERT INTO role_task_result(id, owner_id, role_task_id, total_score, detail_json,
             legacy_source, created_at, training_task_id, role_key, rubric_key, rubric_version,
             provider_id, model_id, prompt_version, prompt_sha256, request_id, attempt_fingerprint)
         VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
    )
    .bind(&result_id)
    .bind(OWNER_ID)
    .bind(&task.role_task_id)
    .bind(i64::from(completion.total_score))
    .bind(&detail)
    .bind(&now)
    .bind(&task.id)
    .bind(skill_key)
    .bind(ROLE_TASK_RUBRIC_KEY)
    .bind(ROLE_TASK_RUBRIC_VERSION)
    .bind(completion.provider_id)
    .bind(completion.model_id)
    .bind(completion.prompt_version)
    .bind(completion.prompt_sha256)
    .bind(completion.request_id)
    .bind(&attempt_fingerprint)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO evidence_chain(id, owner_id, case_id, task_id, dimension, score, evidence,
             feedback, improvement, question_fingerprint, attempt_fingerprint, attempt_kind,
             source_kind, score_source, rubric_key, rubric_version, rubric_breakdown_json,
             question_text, answer_excerpt, memory_status, created_at)
         VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'original', 'role_task',
             'rust_scoring', ?11, ?12, ?13, ?14, ?15, 'active', ?16)
         ON CONFLICT(owner_id, task_id, attempt_fingerprint) DO NOTHING",
    )
    .bind(&evidence_id)
    .bind(OWNER_ID)
    .bind(&task.id)
    .bind(skill_key)
    .bind(i64::from(completion.total_score))
    .bind(&evidence_text)
    .bind(&completion.evaluation.biggest_concern)
    .bind(&completion.evaluation.correction_advice)
    .bind(format!("question:{}", task.id))
    .bind(&attempt_fingerprint)
    .bind(ROLE_TASK_RUBRIC_KEY)
    .bind(ROLE_TASK_RUBRIC_VERSION)
    .bind(&dimension_rows)
    .bind(&task.question_text)
    .bind(completion.answer.chars().take(280).collect::<String>())
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT OR REPLACE INTO training_evaluation_provenance
       (task_id,owner_id,request_id,evidence_id,provider_id,model_id,model_version,prompt_version,
        prompt_sha256,rubric_key,rubric_version,parameters_json,answer_fingerprint)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(&task.id)
    .bind(OWNER_ID)
    .bind(completion.request_id)
    .bind(&evidence_id)
    .bind(completion.provider_id)
    .bind(completion.model_id)
    .bind(Option::<String>::None)
    .bind(completion.prompt_version)
    .bind(completion.prompt_sha256)
    .bind(ROLE_TASK_RUBRIC_KEY)
    .bind(ROLE_TASK_RUBRIC_VERSION)
    .bind(completion.parameters.to_string())
    .bind(&attempt_fingerprint)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "UPDATE evidence_chain SET scorer_provider_id = ?1, scorer_model = ?2, operation_id = ?3
         WHERE id = ?4 AND owner_id = ?5",
    )
    .bind(completion.provider_id)
    .bind(completion.model_id)
    .bind(completion.request_id)
    .bind(&evidence_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let (evidence_count, average): (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), AVG(score) FROM evidence_chain
         WHERE owner_id = ?1 AND dimension = ?2 AND memory_status = 'active'",
    )
    .bind(OWNER_ID)
    .bind(skill_key)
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
    .bind(skill_key)
    .bind(average.unwrap_or(0.0).round() as i64)
    .bind(level)
    .bind(evidence_count)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json, created_at)
         VALUES (?1, ?2, 'training', ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(&task.title)
    .bind(&completion.evaluation.biggest_concern)
    .bind(i64::from(completion.total_score))
    .bind(json!({ "taskId": task.id, "roleTaskId": task.role_task_id,
        "rubricKey": ROLE_TASK_RUBRIC_KEY, "rubricVersion": ROLE_TASK_RUBRIC_VERSION,
        "requestId": completion.request_id }).to_string())
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    completed_for_task(pool, &task.id)
        .await?
        .ok_or_else(|| AppError::internal("岗位任务评估写入后无法读取。"))
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn seeds_initialize_once_and_deleted_task_is_not_resurrected() {
        let db = Database::open_in_memory().await.unwrap();
        let tasks = assets::list_role_tasks(db.pool()).await.unwrap();
        assert_eq!(tasks.len(), 18);
        assert!(tasks.iter().all(|task| task.builtin));
        assert_eq!(
            tasks[0].detail["scoreDimensions"].as_array().map(Vec::len),
            Some(7)
        );
        let removed = tasks[0].id.clone();
        assets::delete_role_task(db.pool(), &removed).await.unwrap();
        let after_delete = assets::list_role_tasks(db.pool()).await.unwrap();
        assert_eq!(after_delete.len(), 17);
        crate::db::role_task_seeds::ensure_seeded(db.pool())
            .await
            .unwrap();
        let after_reseed = assets::list_role_tasks(db.pool()).await.unwrap();
        assert_eq!(after_reseed.len(), 17);
        assert!(after_reseed.iter().all(|task| task.id != removed));
    }

    #[tokio::test]
    async fn seeds_survive_restart_once_initialized() {
        let root = std::env::temp_dir().join(format!("mjb-role-task-{}", uuid::Uuid::new_v4()));
        let path = root.join("mianjingbao-v3.db");
        {
            let db = Database::open(&path).await.unwrap();
            let tasks = assets::list_role_tasks(db.pool()).await.unwrap();
            assert_eq!(tasks.len(), 18);
            assets::delete_role_task(db.pool(), &tasks[0].id)
                .await
                .unwrap();
        }
        {
            let db = Database::open(&path).await.unwrap();
            let tasks = assets::list_role_tasks(db.pool()).await.unwrap();
            assert_eq!(tasks.len(), 17);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn start_session_reuses_open_task_and_records_role_link() {
        let db = Database::open_in_memory().await.unwrap();
        let tasks = assets::list_role_tasks(db.pool()).await.unwrap();
        let first = start_session(db.pool(), &tasks[0].id, "en").await.unwrap();
        assert_eq!(first.question_kind, "role-task");
        assert_eq!(first.role_task_id, tasks[0].id);
        assert_eq!(first.rubric_key, ROLE_TASK_RUBRIC_KEY);
        assert!(first.question_text.contains("Goal：") || first.question_text.contains("Goal:"));
        let again = start_session(db.pool(), &tasks[0].id, "en").await.unwrap();
        assert_eq!(again.id, first.id);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM training_task")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn rubric_requires_all_seven_unique_dimensions() {
        let mut dimensions = ROLE_TASK_DIMENSIONS
            .iter()
            .map(|name| ((*name).to_string(), 70u8))
            .collect::<Vec<_>>();
        assert_eq!(rubric_total(&dimensions).unwrap(), 70);
        dimensions.pop();
        assert_eq!(
            rubric_total(&dimensions).unwrap_err().code,
            "VALIDATION_ERROR"
        );
    }
    #[tokio::test]
    async fn deleting_role_task_aborts_open_practice_sessions() {
        let db = Database::open_in_memory().await.unwrap();
        let tasks = assets::list_role_tasks(db.pool()).await.unwrap();
        let task = start_session(db.pool(), &tasks[0].id, "zh-CN")
            .await
            .unwrap();
        assets::delete_role_task(db.pool(), &tasks[0].id)
            .await
            .unwrap();
        let session = training::get(db.pool(), &task.id).await.unwrap().unwrap();
        assert_eq!(session.status, "aborted");
        assert_eq!(assets::list_role_tasks(db.pool()).await.unwrap().len(), 17);
    }

    #[tokio::test]
    async fn seeds_and_deletions_are_isolated_per_library() {
        let first = Database::open_in_memory().await.unwrap();
        let second = Database::open_in_memory().await.unwrap();
        let first_tasks = assets::list_role_tasks(first.pool()).await.unwrap();
        let second_tasks = assets::list_role_tasks(second.pool()).await.unwrap();
        assert_eq!(first_tasks.len(), 18);
        assert_eq!(second_tasks.len(), 18);
        assets::delete_role_task(first.pool(), &first_tasks[0].id)
            .await
            .unwrap();
        assert_eq!(
            assets::list_role_tasks(first.pool()).await.unwrap().len(),
            17
        );
        assert_eq!(
            assets::list_role_tasks(second.pool()).await.unwrap().len(),
            18
        );
    }
}
