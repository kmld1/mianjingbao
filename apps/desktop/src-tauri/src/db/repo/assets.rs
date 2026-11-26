//! F27–F30 / F32 / F43 / F47–F51 准备资产 Repository。
//!
//! 旧版字段以 JSON 完整保留；关键字段单独成列供检索与编辑。
//! 所有写入只影响当前资料库；不生成录用概率，不把推断写成事实。

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const MAX_TEXT: usize = 4000;
const MAX_JSON_BYTES: usize = 512 * 1024;
const MAX_LOCAL_JSON_BYTES: usize = 1024 * 1024;

fn json_text(value: &Value, field: &str) -> Result<String, AppError> {
    let raw = serde_json::to_string(value)
        .map_err(|_| AppError::internal(format!("{field}序列化失败。")))?;
    if raw.len() > MAX_JSON_BYTES {
        return Err(AppError::validation(format!("{field}内容过大。")));
    }
    Ok(raw)
}

fn parse_json(raw: String) -> Value {
    serde_json::from_str(&raw).unwrap_or_else(|_| json!({"status": "CORRUPT"}))
}

fn text(value: &str, field: &str) -> Result<(), AppError> {
    if value.chars().count() > MAX_TEXT {
        return Err(AppError::validation(format!("{field}过长。")));
    }
    Ok(())
}

