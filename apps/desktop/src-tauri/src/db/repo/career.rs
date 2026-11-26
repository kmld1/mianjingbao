//! F31/F45 职业目标与每日教练建议。
//!
//! 每日建议只根据本地目标、活跃证据与未完成训练任务生成，并按日期复用，
//! 不调用 AI、不生成录用概率，也不把推断写成用户事实。

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

use super::{OWNER_ID, opt_string};

const STATUSES: [&str; 4] = ["active", "completed", "paused", "archived"];
const MAX_ROLE: usize = 200;
const MAX_TEXT: usize = 2000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CareerGoal {
    pub id: String,
    pub target_role: String,
    pub target_company: String,
    pub target_industry: String,
    pub deadline: Option<String>,
    pub status: String,
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCareerGoalInput {
    #[serde(default)]
    pub id: Option<String>,
    pub target_role: String,
    #[serde(default)]
    pub target_company: String,
    #[serde(default)]
    pub target_industry: String,
    #[serde(default)]
    pub deadline: Option<String>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub notes: String,
}

fn default_status() -> String {
    "active".into()
}

fn map_goal(row: &sqlx::sqlite::SqliteRow) -> Result<CareerGoal, AppError> {
    Ok(CareerGoal {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        target_role: row
            .try_get("target_role")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        target_company: row
            .try_get("target_company")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        target_industry: row
            .try_get("target_industry")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        deadline: opt_string(row, "deadline"),
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        notes: row
            .try_get("notes")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("职业目标读取失败。"))?,
    })
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<CareerGoal>, AppError> {
    let rows = sqlx::query(
        "SELECT id, target_role, target_company, target_industry, deadline, status, notes,
             created_at, updated_at FROM career_goal WHERE owner_id = ?1
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
                  updated_at DESC",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_goal).collect()
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<CareerGoal>, AppError> {
    let row = sqlx::query(
        "SELECT id, target_role, target_company, target_industry, deadline, status, notes,
             created_at, updated_at FROM career_goal WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_goal).transpose()
}

pub async fn save(pool: &SqlitePool, input: &SaveCareerGoalInput) -> Result<CareerGoal, AppError> {
    let role = input.target_role.trim();
    if role.is_empty() || role.chars().count() > MAX_ROLE {
        return Err(AppError::validation(
            "职业目标岗位不能为空且不能超过 200 个字符。",
        ));
    }
    if input.notes.chars().count() > MAX_TEXT {
        return Err(AppError::validation("职业目标说明过长。"));
    }
    if !STATUSES.contains(&input.status.as_str()) {
        return Err(AppError::validation("职业目标状态无效。"));
    }
    let deadline = input
        .deadline
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(value) = deadline {
        NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map_err(|_| AppError::validation("职业目标截止日期必须为 YYYY-MM-DD。"))?;
    }
    let now = now_iso();
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let existing = get(pool, &id).await?;
    if let Some(existing) = &existing {
        sqlx::query(
            "UPDATE career_goal SET target_role = ?1, target_company = ?2, target_industry = ?3,
                 deadline = ?4, status = ?5, notes = ?6, updated_at = ?7 WHERE id = ?8 AND owner_id = ?9",
        )
        .bind(role)
        .bind(input.target_company.trim())
        .bind(input.target_industry.trim())
        .bind(deadline)
        .bind(&input.status)
        .bind(input.notes.trim())
        .bind(&now)
        .bind(&existing.id)
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    } else {
        sqlx::query(
            "INSERT INTO career_goal(id, owner_id, target_role, target_company, target_industry,
                 deadline, status, notes, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(role)
        .bind(input.target_company.trim())
        .bind(input.target_industry.trim())
        .bind(deadline)
        .bind(&input.status)
        .bind(input.notes.trim())
        .bind(&now)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    }
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("职业目标写入后无法读取。"))
}

pub async fn archive(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let affected = sqlx::query(
        "UPDATE career_goal SET status = 'archived', updated_at = ?1 WHERE id = ?2 AND owner_id = ?3",
    )
    .bind(now_iso())
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "职业目标不存在。"));
    }
    Ok(())
}

fn short(value: &str, limit: usize) -> String {
    let mut out: String = value.trim().chars().take(limit).collect();
    if value.trim().chars().count() > limit {
        out.push('…');
    }
    out
}

