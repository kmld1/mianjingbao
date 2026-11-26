//! HistoryRecord Repository（练习复盘索引）。

use serde_json::Value;
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::HistoryRecord;
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub struct NewHistory {
    pub record_type: String,
    pub title: String,
    pub summary: String,
    pub score: u8,
    pub detail: Value,
    pub analysis_id: Option<String>,
}

fn map_history(row: &sqlx::sqlite::SqliteRow) -> Result<HistoryRecord, AppError> {
    let raw: String = row
        .try_get("detail_json")
        .map_err(|_| AppError::database("历史记录读取失败。"))?;
    Ok(HistoryRecord {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("历史记录读取失败。"))?,
        record_type: row
            .try_get("type")
            .map_err(|_| AppError::database("历史记录读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("历史记录读取失败。"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| AppError::database("历史记录读取失败。"))?,
        score: row
            .try_get::<i64, _>("score")
            .map_err(|_| AppError::database("历史记录读取失败。"))? as u8,
        detail: serde_json::from_str(&raw)
            .map_err(|_| AppError::new("DATABASE_ERROR", "历史记录详情损坏。"))?,
        analysis_id: super::opt_string(row, "analysis_id"),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("历史记录读取失败。"))?,
    })
}

pub async fn list(
    pool: &SqlitePool,
    record_type: Option<&str>,
    limit: i64,
) -> Result<Vec<HistoryRecord>, AppError> {
    let rows = if let Some(record_type) = record_type {
        sqlx::query(
            "SELECT id, type, title, summary, score, detail_json, analysis_id, created_at
             FROM history_record WHERE owner_id = ?1 AND type = ?2
             ORDER BY created_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(record_type)
        .bind(limit.clamp(1, 1000))
        .fetch_all(pool)
        .await
    } else {
        sqlx::query(
            "SELECT id, type, title, summary, score, detail_json, analysis_id, created_at
             FROM history_record WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        )
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 1000))
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    rows.iter().map(map_history).collect()
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<HistoryRecord>, AppError> {
    let row = sqlx::query(
        "SELECT id, type, title, summary, score, detail_json, analysis_id, created_at
         FROM history_record WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_history).transpose()
}

pub async fn create(pool: &SqlitePool, input: NewHistory) -> Result<HistoryRecord, AppError> {
    if input.title.trim().is_empty() {
        return Err(AppError::validation("历史记录标题不能为空。"));
    }
    if input.score > 100 {
        return Err(AppError::validation("历史记录分数必须在 0–100 之间。"));
    }
    if input.record_type.trim().is_empty() {
        return Err(AppError::validation("历史记录类型不能为空。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let detail = serde_json::to_string(&input.detail)
        .map_err(|_| AppError::internal("历史记录详情序列化失败。"))?;
    sqlx::query(
        "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json, analysis_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.record_type.trim())
    .bind(input.title.trim())
    .bind(&input.summary)
    .bind(i64::from(input.score))
    .bind(detail)
    .bind(input.analysis_id.as_deref())
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("历史记录写入后无法读取。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn creates_and_filters_history() {
        let db = Database::open_in_memory().await.unwrap();
        create(
            db.pool(),
            NewHistory {
                record_type: "interview".into(),
                title: "模拟面试复盘".into(),
                summary: "表达清晰，深度不足".into(),
                score: 72,
                detail: serde_json::json!({ "sessionId": "s1" }),
                analysis_id: None,
            },
        )
        .await
        .unwrap();
        create(
            db.pool(),
            NewHistory {
                record_type: "training".into(),
                title: "训练复测".into(),
                summary: "分数提升".into(),
                score: 80,
                detail: serde_json::json!({ "taskId": "t1" }),
                analysis_id: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(list(db.pool(), None, 10).await.unwrap().len(), 2);
        let interviews = list(db.pool(), Some("interview"), 10).await.unwrap();
        assert_eq!(interviews.len(), 1);
        assert_eq!(interviews[0].score, 72);
        assert_eq!(interviews[0].detail["sessionId"], "s1");
    }
}