/* --------------------------------------------------------------- 冲刺计划 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SprintPlan {
    pub id: String,
    pub company: String,
    pub role: String,
    pub summary: String,
    pub status: String,
    pub plan: Value,
    pub legacy_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSprintInput {
    #[serde(default)]
    pub id: Option<String>,
    pub company: String,
    pub role: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default = "draft")]
    pub status: String,
    #[serde(default)]
    pub plan: Option<Value>,
}

fn draft() -> String {
    "draft".into()
}

const SPRINT_STATUSES: [&str; 4] = ["draft", "active", "completed", "archived"];

fn map_sprint(row: &sqlx::sqlite::SqliteRow) -> Result<SprintPlan, AppError> {
    Ok(SprintPlan {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        company: row
            .try_get("company")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        role: row
            .try_get("role")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        plan: parse_json(row.try_get("plan_json").unwrap_or_default()),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("冲刺计划读取失败。"))?,
    })
}

pub async fn list_sprints(pool: &SqlitePool) -> Result<Vec<SprintPlan>, AppError> {
    let rows = sqlx::query(
        "SELECT id, company, role, summary, status, plan_json, legacy_source, created_at,
             updated_at FROM sprint_plan WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT 100",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_sprint).collect()
}

pub async fn save_sprint(
    pool: &SqlitePool,
    input: &SaveSprintInput,
) -> Result<SprintPlan, AppError> {
    if input.company.trim().is_empty() || input.role.trim().is_empty() {
        return Err(AppError::validation("冲刺计划的公司与岗位不能为空。"));
    }
    text(&input.summary, "冲刺摘要")?;
    if !SPRINT_STATUSES.contains(&input.status.as_str()) {
        return Err(AppError::validation("冲刺计划状态无效。"));
    }
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let existing: Option<(String,)> =
        sqlx::query_as("SELECT plan_json FROM sprint_plan WHERE id = ?1 AND owner_id = ?2")
            .bind(&id)
            .bind(OWNER_ID)
            .fetch_optional(pool)
            .await
            .map_err(map_sqlx)?;
    let plan_json = match (&input.plan, &existing) {
        (Some(plan), _) => json_text(plan, "冲刺计划")?,
        (None, Some((raw,))) => raw.clone(),
        (None, None) => "{}".into(),
    };
    if existing.is_some() {
        sqlx::query(
            "UPDATE sprint_plan SET company = ?1, role = ?2, summary = ?3, status = ?4,
                 plan_json = ?5, updated_at = ?6 WHERE id = ?7 AND owner_id = ?8",
        )
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.summary.trim())
        .bind(&input.status)
        .bind(&plan_json)
        .bind(&now)
        .bind(&id)
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    } else {
        sqlx::query(
            "INSERT INTO sprint_plan(id, owner_id, company, role, summary, status, plan_json,
                 created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.summary.trim())
        .bind(&input.status)
        .bind(&plan_json)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    }
    let row = sqlx::query(
        "SELECT id, company, role, summary, status, plan_json, legacy_source, created_at,
             updated_at FROM sprint_plan WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    map_sprint(&row)
}

/* ----------------------------------------------------- 面试结果 / 失败复盘 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InterviewOutcome {
    pub id: String,
    pub company: String,
    pub role: String,
    pub round: String,
    pub outcome: String,
    pub summary: String,
    pub detail: Value,
    pub legacy_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcomeInput {
    #[serde(default)]
    pub id: Option<String>,
    pub company: String,
    pub role: String,
    #[serde(default)]
    pub round: String,
    #[serde(default = "pending")]
    pub outcome: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub detail: Option<Value>,
}

fn pending() -> String {
    "pending".into()
}

fn map_outcome(row: &sqlx::sqlite::SqliteRow) -> Result<InterviewOutcome, AppError> {
    Ok(InterviewOutcome {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("面试结果读取失败。"))?,
        company: row
            .try_get("company")
            .map_err(|_| AppError::database("面试结果读取失败。"))?,
        role: row
            .try_get("role")
            .map_err(|_| AppError::database("面试结果读取失败。"))?,
        round: row.try_get("round").unwrap_or_default(),
        outcome: row.try_get("outcome").unwrap_or_default(),
        summary: row.try_get("summary").unwrap_or_default(),
        detail: parse_json(row.try_get("detail_json").unwrap_or_default()),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("面试结果读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("面试结果读取失败。"))?,
    })
}

pub async fn list_outcomes(pool: &SqlitePool) -> Result<Vec<InterviewOutcome>, AppError> {
    let rows = sqlx::query(
        "SELECT id, company, role, round, outcome, summary, detail_json, legacy_source,
             created_at, updated_at FROM interview_outcome WHERE owner_id = ?1 AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 100",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_outcome).collect()
}

pub async fn delete_outcome(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let result = sqlx::query(
        "UPDATE interview_outcome SET deleted_at = ?3, updated_at = ?3, company = '',
             role = '', round = '', outcome = 'unknown', summary = '', detail_json = '{}'
         WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(OWNER_ID)
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    if result.rows_affected() == 0 {
        return Err(AppError::new("NOT_FOUND", "面试结果不存在或已删除。"));
    }
    Ok(())
}

pub async fn save_outcome(
    pool: &SqlitePool,
    input: &SaveOutcomeInput,
) -> Result<InterviewOutcome, AppError> {
    if input.company.trim().is_empty() || input.role.trim().is_empty() {
        return Err(AppError::validation("面试结果的公司与岗位不能为空。"));
    }
    text(&input.summary, "面试结果说明")?;
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let existing: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT detail_json, deleted_at FROM interview_outcome WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    if existing
        .as_ref()
        .is_some_and(|(_, removed)| removed.is_some())
    {
        return Err(AppError::new("NOT_FOUND", "面试结果不存在或已删除。"));
    }
    let detail_json = match (&input.detail, &existing) {
        (Some(detail), _) => json_text(detail, "面试结果详情")?,
        (None, Some((raw, _))) => raw.clone(),
        (None, None) => "{}".into(),
    };
    if existing.is_some() {
        sqlx::query(
            "UPDATE interview_outcome SET company = ?1, role = ?2, round = ?3, outcome = ?4,
                 summary = ?5, detail_json = ?6, updated_at = ?7 WHERE id = ?8 AND owner_id = ?9",
        )
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.round.trim())
        .bind(&input.outcome)
        .bind(input.summary.trim())
        .bind(&detail_json)
        .bind(&now)
        .bind(&id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    } else {
        sqlx::query(
            "INSERT INTO interview_outcome(id, owner_id, company, role, round, outcome, summary,
                 detail_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.round.trim())
        .bind(&input.outcome)
        .bind(input.summary.trim())
        .bind(&detail_json)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }
    let row = sqlx::query(
        "SELECT id, company, role, round, outcome, summary, detail_json, legacy_source,
             created_at, updated_at FROM interview_outcome WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let outcome = map_outcome(&row)?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(outcome)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FailureDebrief {
    pub id: String,
    pub company: String,
    pub role: String,
    pub round: String,
    pub result: String,
    pub summary: String,
    pub detail: Value,
    pub legacy_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDebriefInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub company: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub round: String,
    #[serde(default = "rejected")]
    pub result: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub detail: Option<Value>,
}

fn rejected() -> String {
    "rejected".into()
}

fn map_debrief(row: &sqlx::sqlite::SqliteRow) -> Result<FailureDebrief, AppError> {
    Ok(FailureDebrief {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("失败复盘读取失败。"))?,
        company: row.try_get("company").unwrap_or_default(),
        role: row.try_get("role").unwrap_or_default(),
        round: row.try_get("round").unwrap_or_default(),
        result: row.try_get("result").unwrap_or_default(),
        summary: row.try_get("summary").unwrap_or_default(),
        detail: parse_json(row.try_get("detail_json").unwrap_or_default()),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("失败复盘读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("失败复盘读取失败。"))?,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceOption {
    pub id: String,
    pub task_id: String,
    pub dimension: String,
    pub score: u8,
    pub created_at: String,
}

pub async fn list_active_evidence(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<EvidenceOption>, AppError> {
    let rows = sqlx::query(
        "SELECT id, task_id, dimension, score, created_at FROM evidence_chain
         WHERE owner_id = ?1 AND memory_status = 'active'
         ORDER BY created_at DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 100))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| EvidenceOption {
            id: row.try_get("id").unwrap_or_default(),
            task_id: row.try_get("task_id").unwrap_or_default(),
            dimension: row.try_get("dimension").unwrap_or_default(),
            score: row.try_get::<i64, _>("score").unwrap_or(0).clamp(0, 100) as u8,
            created_at: row.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

pub async fn list_debriefs(pool: &SqlitePool) -> Result<Vec<FailureDebrief>, AppError> {
    let rows = sqlx::query(
        "SELECT id, company, role, round, result, summary, detail_json, legacy_source, created_at,
             updated_at FROM failure_debrief WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT 100",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_debrief).collect()
}

pub async fn save_debrief(
    pool: &SqlitePool,
    input: &SaveDebriefInput,
) -> Result<FailureDebrief, AppError> {
    text(&input.summary, "失败复盘说明")?;
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let existing: Option<(String,)> =
        sqlx::query_as("SELECT detail_json FROM failure_debrief WHERE id = ?1 AND owner_id = ?2")
            .bind(&id)
            .bind(OWNER_ID)
            .fetch_optional(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    let detail_json = match (&input.detail, &existing) {
        (Some(detail), _) => json_text(detail, "失败复盘详情")?,
        (None, Some((raw,))) => raw.clone(),
        (None, None) => "{}".into(),
    };
    if existing.is_some() {
        let changed = sqlx::query(
            "UPDATE failure_debrief SET company = ?1, role = ?2, round = ?3, result = ?4,
                 summary = ?5, detail_json = ?6, updated_at = ?7 WHERE id = ?8 AND owner_id = ?9
                 AND (company <> ?1 OR role <> ?2 OR round <> ?3 OR result <> ?4
                       OR summary <> ?5 OR detail_json <> ?6)",
        )
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.round.trim())
        .bind(&input.result)
        .bind(input.summary.trim())
        .bind(&detail_json)
        .bind(&now)
        .bind(&id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?
        .rows_affected();
        if changed > 0 {
            super::memory::invalidate_debrief(&mut tx, &id, &now).await?;
        }
    } else {
        sqlx::query(
            "INSERT INTO failure_debrief(id, owner_id, company, role, round, result, summary,
                 detail_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(input.company.trim())
        .bind(input.role.trim())
        .bind(input.round.trim())
        .bind(&input.result)
        .bind(input.summary.trim())
        .bind(&detail_json)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }
    let row = sqlx::query(
        "SELECT id, company, role, round, result, summary, detail_json, legacy_source, created_at,
             updated_at FROM failure_debrief WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let debrief = map_debrief(&row)?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(debrief)
}

/* --------------------------------------------------------------- 岗位任务 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoleTask {
    pub id: String,
    pub role_key: String,
    pub task_type: String,
    pub title: String,
    pub difficulty: String,
    pub detail: Value,
    pub legacy_source: String,
    pub builtin: bool,
    pub created_at: String,
    pub updated_at: String,
}

fn map_role_task(row: &sqlx::sqlite::SqliteRow) -> Result<RoleTask, AppError> {
    Ok(RoleTask {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("岗位任务读取失败。"))?,
        role_key: row.try_get("role_key").unwrap_or_default(),
        task_type: row.try_get("task_type").unwrap_or_default(),
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("岗位任务读取失败。"))?,
        difficulty: row.try_get("difficulty").unwrap_or_default(),
        detail: parse_json(row.try_get("detail_json").unwrap_or_default()),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        builtin: row.try_get::<i64, _>("builtin").unwrap_or(0) != 0,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("岗位任务读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("岗位任务读取失败。"))?,
    })
}

pub async fn list_role_tasks(pool: &SqlitePool) -> Result<Vec<RoleTask>, AppError> {
    crate::db::role_task_seeds::ensure_seeded(pool).await?;
    let rows = sqlx::query(
        "SELECT id, role_key, task_type, title, difficulty, detail_json, legacy_source,
             builtin, created_at, updated_at FROM role_task
         WHERE owner_id = ?1 AND deleted_at IS NULL
         ORDER BY role_key, builtin DESC, updated_at DESC LIMIT 200",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_role_task).collect()
}

pub async fn get_role_task(pool: &SqlitePool, id: &str) -> Result<RoleTask, AppError> {
    crate::db::role_task_seeds::ensure_seeded(pool).await?;
    read_role_task(pool, id).await
}

pub(super) async fn read_role_task<'e>(
    executor: impl sqlx::SqliteExecutor<'e>,
    id: &str,
) -> Result<RoleTask, AppError> {
    let row = sqlx::query(
        "SELECT id, role_key, task_type, title, difficulty, detail_json, legacy_source,
             builtin, created_at, updated_at FROM role_task
         WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(executor)
    .await
    .map_err(map_sqlx)?
    .ok_or_else(|| AppError::new("NOT_FOUND", "岗位任务不存在。"))?;
    map_role_task(&row)
}

/// 软删除：保留历史评估与证据；种子标记保证不会被再次自动创建。
pub async fn delete_role_task(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let affected = sqlx::query(
        "UPDATE role_task SET deleted_at = ?1, updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND deleted_at IS NULL",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        tx.rollback().await.map_err(map_sqlx)?;
        return Err(AppError::new("NOT_FOUND", "岗位任务不存在。"));
    }
    sqlx::query(
        "UPDATE training_task SET status = 'aborted', updated_at = ?1
         WHERE owner_id = ?2 AND role_task_id = ?3 AND status IN ('pending', 'active')",
    )
    .bind(&now)
    .bind(OWNER_ID)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(())
}

fn detail_text(detail: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(value) = detail.get(*key).and_then(Value::as_str) {
            if !value.trim().is_empty() {
                return value.trim().to_string();
            }
        }
    }
    String::new()
}

/// 供 `db::repo::role_task` 使用的旧字段读取；缺失时返回空串。
pub(crate) fn role_task_detail_text(detail: &Value, keys: &[&str]) -> String {
    detail_text(detail, keys)
}

/* -------------------------------------------------------------- 公司风格 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompanyProfile {
    pub id: String,
    pub company_name: String,
    pub industry: String,
    pub credibility: String,
    pub detail: Value,
    pub legacy_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCompanyInput {
    #[serde(default)]
    pub id: Option<String>,
    pub company_name: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default = "unverified")]
    pub credibility: String,
    #[serde(default)]
    pub detail: Option<Value>,
}

fn unverified() -> String {
    "unverified".into()
}

fn map_company(row: &sqlx::sqlite::SqliteRow) -> Result<CompanyProfile, AppError> {
    Ok(CompanyProfile {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("公司风格读取失败。"))?,
        company_name: row
            .try_get("company_name")
            .map_err(|_| AppError::database("公司风格读取失败。"))?,
        industry: row.try_get("industry").unwrap_or_default(),
        credibility: row.try_get("credibility").unwrap_or_default(),
        detail: parse_json(row.try_get("detail_json").unwrap_or_default()),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("公司风格读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("公司风格读取失败。"))?,
    })
}

pub async fn get_company(pool: &SqlitePool, id: &str) -> Result<Option<CompanyProfile>, AppError> {
    let row = sqlx::query(
        "SELECT id, company_name, industry, credibility, detail_json, legacy_source, created_at,
             updated_at FROM company_profile WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_company).transpose()
}

pub async fn list_companies(pool: &SqlitePool) -> Result<Vec<CompanyProfile>, AppError> {
    let rows = sqlx::query(
        "SELECT id, company_name, industry, credibility, detail_json, legacy_source, created_at,
             updated_at FROM company_profile WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT 200",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_company).collect()
}

pub async fn save_company(
    pool: &SqlitePool,
    input: &SaveCompanyInput,
) -> Result<CompanyProfile, AppError> {
    if input.company_name.trim().is_empty() {
        return Err(AppError::validation("公司名称不能为空。"));
    }
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let existing: Option<(String,)> =
        sqlx::query_as("SELECT detail_json FROM company_profile WHERE id = ?1 AND owner_id = ?2")
            .bind(&id)
            .bind(OWNER_ID)
            .fetch_optional(pool)
            .await
            .map_err(map_sqlx)?;
    let detail_json = match (&input.detail, &existing) {
        (Some(detail), _) => json_text(detail, "公司风格详情")?,
        (None, Some((raw,))) => raw.clone(),
        (None, None) => "{}".into(),
    };
    if existing.is_some() {
        sqlx::query(
            "UPDATE company_profile SET company_name = ?1, industry = ?2, credibility = ?3,
                 detail_json = ?4, updated_at = ?5 WHERE id = ?6 AND owner_id = ?7",
        )
        .bind(input.company_name.trim())
        .bind(input.industry.trim())
        .bind(&input.credibility)
        .bind(&detail_json)
        .bind(&now)
        .bind(&id)
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    } else {
        sqlx::query(
            "INSERT INTO company_profile(id, owner_id, company_name, industry, credibility,
                 detail_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(input.company_name.trim())
        .bind(input.industry.trim())
        .bind(&input.credibility)
        .bind(&detail_json)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    }
    let row = sqlx::query(
        "SELECT id, company_name, industry, credibility, detail_json, legacy_source, created_at,
             updated_at FROM company_profile WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    map_company(&row)
}

/* ------------------------------------------------------------ STAR 故事 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StarStory {
    pub id: String,
    pub title: String,
    pub situation: String,
    pub task: String,
    pub action: String,
    pub result: String,
    pub tags: Vec<String>,
    pub source: String,
    pub legacy_source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveStarStoryInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub situation: String,
    #[serde(default)]
    pub task: String,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub result: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "manual")]
    pub source: String,
}

fn manual() -> String {
    "manual".into()
}

fn map_story(row: &sqlx::sqlite::SqliteRow) -> Result<StarStory, AppError> {
    let tags: Vec<String> = serde_json::from_str(
        &row.try_get::<String, _>("tags_json")
            .unwrap_or_else(|_| "[]".into()),
    )
    .unwrap_or_default();
    Ok(StarStory {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("STAR 故事读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("STAR 故事读取失败。"))?,
        situation: row.try_get("situation").unwrap_or_default(),
        task: row.try_get("task").unwrap_or_default(),
        action: row.try_get("action").unwrap_or_default(),
        result: row.try_get("result").unwrap_or_default(),
        tags,
        source: row.try_get("source").unwrap_or_default(),
        legacy_source: row.try_get("legacy_source").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("STAR 故事读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("STAR 故事读取失败。"))?,
    })
}

pub async fn list_stories(pool: &SqlitePool) -> Result<Vec<StarStory>, AppError> {
    let rows = sqlx::query(
        "SELECT id, title, situation, task, action, result, tags_json, source, legacy_source,
             created_at, updated_at FROM star_story WHERE owner_id = ?1 ORDER BY updated_at DESC",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_story).collect()
}

pub async fn save_story(
    pool: &SqlitePool,
    input: &SaveStarStoryInput,
) -> Result<StarStory, AppError> {
    if input.title.trim().is_empty() {
        return Err(AppError::validation("STAR 故事标题不能为空。"));
    }
    text(&input.situation, "情境")?;
    text(&input.task, "任务")?;
    text(&input.action, "行动")?;
    text(&input.result, "结果")?;
    if input.tags.len() > 20 {
        return Err(AppError::validation("STAR 故事标签过多。"));
    }
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let tags = serde_json::to_string(&input.tags).unwrap_or_else(|_| "[]".into());
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM star_story WHERE id = ?1 AND owner_id = ?2")
            .bind(&id)
            .bind(OWNER_ID)
            .fetch_one(pool)
            .await
            .map_err(map_sqlx)?;
    if exists > 0 {
        sqlx::query(
            "UPDATE star_story SET title = ?1, situation = ?2, task = ?3, action = ?4,
                 result = ?5, tags_json = ?6, source = ?7, updated_at = ?8
             WHERE id = ?9 AND owner_id = ?10",
        )
        .bind(input.title.trim())
        .bind(input.situation.trim())
        .bind(input.task.trim())
        .bind(input.action.trim())
        .bind(input.result.trim())
        .bind(&tags)
        .bind(&input.source)
        .bind(&now)
        .bind(&id)
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    } else {
        sqlx::query(
            "INSERT INTO star_story(id, owner_id, title, situation, task, action, result, tags_json,
                 source, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(input.title.trim())
        .bind(input.situation.trim())
        .bind(input.task.trim())
        .bind(input.action.trim())
        .bind(input.result.trim())
        .bind(&tags)
        .bind(&input.source)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    }
    let row = sqlx::query(
        "SELECT id, title, situation, task, action, result, tags_json, source, legacy_source,
             created_at, updated_at FROM star_story WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    map_story(&row)
}

pub async fn delete_story(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let affected = sqlx::query("DELETE FROM star_story WHERE id = ?1 AND owner_id = ?2")
        .bind(id)
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .map_err(map_sqlx)?
        .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "STAR 故事不存在。"));
    }
    Ok(())
}

/* --------------------------------------------------------------- 准备度 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReadinessSnapshot {
    pub id: String,
    pub total_score: u8,
    pub level: String,
    pub detail: Value,
    pub created_at: String,
}

/// F43：可解释的训练准备度；不含录用概率。
pub async fn compute_readiness(pool: &SqlitePool) -> Result<ReadinessSnapshot, AppError> {
    let row = sqlx::query(
        "SELECT COUNT(*) AS count, COALESCE(AVG(score), 0) AS average
         FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let evidence_count: i64 = row.try_get("count").unwrap_or(0);
    let average: f64 = row.try_get("average").unwrap_or(0.0);
    let dimensions = sqlx::query(
        "SELECT dimension, COUNT(*) AS count, COALESCE(AVG(score), 0) AS average
         FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'
         GROUP BY dimension ORDER BY dimension",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let mut dimension_items = Vec::new();
    let mut covered = 0_i64;
    for dimension in &dimensions {
        let name: String = dimension.try_get("dimension").unwrap_or_default();
        let count: i64 = dimension.try_get("count").unwrap_or(0);
        let avg: f64 = dimension.try_get("average").unwrap_or(0.0);
        if count >= 3 {
            covered += 1;
        }
        let gap = if count < 3 {
            Some("insufficient_evidence")
        } else if avg < 60.0 {
            Some("low_score")
        } else {
            None
        };
        dimension_items.push(json!({
            "dimension": name,
            "evidenceCount": count,
            "average": avg.round() as i64,
            "gap": gap,
        }));
    }
    let dimension_total = dimensions.len() as i64;
    let coverage = if dimension_total == 0 {
        0.0
    } else {
        covered as f64 / dimension_total as f64 * 100.0
    };
    let task_row = sqlx::query(
        "SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed
         FROM training_task WHERE owner_id = ?1",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let tasks: i64 = task_row.try_get("total").unwrap_or(0);
    let completed: i64 = task_row.try_get("completed").unwrap_or(0);
    let completion = if tasks == 0 {
        0.0
    } else {
        completed as f64 / tasks as f64 * 100.0
    };
    let volume = (evidence_count as f64 * 5.0).min(100.0);
    let total = (average * 0.35 + volume * 0.3 + coverage * 0.2 + completion * 0.15)
        .round()
        .clamp(0.0, 100.0) as u8;
    let level = if evidence_count >= 10 && total >= 80 {
        "strong"
    } else if evidence_count >= 5 && total >= 65 {
        "ready"
    } else if total >= 40 {
        "developing"
    } else {
        "weak"
    };
    let gaps: Vec<Value> = dimension_items
        .iter()
        .filter(|item| item["gap"].as_str().is_some())
        .cloned()
        .collect();
    let detail = json!({
        "evidenceCount": evidence_count,
        "averageScore": average.round() as i64,
        "dimensions": dimension_items,
        "dimensionCoverage": coverage.round() as i64,
        "trainingCompletion": completion.round() as i64,
        "gaps": gaps,
        "method": "evidence_weighted_v1",
        "note": "训练准备度，不是录用概率。",
    });
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO offer_readiness_snapshot(id, owner_id, total_score, level, detail_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(i64::from(total))
    .bind(level)
    .bind(serde_json::to_string(&detail).unwrap_or_else(|_| "{}".into()))
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(ReadinessSnapshot {
        id,
        total_score: total,
        level: level.into(),
        detail,
        created_at: now,
    })
}

pub async fn list_readiness(pool: &SqlitePool) -> Result<Vec<ReadinessSnapshot>, AppError> {
    let rows = sqlx::query(
        "SELECT id, total_score, level, detail_json, created_at FROM offer_readiness_snapshot
         WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| ReadinessSnapshot {
            id: row.try_get("id").unwrap_or_default(),
            total_score: row
                .try_get::<i64, _>("total_score")
                .unwrap_or(0)
                .clamp(0, 100) as u8,
            level: row.try_get("level").unwrap_or_default(),
            detail: parse_json(row.try_get("detail_json").unwrap_or_default()),
            created_at: row.try_get("created_at").unwrap_or_default(),
        })
        .collect())
}

/* ------------------------------------------------- 旧 localStorage 导入 */

