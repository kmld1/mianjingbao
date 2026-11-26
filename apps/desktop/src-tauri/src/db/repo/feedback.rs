//! F37 本地反馈与事件日志。
//!
//! 反馈只保存在本地 SQLite；提交时同时写入 `event_log`，沿用旧版事件日志语义，
//! 不联网、不上传。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{FeedbackRecord, SubmitFeedbackInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const MAX_COMMENT: usize = 2000;
const MAX_SOURCE: usize = 64;

fn map_feedback(row: &sqlx::sqlite::SqliteRow) -> Result<FeedbackRecord, AppError> {
    Ok(FeedbackRecord {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
        understood: row.try_get::<i64, _>("understood").unwrap_or(0) != 0,
        useful: row.try_get::<i64, _>("useful").unwrap_or(0) != 0,
        comment: row
            .try_get("comment")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
        severity: row
            .try_get("severity")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
        source_page: row
            .try_get("source_page")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("反馈记录读取失败。"))?,
    })
}

pub async fn submit(
    pool: &SqlitePool,
    input: &SubmitFeedbackInput,
) -> Result<FeedbackRecord, AppError> {
    let comment = input.comment.trim();
    if comment.chars().count() > MAX_COMMENT {
        return Err(AppError::validation("反馈内容不能超过 2000 个字符。"));
    }
    let source = input.source_page.trim();
    if source.chars().count() > MAX_SOURCE {
        return Err(AppError::validation("反馈来源无效。"));
    }
    let id = input
        .submission_id
        .unwrap_or_else(uuid::Uuid::new_v4)
        .to_string();
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let inserted = sqlx::query(
        "INSERT INTO feedback_record(id, owner_id, understood, useful, comment, status, severity,
             source_page, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'open', 'medium', ?6, ?7)
         ON CONFLICT(id) DO NOTHING",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(i64::from(input.understood))
    .bind(i64::from(input.useful))
    .bind(comment)
    .bind(source)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected()
        != 0;
    if inserted {
        sqlx::query(
            "INSERT INTO event_log(id, owner_id, event, meta_json, created_at)
         VALUES (?1, ?2, 'feedback.submitted', ?3, ?4)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(OWNER_ID)
        .bind(
            serde_json::json!({
                "feedbackId": id,
                "understood": input.understood,
                "useful": input.useful,
                "sourcePage": source
            })
            .to_string(),
        )
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }
    tx.commit().await.map_err(map_sqlx)?;
    let saved = get(pool, &id)
        .await?
        .ok_or_else(|| AppError::conflict("反馈提交标识已被占用。"))?;
    if saved.understood != input.understood
        || saved.useful != input.useful
        || saved.comment != comment
        || saved.source_page != source
    {
        return Err(AppError::conflict("反馈提交标识已存在且内容不同。"));
    }
    Ok(saved)
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<FeedbackRecord>, AppError> {
    let row = sqlx::query(
        "SELECT id, understood, useful, comment, status, severity, source_page, created_at
         FROM feedback_record WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_feedback).transpose()
}

pub async fn list(pool: &SqlitePool, limit: i64) -> Result<Vec<FeedbackRecord>, AppError> {
    let rows = sqlx::query(
        "SELECT id, understood, useful, comment, status, severity, source_page, created_at
         FROM feedback_record WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_feedback).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn feedback_is_local_and_writes_an_event_log_entry() {
        let db = Database::open_in_memory().await.unwrap();
        let input = SubmitFeedbackInput {
            submission_id: Some(uuid::Uuid::new_v4()),
            understood: true,
            useful: false,
            comment: "  合成反馈  ".into(),
            source_page: "settings".into(),
        };
        let saved = submit(db.pool(), &input).await.unwrap();
        assert_eq!(submit(db.pool(), &input).await.unwrap().id, saved.id);
        let changed = SubmitFeedbackInput {
            understood: false,
            ..input
        };
        assert_eq!(
            submit(db.pool(), &changed).await.unwrap_err().code,
            "CONFLICT"
        );
        assert_eq!(saved.comment, "合成反馈");
        assert!(saved.understood);
        assert!(!saved.useful);
        assert_eq!(saved.status, "open");
        assert_eq!(list(db.pool(), 10).await.unwrap().len(), 1);
        let event: (String, String) =
            sqlx::query_as("SELECT event, meta_json FROM event_log LIMIT 1")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(event.0, "feedback.submitted");
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM event_log")
                .fetch_one(db.pool())
                .await
                .unwrap(),
            1
        );
        assert!(event.1.contains(&saved.id));
        assert!(!event.1.contains("合成反馈"), "事件日志不复制反馈正文");

        let too_long = "x".repeat(MAX_COMMENT + 1);
        assert_eq!(
            submit(
                db.pool(),
                &SubmitFeedbackInput {
                    submission_id: None,
                    understood: false,
                    useful: false,
                    comment: too_long,
                    source_page: "settings".into(),
                },
            )
            .await
            .unwrap_err()
            .code,
            "VALIDATION_ERROR"
        );
    }
}
