//! AppConfig Repository：非密钥配置。
//!
//! 密钥、令牌不得写入本表；Provider 密钥由 `providers::secrets` 的加密存储管理。

use serde_json::Value;
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

pub async fn get(pool: &SqlitePool, key: &str) -> Result<Option<Value>, AppError> {
    let row = sqlx::query("SELECT value FROM app_config WHERE key = ?1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(map_sqlx)?;
    row.map(|row| {
        let raw: String = row.get("value");
        serde_json::from_str(&raw)
            .map_err(|_| AppError::new("DATABASE_ERROR", "配置数据损坏，无法解析。"))
    })
    .transpose()
}

pub async fn set(
    pool: &SqlitePool,
    key: &str,
    value: &Value,
    category: &str,
) -> Result<(), AppError> {
    if key.trim().is_empty() {
        return Err(AppError::validation("配置键不能为空。"));
    }
    let raw =
        serde_json::to_string(value).map_err(|_| AppError::validation("配置值无法序列化。"))?;
    sqlx::query(
        "INSERT INTO app_config(key, value, category, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, category = excluded.category,
             updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(raw)
    .bind(category)
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

pub async fn delete(pool: &SqlitePool, key: &str) -> Result<(), AppError> {
    sqlx::query("DELETE FROM app_config WHERE key = ?1")
        .bind(key)
        .execute(pool)
        .await
        .map_err(map_sqlx)?;
    Ok(())
}

pub async fn list_by_category(
    pool: &SqlitePool,
    category: &str,
) -> Result<Vec<(String, Value)>, AppError> {
    let rows = sqlx::query("SELECT key, value FROM app_config WHERE category = ?1 ORDER BY key")
        .bind(category)
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    rows.iter()
        .map(|row| {
            let raw: String = row.get("value");
            Ok((
                row.get("key"),
                serde_json::from_str(&raw)
                    .map_err(|_| AppError::new("DATABASE_ERROR", "配置数据损坏，无法解析。"))?,
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn upsert_and_read_json_config() {
        let db = Database::open_in_memory().await.unwrap();
        assert!(get(db.pool(), "ai.mode").await.unwrap().is_none());
        set(db.pool(), "ai.mode", &serde_json::json!("local_only"), "ai")
            .await
            .unwrap();
        assert_eq!(
            get(db.pool(), "ai.mode").await.unwrap().unwrap(),
            serde_json::json!("local_only")
        );
        set(db.pool(), "ai.mode", &serde_json::json!("hybrid"), "ai")
            .await
            .unwrap();
        assert_eq!(
            get(db.pool(), "ai.mode").await.unwrap().unwrap(),
            serde_json::json!("hybrid")
        );
        let entries = list_by_category(db.pool(), "ai").await.unwrap();
        assert_eq!(entries.len(), 1);
        delete(db.pool(), "ai.mode").await.unwrap();
        assert!(get(db.pool(), "ai.mode").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn rejects_empty_key() {
        let db = Database::open_in_memory().await.unwrap();
        let err = set(db.pool(), " ", &serde_json::json!(1), "ai")
            .await
            .unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
    }
}