const LOCAL_KINDS: [&str; 9] = [
    "agent_runs",
    "orchestration_logs",
    "user_segments",
    "retention",
    "achievements",
    "usage",
    "company_style",
    "avatar_session",
    "rejection_debrief",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyLocalImport {
    pub id: String,
    pub kind: String,
    pub file_name: String,
    pub sha256: String,
    pub payload: Value,
    pub imported_at: String,
}

pub async fn import_local(
    pool: &SqlitePool,
    kind: &str,
    file_name: &str,
    payload: &Value,
) -> Result<LegacyLocalImport, AppError> {
    if !LOCAL_KINDS.contains(&kind) {
        return Err(AppError::validation("旧版本地数据类型无效。"));
    }
    let raw =
        serde_json::to_vec(payload).map_err(|_| AppError::internal("旧版本地数据序列化失败。"))?;
    if raw.len() > MAX_LOCAL_JSON_BYTES {
        return Err(AppError::validation("旧版本地数据文件过大。"));
    }
    let sha256 = hex::encode(Sha256::digest(&raw));
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO legacy_local_import(id, owner_id, kind, file_name, sha256, payload_json, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(owner_id, kind, sha256) DO NOTHING",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(kind)
    .bind(file_name.trim().chars().take(200).collect::<String>())
    .bind(&sha256)
    .bind(String::from_utf8(raw).unwrap_or_else(|_| "{}".into()))
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    let row = sqlx::query(
        "SELECT id, kind, file_name, sha256, payload_json, imported_at FROM legacy_local_import
         WHERE owner_id = ?1 AND kind = ?2 AND sha256 = ?3",
    )
    .bind(OWNER_ID)
    .bind(kind)
    .bind(&sha256)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(LegacyLocalImport {
        id: row.try_get("id").unwrap_or_default(),
        kind: row.try_get("kind").unwrap_or_default(),
        file_name: row.try_get("file_name").unwrap_or_default(),
        sha256,
        payload: parse_json(row.try_get("payload_json").unwrap_or_default()),
        imported_at: row.try_get("imported_at").unwrap_or_default(),
    })
}

pub async fn list_local(pool: &SqlitePool) -> Result<Vec<LegacyLocalImport>, AppError> {
    let rows = sqlx::query(
        "SELECT id, kind, file_name, sha256, payload_json, imported_at FROM legacy_local_import
         WHERE owner_id = ?1 ORDER BY imported_at DESC LIMIT 100",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| LegacyLocalImport {
            id: row.try_get("id").unwrap_or_default(),
            kind: row.try_get("kind").unwrap_or_default(),
            file_name: row.try_get("file_name").unwrap_or_default(),
            sha256: row.try_get("sha256").unwrap_or_default(),
            payload: parse_json(row.try_get("payload_json").unwrap_or_default()),
            imported_at: row.try_get("imported_at").unwrap_or_default(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn removed_imported_outcome_stays_removed_after_projection() {
        let db = Database::open_in_memory().await.unwrap();
        let pool = db.pool();
        let timestamp = now_iso();
        sqlx::query(
            "INSERT INTO legacy_archive(id, table_name, row_id, payload_json, archived_at)
             VALUES ('archive-outcome','InterviewOutcome','old-outcome',?1,?2)",
        )
        .bind(r#"{"company":"Synthetic company","role":"Engineer","outcome":"offer","outcomeSummary":"test"}"#)
        .bind(timestamp)
        .execute(pool)
        .await
        .unwrap();
        let mut tx = pool.begin().await.unwrap();
        crate::migration::assets::project_legacy_assets(&mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let outcome = list_outcomes(pool).await.unwrap().pop().unwrap();
        delete_outcome(pool, &outcome.id).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        crate::migration::assets::project_legacy_assets(&mut tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(list_outcomes(pool).await.unwrap().is_empty());
        assert_eq!(
            delete_outcome(pool, &outcome.id).await.unwrap_err().code,
            "NOT_FOUND"
        );
        let record: (String, String, String) = sqlx::query_as(
            "SELECT company, summary, detail_json FROM interview_outcome WHERE id=?1",
        )
        .bind(outcome.id)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(record, (String::new(), String::new(), "{}".into()));
    }

    #[tokio::test]
    async fn sprint_and_company_profiles_roundtrip() {
        let db = Database::open_in_memory().await.unwrap();
        let sprint = save_sprint(
            db.pool(),
            &SaveSprintInput {
                id: None,
                company: "示例公司".into(),
                role: "后端工程师".into(),
                summary: "三天冲刺".into(),
                status: "active".into(),
                plan: Some(json!({"mustPracticeQuestions": ["项目介绍"]})),
            },
        )
        .await
        .unwrap();
        assert_eq!(list_sprints(db.pool()).await.unwrap().len(), 1);
        assert_eq!(sprint.plan["mustPracticeQuestions"][0], "项目介绍");
        let updated = save_sprint(
            db.pool(),
            &SaveSprintInput {
                id: Some(sprint.id.clone()),
                company: "示例公司".into(),
                role: "后端工程师".into(),
                summary: "两天冲刺".into(),
                status: "completed".into(),
                plan: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.summary, "两天冲刺");
        assert_eq!(updated.plan["mustPracticeQuestions"][0], "项目介绍");
        assert_eq!(
            save_sprint(
                db.pool(),
                &SaveSprintInput {
                    id: None,
                    company: String::new(),
                    role: "x".into(),
                    summary: String::new(),
                    status: "draft".into(),
                    plan: None,
                }
            )
            .await
            .unwrap_err()
            .code,
            "VALIDATION_ERROR"
        );

        let company = save_company(
            db.pool(),
            &SaveCompanyInput {
                id: None,
                company_name: "示例公司".into(),
                industry: "互联网".into(),
                credibility: "low".into(),
                detail: Some(json!({"interviewStyle": "追问项目细节"})),
            },
        )
        .await
        .unwrap();
        assert_eq!(company.detail["interviewStyle"], "追问项目细节");
        assert_eq!(list_companies(db.pool()).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn readiness_is_explainable_and_has_no_probability() {
        let db = Database::open_in_memory().await.unwrap();
        for (id, dimension, score) in [
            ("e1", "logic", 80),
            ("e2", "logic", 70),
            ("e3", "logic", 90),
            ("e4", "depth", 40),
        ] {
            sqlx::query(
                "INSERT INTO evidence_chain(id, owner_id, task_id, dimension, score, evidence,
                     attempt_fingerprint, memory_status, created_at)
                 VALUES (?1, 'local_owner', 't1', ?2, ?3, '合成证据', ?1, 'active',
                     '2026-11-26T00:00:00Z')",
            )
            .bind(id)
            .bind(dimension)
            .bind(score)
            .execute(db.pool())
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO training_task(id, owner_id, title, status, skill_key, created_at, updated_at)
             VALUES ('t1', 'local_owner', '训练', 'completed', 'logic',
                 '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let readiness = compute_readiness(db.pool()).await.unwrap();
        assert_eq!(readiness.detail["evidenceCount"], 4);
        assert_eq!(readiness.detail["method"], "evidence_weighted_v1");
        assert!(readiness.detail.get("probability").is_none());
        let gaps = readiness.detail["gaps"].as_array().unwrap();
        assert!(gaps.iter().any(|gap| gap["dimension"] == "depth"));
        assert_eq!(list_readiness(db.pool()).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn legacy_local_import_is_idempotent_and_typed() {
        let db = Database::open_in_memory().await.unwrap();
        let payload = json!({"runs": [{"id": "r1", "goal": "合成目标"}]});
        let first = import_local(db.pool(), "agent_runs", "agent-runs.json", &payload)
            .await
            .unwrap();
        let second = import_local(db.pool(), "agent_runs", "agent-runs.json", &payload)
            .await
            .unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(list_local(db.pool()).await.unwrap().len(), 1);
        assert_eq!(
            import_local(db.pool(), "unknown", "x.json", &payload)
                .await
                .unwrap_err()
                .code,
            "VALIDATION_ERROR"
        );
    }
}
