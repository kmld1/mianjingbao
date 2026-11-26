//! F37 事件日志：只读查看与显式导出。
//!
//! 事件日志保存在本地 SQLite；导出由用户指定绝对路径，拒绝符号链接、
//! 相对路径与已存在目标，写入后返回 SHA-256 供核对。

use std::path::Path;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::{map_sqlx, now_iso};
use crate::durability;
use crate::error::AppError;

use super::{OWNER_ID, escape_like};

const MAX_EXPORT: i64 = 10_000;
const MAX_SEARCH: usize = 200;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogFilter {
    #[serde(default)]
    pub event: Option<String>,
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogEntry {
    pub id: String,
    pub event: String,
    pub meta: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogExport {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
    pub count: i64,
}

fn date(value: &Option<String>, field: &str) -> Result<Option<String>, AppError> {
    let Some(raw) = value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return Ok(None);
    };
    NaiveDate::parse_from_str(raw, "%Y-%m-%d")
        .map_err(|_| AppError::validation(format!("{field} 日期格式必须为 YYYY-MM-DD。")))?;
    Ok(Some(raw.to_string()))
}

fn map_entry(row: &sqlx::sqlite::SqliteRow) -> Result<EventLogEntry, AppError> {
    let meta_json: String = row
        .try_get("meta_json")
        .map_err(|_| AppError::database("事件日志读取失败。"))?;
    Ok(EventLogEntry {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("事件日志读取失败。"))?,
        event: row
            .try_get("event")
            .map_err(|_| AppError::database("事件日志读取失败。"))?,
        meta: serde_json::from_str(&meta_json)
            .map_err(|_| AppError::database("事件日志元数据损坏。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("事件日志读取失败。"))?,
    })
}

async fn query_entries(
    pool: &SqlitePool,
    filter: &EventLogFilter,
    limit: i64,
) -> Result<Vec<EventLogEntry>, AppError> {
    let from = date(&filter.from, "开始")?;
    let to = date(&filter.to, "结束")?;
    let search = filter
        .search
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    if search.is_some_and(|text| text.chars().count() > MAX_SEARCH) {
        return Err(AppError::validation("事件日志搜索词过长。"));
    }
    let event = filter
        .event
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    if event.is_some_and(|text| text.chars().count() > MAX_SEARCH) {
        return Err(AppError::validation("事件名称过长。"));
    }
    let pattern = search.map(|text| format!("%{}%", escape_like(text)));
    let event_pattern = event.map(|text| format!("{}%", escape_like(text)));
    let rows = sqlx::query(
        "SELECT id, event, meta_json, created_at FROM event_log
         WHERE owner_id = ?1
           AND (?2 IS NULL OR event LIKE ?2 ESCAPE '\\')
           AND (?3 IS NULL OR event LIKE ?3 ESCAPE '\\' OR meta_json LIKE ?3 ESCAPE '\\')
           AND (?4 IS NULL OR created_at >= ?4)
           AND (?5 IS NULL OR created_at < ?5 || 'T99')
         ORDER BY created_at DESC LIMIT ?6",
    )
    .bind(OWNER_ID)
    .bind(event_pattern)
    .bind(pattern)
    .bind(from)
    .bind(to)
    .bind(limit.clamp(1, 500))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_entry).collect()
}

pub async fn list(
    pool: &SqlitePool,
    filter: &EventLogFilter,
) -> Result<Vec<EventLogEntry>, AppError> {
    query_entries(pool, filter, filter.limit.unwrap_or(100)).await
}

pub async fn export(
    pool: &SqlitePool,
    filter: &EventLogFilter,
    destination: &str,
) -> Result<EventLogExport, AppError> {
    let destination = destination.trim();
    if destination.is_empty() {
        return Err(AppError::validation("导出路径不能为空。"));
    }
    let path = Path::new(destination);
    if !path.is_absolute() {
        return Err(AppError::validation("导出路径必须是绝对路径。"));
    }
    crate::backup::ordinary_path(path)?;
    let parent = path
        .parent()
        .ok_or_else(|| AppError::validation("导出路径无效。"))?;
    if !parent.is_dir() {
        return Err(AppError::validation("导出目录不存在。"));
    }
    if path.try_exists()? {
        return Err(AppError::new(
            "EXPORT_TARGET_EXISTS",
            "导出目标已存在，请选择新的文件名。",
        ));
    }
    let entries = query_entries(pool, filter, MAX_EXPORT).await?;
    let payload = json!({
        "format": "mianjingbao-event-log",
        "version": 1,
        "exportedAt": now_iso(),
        "count": entries.len(),
        "events": entries,
    });
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|_| AppError::internal("事件日志序列化失败。"))?;
    durability::atomic_write(path, &bytes)?;
    let sha256 = hex::encode(Sha256::digest(&bytes));
    Ok(EventLogExport {
        path: path.to_string_lossy().to_string(),
        bytes: bytes.len() as u64,
        sha256,
        count: entries.len() as i64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    async fn seed(db: &Database) {
        sqlx::query(
            "INSERT INTO event_log(id, owner_id, event, meta_json, created_at)
             VALUES ('e1', 'local_owner', 'feedback.submitted', '{\"feedbackId\":\"f1\"}',
                 '2026-11-26T08:00:00Z'),
                    ('e2', 'local_owner', 'library.switched', '{\"to\":\"lib-b\"}',
                 '2026-11-27T08:00:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn lists_filters_and_exports_event_log() {
        let db = Database::open_in_memory().await.unwrap();
        seed(&db).await;
        assert_eq!(
            list(db.pool(), &EventLogFilter::default())
                .await
                .unwrap()
                .len(),
            2
        );
        let filtered = EventLogFilter {
            event: Some("feedback.".into()),
            ..Default::default()
        };
        assert_eq!(list(db.pool(), &filtered).await.unwrap().len(), 1);
        let search = EventLogFilter {
            search: Some("lib-b".into()),
            ..Default::default()
        };
        assert_eq!(list(db.pool(), &search).await.unwrap().len(), 1);
        assert_eq!(
            list(
                db.pool(),
                &EventLogFilter {
                    from: Some("2026-13-01".into()),
                    ..Default::default()
                }
            )
            .await
            .unwrap_err()
            .code,
            "VALIDATION_ERROR"
        );

        let dir = std::env::temp_dir().join(format!("mjb-event-log-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("events.json");
        let outcome = export(
            db.pool(),
            &EventLogFilter::default(),
            target.to_str().unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(outcome.count, 2);
        assert!(target.is_file());
        let parsed: Value = serde_json::from_slice(&std::fs::read(&target).unwrap()).unwrap();
        assert_eq!(parsed["format"], "mianjingbao-event-log");
        assert_eq!(parsed["events"].as_array().unwrap().len(), 2);
        assert_eq!(
            export(
                db.pool(),
                &EventLogFilter::default(),
                target.to_str().unwrap()
            )
            .await
            .unwrap_err()
            .code,
            "EXPORT_TARGET_EXISTS"
        );
        assert_eq!(
            export(db.pool(), &EventLogFilter::default(), "relative.json")
                .await
                .unwrap_err()
                .code,
            "VALIDATION_ERROR"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