/// 每日建议：同一日期复用同一条 recommendation，删除后不会由旧缓存复活。
pub async fn daily_suggestion(pool: &SqlitePool, date: &str) -> Result<Value, AppError> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| AppError::validation("建议日期必须为 YYYY-MM-DD。"))?;
    if let Some(existing) = sqlx::query(
        "SELECT id, reason, evidence_ids_json FROM recommendation
         WHERE owner_id = ?1 AND kind = 'daily-coach' AND target_id = ?2 AND status = 'active'
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .bind(date)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?
    {
        let evidence: Value = serde_json::from_str(
            &existing
                .try_get::<String, _>("evidence_ids_json")
                .unwrap_or_else(|_| "[]".into()),
        )
        .unwrap_or_else(|_| json!([]));
        return Ok(json!({
            "id": existing.try_get::<String, _>("id").unwrap_or_default(),
            "date": date,
            "reason": existing.try_get::<String, _>("reason").unwrap_or_default(),
            "source": "local",
            "evidenceIds": evidence,
        }));
    }

    let goal = sqlx::query(
        "SELECT id, target_role, target_company FROM career_goal
         WHERE owner_id = ?1 AND status = 'active' ORDER BY updated_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let goal_role = goal
        .as_ref()
        .and_then(|row| row.try_get::<String, _>("target_role").ok())
        .filter(|value| !value.trim().is_empty());
    let fallback_role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM preparation_case WHERE owner_id = ?1 AND deleted_at IS NULL
         AND role <> '' ORDER BY updated_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;

    let weakest = sqlx::query(
        "SELECT dimension, COUNT(*) AS count, AVG(score) AS average
         FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'
         GROUP BY dimension ORDER BY average ASC LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let open_task: Option<(String, String)> = sqlx::query_as(
        "SELECT id, title FROM training_task WHERE owner_id = ?1 AND status IN ('pending', 'active')
         ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, created_at
         LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let evidence_ids: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM evidence_chain WHERE owner_id = ?1 AND memory_status = 'active'
         ORDER BY created_at DESC LIMIT 3",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;

    let role = goal_role.or(fallback_role).unwrap_or_default();
    let mut parts = Vec::new();
    if !role.is_empty() {
        parts.push(format!("围绕「{}」目标", short(&role, 60)));
    }
    if let Some(row) = &weakest {
        let dimension: String = row.try_get("dimension").unwrap_or_default();
        let count: i64 = row.try_get("count").unwrap_or(0);
        if !dimension.is_empty() && count > 0 {
            parts.push(format!(
                "优先补强「{}」维度（{} 条活跃证据）",
                short(&dimension, 40),
                count
            ));
        }
    }
    if let Some((_, title)) = &open_task {
        parts.push(format!("先完成训练任务「{}」", short(title, 80)));
    }
    if parts.is_empty() {
        parts.push("完成一次模拟面试，为当前岗位建立第一批证据".into());
    }
    let reason = format!("{}。", parts.join("；"));
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO recommendation(id, owner_id, kind, target_id, reason, evidence_ids_json,
             status, created_at, updated_at)
         VALUES (?1, ?2, 'daily-coach', ?3, ?4, ?5, 'active', ?6, ?6)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(date)
    .bind(&reason)
    .bind(serde_json::to_string(&evidence_ids).unwrap_or_else(|_| "[]".into()))
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(json!({
        "id": id,
        "date": date,
        "reason": reason,
        "source": "local",
        "evidenceIds": evidence_ids,
        "goal": goal.map(|row| json!({
            "id": row.try_get::<String, _>("id").unwrap_or_default(),
            "targetRole": row.try_get::<String, _>("target_role").unwrap_or_default(),
            "targetCompany": row.try_get::<String, _>("target_company").unwrap_or_default(),
        })),
        "trainingTaskId": open_task.as_ref().map(|(id, _)| id.clone()),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn saves_updates_and_archives_career_goal() {
        let db = Database::open_in_memory().await.unwrap();
        let goal = save(
            db.pool(),
            &SaveCareerGoalInput {
                id: None,
                target_role: "后端工程师".into(),
                target_company: "示例公司".into(),
                target_industry: "互联网".into(),
                deadline: Some("2027-01-01".into()),
                status: "active".into(),
                notes: "先补系统设计".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(list(db.pool()).await.unwrap().len(), 1);
        let updated = save(
            db.pool(),
            &SaveCareerGoalInput {
                id: Some(goal.id.clone()),
                target_role: "资深后端工程师".into(),
                target_company: String::new(),
                target_industry: String::new(),
                deadline: None,
                status: "paused".into(),
                notes: String::new(),
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.id, goal.id);
        assert_eq!(updated.target_role, "资深后端工程师");
        assert_eq!(updated.status, "paused");
        assert_eq!(
            save(
                db.pool(),
                &SaveCareerGoalInput {
                    id: None,
                    target_role: "x".into(),
                    target_company: String::new(),
                    target_industry: String::new(),
                    deadline: Some("2026-13-01".into()),
                    status: "active".into(),
                    notes: String::new(),
                }
            )
            .await
            .unwrap_err()
            .code,
            "VALIDATION_ERROR"
        );
        archive(db.pool(), &goal.id).await.unwrap();
        assert_eq!(list(db.pool()).await.unwrap()[0].status, "archived");
    }

    #[tokio::test]
    async fn daily_suggestion_uses_goal_evidence_and_open_task() {
        let db = Database::open_in_memory().await.unwrap();
        save(
            db.pool(),
            &SaveCareerGoalInput {
                id: None,
                target_role: "平台工程师".into(),
                target_company: String::new(),
                target_industry: String::new(),
                deadline: None,
                status: "active".into(),
                notes: String::new(),
            },
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO training_task(id, owner_id, title, status, skill_key, created_at, updated_at)
             VALUES ('t1', 'local_owner', '补齐容量规划证据', 'pending', 'capacity',
                 '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO evidence_chain(id, owner_id, task_id, dimension, score, evidence,
                 attempt_fingerprint, memory_status, created_at)
             VALUES ('e1', 'local_owner', 't1', 'depth', 55, '合成证据', 'fp1', 'active',
                 '2026-11-26T00:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let first = daily_suggestion(db.pool(), "2026-11-26").await.unwrap();
        let reason = first["reason"].as_str().unwrap_or_default();
        assert!(reason.contains("平台工程师"), "{reason}");
        assert!(reason.contains("depth"), "{reason}");
        assert!(reason.contains("补齐容量规划证据"), "{reason}");
        assert_eq!(first["trainingTaskId"], "t1");
        assert_eq!(first["evidenceIds"].as_array().unwrap().len(), 1);
        let second = daily_suggestion(db.pool(), "2026-11-26").await.unwrap();
        assert_eq!(first["id"], second["id"]);
        assert_eq!(
            daily_suggestion(db.pool(), "2026-13-01")
                .await
                .unwrap_err()
                .code,
            "VALIDATION_ERROR"
        );
    }
}
