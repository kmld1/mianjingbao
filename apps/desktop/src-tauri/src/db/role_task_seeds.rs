//! F29 内置岗位题库。
//!
//! 旧版 `role-task-seeds.ts` 的 18 道题逐字段迁移到 JSON 数据文件；每个资料库
//! 只初始化一次（`role_task_seed_state`）。用户删除内置题后不会再次自动恢复。

use serde::Deserialize;
use serde_json::json;
use sqlx::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::db::repo::OWNER_ID;
use crate::error::AppError;

const SEED_JSON: &str = include_str!("role_task_seeds.json");
pub const BUILTIN_SOURCE: &str = "builtin:role_task_seeds";

#[derive(Debug, Deserialize)]
struct SeedTask {
    role_key: String,
    task_type: String,
    title_zh: String,
    title_en: String,
    scenario_zh: String,
    scenario_en: String,
    business_goal_zh: String,
    business_goal_en: String,
    known_info_zh: String,
    known_info_en: String,
    constraints_zh: String,
    constraints_en: String,
    output_req_zh: String,
    output_req_en: String,
    follow_up_zh: String,
    follow_up_en: String,
    score_dimensions: Vec<String>,
    difficulty: String,
}

fn seed_tasks() -> Result<Vec<SeedTask>, AppError> {
    serde_json::from_str(SEED_JSON).map_err(|_| AppError::internal("内置岗位题库数据损坏。"))
}

fn detail_json(task: &SeedTask) -> String {
    json!({
        "titleZh": task.title_zh,
        "titleEn": task.title_en,
        "scenarioZh": task.scenario_zh,
        "scenarioEn": task.scenario_en,
        "businessGoalZh": task.business_goal_zh,
        "businessGoalEn": task.business_goal_en,
        "knownInfoZh": task.known_info_zh,
        "knownInfoEn": task.known_info_en,
        "constraintsZh": task.constraints_zh,
        "constraintsEn": task.constraints_en,
        "outputReqZh": task.output_req_zh,
        "outputReqEn": task.output_req_en,
        "followUpZh": task.follow_up_zh,
        "followUpEn": task.follow_up_en,
        "scoreDimensions": task.score_dimensions,
        "source": "seeded_practice",
        "credibility": "unverified",
    })
    .to_string()
}

/// 幂等初始化内置题库。标记与任务在同一事务写入；中途失败不会留下半初始化状态。
pub async fn ensure_seeded(pool: &SqlitePool) -> Result<(), AppError> {
    let seeded: Option<String> =
        sqlx::query_scalar("SELECT seeded_at FROM role_task_seed_state WHERE owner_id = ?1")
            .bind(OWNER_ID)
            .fetch_optional(pool)
            .await
            .map_err(map_sqlx)?;
    if seeded.is_some() {
        return Ok(());
    }
    let tasks = seed_tasks()?;
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let inserted = sqlx::query(
        "INSERT INTO role_task_seed_state(owner_id, seeded_at) VALUES (?1, ?2)
         ON CONFLICT(owner_id) DO NOTHING",
    )
    .bind(OWNER_ID)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if inserted == 0 {
        tx.commit().await.map_err(map_sqlx)?;
        return Ok(());
    }
    for (index, task) in tasks.iter().enumerate() {
        sqlx::query(
            "INSERT INTO role_task(id, owner_id, role_key, task_type, title, difficulty,
                 detail_json, legacy_source, created_at, updated_at, builtin)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, 1)
             ON CONFLICT(id) DO NOTHING",
        )
        .bind(format!("seed_role_task_{}", index + 1))
        .bind(OWNER_ID)
        .bind(&task.role_key)
        .bind(&task.task_type)
        .bind(&task.title_zh)
        .bind(&task.difficulty)
        .bind(detail_json(task))
        .bind(BUILTIN_SOURCE)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }
    tx.commit().await.map_err(map_sqlx)?;
    Ok(())
}
