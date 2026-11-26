//! F24 今日任务（Mission）Repository。
//!
//! 同一所有者同一天只有一条 Mission；步骤状态变化后在同一事务内重算完成度。
//! 任务生成只使用本地训练任务、推荐和最近分析，不调用 AI、不伪造分数。

use std::collections::HashSet;

use chrono::NaiveDate;
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{Mission, MissionStep, SaveMissionInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const MAX_STEPS: usize = 20;
const MAX_TITLE: usize = 200;
const MAX_SUMMARY: usize = 2000;
const KINDS: [&str; 4] = ["training", "review", "mock", "prep"];
const STATUSES: [&str; 3] = ["pending", "done", "skipped"];

fn validate_date(date: &str) -> Result<(), AppError> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| AppError::validation("任务日期格式必须为 YYYY-MM-DD。"))
}

pub fn today() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

fn map_mission(row: &sqlx::sqlite::SqliteRow) -> Result<Mission, AppError> {
    let meta_json: String = row
        .try_get("meta_json")
        .map_err(|_| AppError::database("今日任务读取失败。"))?;
    Ok(Mission {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        date: row
            .try_get("date")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        completion: row
            .try_get::<i64, _>("completion")
            .map_err(|_| AppError::database("今日任务读取失败。"))?
            .clamp(0, 100) as u8,
        meta: serde_json::from_str(&meta_json)
            .map_err(|_| AppError::database("今日任务元数据损坏。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("今日任务读取失败。"))?,
        steps: Vec::new(),
    })
}

fn map_step(row: &sqlx::sqlite::SqliteRow) -> Result<MissionStep, AppError> {
    let meta_json: String = row
        .try_get("meta_json")
        .map_err(|_| AppError::database("任务步骤读取失败。"))?;
    Ok(MissionStep {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        mission_id: row
            .try_get("mission_id")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        sort: row
            .try_get("sort")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        description: row
            .try_get("description")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        kind: row
            .try_get("kind")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        task_id: row
            .try_get("task_id")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
        meta: serde_json::from_str(&meta_json)
            .map_err(|_| AppError::database("任务步骤元数据损坏。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("任务步骤读取失败。"))?,
    })
}

async fn load_steps(pool: &SqlitePool, mission_id: &str) -> Result<Vec<MissionStep>, AppError> {
    let rows = sqlx::query(
        "SELECT id, mission_id, sort, title, description, kind, task_id, status, meta_json, created_at
         FROM mission_step WHERE mission_id = ?1 ORDER BY sort, created_at",
    )
    .bind(mission_id)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_step).collect()
}

pub async fn get_by_date(pool: &SqlitePool, date: &str) -> Result<Option<Mission>, AppError> {
    validate_date(date)?;
    let row = sqlx::query(
        "SELECT id, date, title, summary, status, completion, meta_json, created_at, updated_at
         FROM mission WHERE owner_id = ?1 AND date = ?2",
    )
    .bind(OWNER_ID)
    .bind(date)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let Some(row) = row else { return Ok(None) };
    let mut mission = map_mission(&row)?;
    mission.steps = load_steps(pool, &mission.id).await?;
    Ok(Some(mission))
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<Mission>, AppError> {
    let row = sqlx::query(
        "SELECT id, date, title, summary, status, completion, meta_json, created_at, updated_at
         FROM mission WHERE owner_id = ?1 AND id = ?2",
    )
    .bind(OWNER_ID)
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let Some(row) = row else { return Ok(None) };
    let mut mission = map_mission(&row)?;
    mission.steps = load_steps(pool, &mission.id).await?;
    Ok(Some(mission))
}

pub async fn list(pool: &SqlitePool, limit: i64) -> Result<Vec<Mission>, AppError> {
    let rows = sqlx::query(
        "SELECT id, date, title, summary, status, completion, meta_json, created_at, updated_at
         FROM mission WHERE owner_id = ?1 ORDER BY date DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 100))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let mut missions = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut mission = map_mission(row)?;
        mission.steps = load_steps(pool, &mission.id).await?;
        missions.push(mission);
    }
    Ok(missions)
}

fn validate_steps(steps: &[crate::db::models::MissionStepInput]) -> Result<(), AppError> {
    if steps.len() > MAX_STEPS {
        return Err(AppError::validation(format!(
            "今日任务最多 {MAX_STEPS} 个步骤。"
        )));
    }
    for step in steps {
        let title = step.title.trim();
        if title.is_empty() {
            return Err(AppError::validation("任务步骤标题不能为空。"));
        }
        if title.chars().count() > MAX_TITLE {
            return Err(AppError::validation("任务步骤标题过长。"));
        }
        if !KINDS.contains(&step.kind.as_str()) {
            return Err(AppError::validation("任务步骤类型无效。"));
        }
        if !STATUSES.contains(&step.status.as_str()) {
            return Err(AppError::validation("任务步骤状态无效。"));
        }
        if step.description.chars().count() > MAX_SUMMARY {
            return Err(AppError::validation("任务步骤说明过长。"));
        }
    }
    Ok(())
}

fn completion(steps: &[MissionStep]) -> (u8, &'static str) {
    if steps.is_empty() {
        return (0, "active");
    }
    let resolved = steps
        .iter()
        .filter(|step| step.status == "done" || step.status == "skipped")
        .count();
    let value = (resolved * 100 / steps.len()) as u8;
    (
        value,
        if resolved == steps.len() {
            "completed"
        } else {
            "active"
        },
    )
}

pub async fn save(pool: &SqlitePool, input: &SaveMissionInput) -> Result<Mission, AppError> {
    validate_date(&input.date)?;
    let title = input.title.trim();
    let title = if title.is_empty() {
        "今日任务"
    } else {
        title
    };
    if title.chars().count() > MAX_TITLE {
        return Err(AppError::validation("今日任务标题过长。"));
    }
    if input.summary.chars().count() > MAX_SUMMARY {
        return Err(AppError::validation("今日任务说明过长。"));
    }
    validate_steps(&input.steps)?;

    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM mission WHERE owner_id = ?1 AND date = ?2")
            .bind(OWNER_ID)
            .bind(&input.date)
            .fetch_optional(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    let mission_id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if sqlx::query(
        "INSERT INTO mission(id, owner_id, date, title, summary, status, completion, meta_json,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'active', 0, '{}', ?6, ?6)
         ON CONFLICT(owner_id, date) DO UPDATE SET title = excluded.title,
             summary = excluded.summary, updated_at = excluded.updated_at",
    )
    .bind(&mission_id)
    .bind(OWNER_ID)
    .bind(&input.date)
    .bind(title)
    .bind(input.summary.trim())
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected()
        == 0
    {
        return Err(AppError::internal("今日任务写入失败。"));
    }

    let owned: HashSet<String> =
        sqlx::query_scalar("SELECT id FROM mission_step WHERE mission_id = ?1")
            .bind(&mission_id)
            .fetch_all(&mut *tx)
            .await
            .map_err(map_sqlx)?
            .into_iter()
            .collect();
    let mut keep = HashSet::new();
    for (index, step) in input.steps.iter().enumerate() {
        let step_id = match step
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            Some(id) => {
                if !owned.contains(id) {
                    return Err(AppError::validation("任务步骤不属于当前任务。"));
                }
                id.to_string()
            }
            None => uuid::Uuid::new_v4().to_string(),
        };
        if !keep.insert(step_id.clone()) {
            return Err(AppError::validation("任务步骤标识重复。"));
        }
        if owned.contains(&step_id) {
            sqlx::query(
                "UPDATE mission_step SET sort = ?1, title = ?2, description = ?3, kind = ?4,
                     task_id = ?5, status = ?6 WHERE id = ?7 AND mission_id = ?8",
            )
            .bind(index as i64)
            .bind(step.title.trim())
            .bind(step.description.trim())
            .bind(&step.kind)
            .bind(step.task_id.trim())
            .bind(&step.status)
            .bind(&step_id)
            .bind(&mission_id)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
        } else {
            sqlx::query(
                "INSERT INTO mission_step(id, mission_id, sort, title, description, kind, task_id,
                     status, meta_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '{}', ?9)",
            )
            .bind(&step_id)
            .bind(&mission_id)
            .bind(index as i64)
            .bind(step.title.trim())
            .bind(step.description.trim())
            .bind(&step.kind)
            .bind(step.task_id.trim())
            .bind(&step.status)
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
        }
    }
    for stale in owned.difference(&keep) {
        sqlx::query("DELETE FROM mission_step WHERE id = ?1 AND mission_id = ?2")
            .bind(stale)
            .bind(&mission_id)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    }
    let rows = sqlx::query(
        "SELECT id, mission_id, sort, title, description, kind, task_id, status, meta_json, created_at
         FROM mission_step WHERE mission_id = ?1 ORDER BY sort, created_at",
    )
    .bind(&mission_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let steps: Vec<MissionStep> = rows.iter().map(map_step).collect::<Result<_, _>>()?;
    let (value, status) = completion(&steps);
    sqlx::query(
        "UPDATE mission SET status = ?1, completion = ?2, updated_at = ?3 WHERE id = ?4 AND owner_id = ?5",
    )
    .bind(status)
    .bind(i64::from(value))
    .bind(&now)
    .bind(&mission_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &mission_id)
        .await?
        .ok_or_else(|| AppError::internal("今日任务写入后无法读取。"))
}

pub async fn set_step_status(
    pool: &SqlitePool,
    step_id: &str,
    status: &str,
) -> Result<Mission, AppError> {
    if !STATUSES.contains(&status) {
        return Err(AppError::validation("任务步骤状态无效。"));
    }
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let mission_id: Option<String> = sqlx::query_scalar(
        "SELECT s.mission_id FROM mission_step s JOIN mission m ON m.id = s.mission_id
         WHERE s.id = ?1 AND m.owner_id = ?2",
    )
    .bind(step_id)
    .bind(OWNER_ID)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let mission_id = mission_id.ok_or_else(|| AppError::new("NOT_FOUND", "任务步骤不存在。"))?;
    sqlx::query("UPDATE mission_step SET status = ?1 WHERE id = ?2 AND mission_id = ?3")
        .bind(status)
        .bind(step_id)
        .bind(&mission_id)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    let rows = sqlx::query(
        "SELECT id, mission_id, sort, title, description, kind, task_id, status, meta_json, created_at
         FROM mission_step WHERE mission_id = ?1 ORDER BY sort, created_at",
    )
    .bind(&mission_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let steps: Vec<MissionStep> = rows.iter().map(map_step).collect::<Result<_, _>>()?;
    let (value, next_status) = completion(&steps);
    sqlx::query(
        "UPDATE mission SET status = ?1, completion = ?2, updated_at = ?3 WHERE id = ?4 AND owner_id = ?5",
    )
    .bind(next_status)
    .bind(i64::from(value))
    .bind(&now)
    .bind(&mission_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &mission_id)
        .await?
        .ok_or_else(|| AppError::internal("任务步骤更新后无法读取。"))
}

fn short(value: &str, limit: usize) -> String {
    let mut out: String = value.trim().chars().take(limit).collect();
    if value.trim().chars().count() > limit {
        out.push('…');
    }
    out
}

/// 从本地训练任务、推荐和最近分析生成今日任务；同一天再次调用返回既有任务。
pub async fn create_suggested(pool: &SqlitePool, date: Option<&str>) -> Result<Mission, AppError> {
    let date = date
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("");
    let date = if date.is_empty() {
        today()
    } else {
        date.to_string()
    };
    validate_date(&date)?;
    if let Some(existing) = get_by_date(pool, &date).await? {
        return Ok(existing);
    }
    let mut steps: Vec<crate::db::models::MissionStepInput> = Vec::new();
    let mut seen_titles = HashSet::new();

    let tasks = sqlx::query(
        "SELECT id, title FROM training_task
         WHERE owner_id = ?1 AND status IN ('pending', 'active')
         ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                  created_at LIMIT 3",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    for row in &tasks {
        let title: String = row.get("title");
        if seen_titles.insert(title.clone()) {
            steps.push(crate::db::models::MissionStepInput {
                id: None,
                title: short(&title, 120),
                description: "来自训练中心，完成一次练习并记录结果。".into(),
                kind: "training".into(),
                task_id: row.get("id"),
                status: "pending".into(),
            });
        }
    }

    let recommendations = sqlx::query(
        "SELECT kind, reason FROM recommendation
         WHERE owner_id = ?1 AND status = 'active' ORDER BY created_at DESC LIMIT 3",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    for row in &recommendations {
        let reason: String = row.get("reason");
        let title = short(&reason, 100);
        if !title.is_empty() && seen_titles.insert(title.clone()) {
            steps.push(crate::db::models::MissionStepInput {
                id: None,
                title,
                description: format!("推荐类型：{}", row.get::<String, _>("kind")),
                kind: "prep".into(),
                task_id: String::new(),
                status: "pending".into(),
            });
        }
    }

    let action: Option<String> = sqlx::query_scalar(
        "SELECT next_best_action FROM analysis
         WHERE owner_id = ?1 AND deleted_at IS NULL AND next_best_action <> ''
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    if let Some(action) = action {
        let title = short(&action, 120);
        if seen_titles.insert(title.clone()) {
            steps.push(crate::db::models::MissionStepInput {
                id: None,
                title,
                description: "来自最近一次分析建议。".into(),
                kind: "review".into(),
                task_id: String::new(),
                status: "pending".into(),
            });
        }
    }

    if steps.is_empty() {
        steps.push(crate::db::models::MissionStepInput {
            id: None,
            title: "导入简历与 JD，完成一次岗位准备".into(),
            description: "还没有训练任务或推荐时，从岗位准备开始建立证据。".into(),
            kind: "prep".into(),
            task_id: String::new(),
            status: "pending".into(),
        });
        steps.push(crate::db::models::MissionStepInput {
            id: None,
            title: "完成一次模拟面试并复盘".into(),
            description: "没有可用证据时，先完成一次完整练习。".into(),
            kind: "mock".into(),
            task_id: String::new(),
            status: "pending".into(),
        });
    }

    save(
        pool,
        &SaveMissionInput {
            date,
            title: "今日任务".into(),
            summary: "由本地训练任务、推荐和最近分析生成的今日行动清单。".into(),
            steps,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::db::repo::training::{NewTrainingTask, create as create_task};

    fn step(title: &str) -> crate::db::models::MissionStepInput {
        crate::db::models::MissionStepInput {
            id: None,
            title: title.into(),
            description: String::new(),
            kind: "training".into(),
            task_id: String::new(),
            status: "pending".into(),
        }
    }

    #[tokio::test]
    async fn mission_is_unique_per_date_and_recomputes_completion() {
        let db = Database::open_in_memory().await.unwrap();
        let saved = save(
            db.pool(),
            &SaveMissionInput {
                date: "2026-11-26".into(),
                title: "面试冲刺".into(),
                summary: String::new(),
                steps: vec![step("练习项目介绍"), step("复盘上次面试")],
            },
        )
        .await
        .unwrap();
        assert_eq!(saved.completion, 0);
        assert_eq!(saved.status, "active");
        assert_eq!(saved.steps.len(), 2);

        let first = saved.steps[0].id.clone();
        let second = saved.steps[1].id.clone();
        let half = set_step_status(db.pool(), &first, "done").await.unwrap();
        assert_eq!(half.completion, 50);
        assert_eq!(half.status, "active");

        let done = set_step_status(db.pool(), &second, "skipped")
            .await
            .unwrap();
        assert_eq!(done.completion, 100);
        assert_eq!(done.status, "completed");

        let updated = save(
            db.pool(),
            &SaveMissionInput {
                date: "2026-11-26".into(),
                title: "面试冲刺（修订）".into(),
                summary: "只保留一个步骤".into(),
                steps: vec![crate::db::models::MissionStepInput {
                    id: Some(first.clone()),
                    title: "练习项目介绍（修订）".into(),
                    description: "补充量化指标".into(),
                    kind: "training".into(),
                    task_id: String::new(),
                    status: "done".into(),
                }],
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.id, saved.id);
        assert_eq!(updated.steps.len(), 1);
        assert_eq!(updated.steps[0].id, first);
        assert_eq!(updated.completion, 100);
        assert_eq!(list(db.pool(), 10).await.unwrap().len(), 1);
        assert_eq!(
            get_by_date(db.pool(), "2026-13-01").await.unwrap_err().code,
            "VALIDATION_ERROR"
        );
        assert_eq!(
            set_step_status(db.pool(), &second, "done")
                .await
                .unwrap_err()
                .code,
            "NOT_FOUND"
        );
    }

    #[tokio::test]
    async fn suggested_mission_uses_local_evidence_and_is_idempotent() {
        let db = Database::open_in_memory().await.unwrap();
        create_task(
            db.pool(),
            &NewTrainingTask {
                title: "补一个高并发案例".into(),
                target_weakness: "证据不足".into(),
                skill_key: "system-design".into(),
                question_kind: "original".into(),
                question_text: "介绍一次高并发改造。".into(),
                case_id: None,
                difficulty: "medium".into(),
                priority: "high".into(),
                parent_task_id: String::new(),
            },
        )
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO recommendation(id, owner_id, kind, target_id, reason, evidence_ids_json,
                 status, created_at, updated_at)
             VALUES ('r1', 'local_owner', 'training', '', '优先补齐证据链',
                 '[]', 'active', '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO evidence_chain(id, owner_id, task_id, dimension, score, evidence,
                 attempt_fingerprint, memory_status, created_at)
             VALUES ('e1', 'local_owner', 't1', 'depth', 70, '合成证据', 'fp', 'active',
                 '2026-11-26T00:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();

        let first = create_suggested(db.pool(), Some("2026-11-26"))
            .await
            .unwrap();
        assert!(
            first
                .steps
                .iter()
                .any(|step| step.title == "补一个高并发案例")
        );
        assert!(
            first
                .steps
                .iter()
                .any(|step| step.title == "优先补齐证据链")
        );
        let second = create_suggested(db.pool(), Some("2026-11-26"))
            .await
            .unwrap();
        assert_eq!(first.id, second.id);
        assert_eq!(first.steps.len(), second.steps.len());
    }
}
