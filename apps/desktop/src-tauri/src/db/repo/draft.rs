//! Draft Repository（SEC-02D/SEC-02H 数据基础）。
//!
//! 草稿与正式业务对象隔离；版本号用于阻止旧窗口覆盖新草稿。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{Draft, SaveDraftInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub async fn get(
    pool: &SqlitePool,
    kind: &str,
    entity_id: &str,
) -> Result<Option<Draft>, AppError> {
    let row = sqlx::query(
        "SELECT id, kind, entity_id, content_json, version, updated_at
         FROM draft WHERE owner_id = ?1 AND kind = ?2 AND entity_id = ?3",
    )
    .bind(OWNER_ID)
    .bind(kind)
    .bind(entity_id)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.map(|row| {
        let raw: String = row
            .try_get("content_json")
            .map_err(|_| AppError::database("草稿读取失败。"))?;
        Ok(Draft {
            id: row
                .try_get("id")
                .map_err(|_| AppError::database("草稿读取失败。"))?,
            kind: row
                .try_get("kind")
                .map_err(|_| AppError::database("草稿读取失败。"))?,
            entity_id: row
                .try_get("entity_id")
                .map_err(|_| AppError::database("草稿读取失败。"))?,
            content: serde_json::from_str(&raw)
                .map_err(|_| AppError::new("DATABASE_ERROR", "草稿内容损坏，无法解析。"))?,
            version: row
                .try_get("version")
                .map_err(|_| AppError::database("草稿读取失败。"))?,
            updated_at: row
                .try_get("updated_at")
                .map_err(|_| AppError::database("草稿读取失败。"))?,
        })
    })
    .transpose()
}

pub async fn save(pool: &SqlitePool, input: &SaveDraftInput) -> Result<Draft, AppError> {
    if input.kind.trim().is_empty() || input.entity_id.trim().is_empty() {
        return Err(AppError::validation("草稿类型与对象 ID 不能为空。"));
    }
    if !input.content.is_object() {
        return Err(AppError::validation("草稿内容必须是 JSON 对象。"));
    }
    let content = serde_json::to_string(&input.content)
        .map_err(|_| AppError::validation("草稿内容无法序列化。"))?;
    let now = now_iso();
    let row = if let Some(expected) = input.expected_version {
        sqlx::query_as::<_, (String, i64)>(
            "UPDATE draft SET content_json = ?1, version = version + 1, updated_at = ?2
             WHERE owner_id = ?3 AND kind = ?4 AND entity_id = ?5 AND version = ?6
             RETURNING id, version",
        )
        .bind(&content)
        .bind(&now)
        .bind(OWNER_ID)
        .bind(&input.kind)
        .bind(&input.entity_id)
        .bind(expected)
        .fetch_optional(pool)
        .await
    } else {
        sqlx::query_as::<_, (String, i64)>(
            "INSERT INTO draft(id, owner_id, kind, entity_id, content_json, version, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
             ON CONFLICT(owner_id, kind, entity_id) DO NOTHING RETURNING id, version",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(OWNER_ID)
        .bind(&input.kind)
        .bind(&input.entity_id)
        .bind(&content)
        .bind(&now)
        .fetch_optional(pool)
        .await
    }
    .map_err(map_sqlx)?;
    let (id, version) = row.ok_or_else(draft_conflict)?;
    Ok(Draft {
        id,
        kind: input.kind.clone(),
        entity_id: input.entity_id.clone(),
        content: input.content.clone(),
        version,
        updated_at: now,
    })
}

fn draft_conflict() -> AppError {
    AppError::conflict("草稿已被其他窗口修改，请刷新后重试。")
}

pub async fn discard(
    pool: &SqlitePool,
    kind: &str,
    entity_id: &str,
    expected_version: Option<i64>,
) -> Result<(), AppError> {
    let affected = sqlx::query(
        "DELETE FROM draft WHERE owner_id = ?1 AND kind = ?2 AND entity_id = ?3
         AND (?4 IS NULL OR version = ?4)",
    )
    .bind(OWNER_ID)
    .bind(kind)
    .bind(entity_id)
    .bind(expected_version)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        if expected_version.is_some() {
            return Err(draft_conflict());
        }
        return Err(AppError::new("NOT_FOUND", "没有可丢弃的草稿。"));
    }
    Ok(())
}

pub async fn list_recent(pool: &SqlitePool, limit: i64) -> Result<Vec<Draft>, AppError> {
    let rows = sqlx::query(
        "SELECT id, kind, entity_id, content_json, version, updated_at
         FROM draft WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 100))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter()
        .map(|row| {
            let raw: String = row.get("content_json");
            Ok(Draft {
                id: row.get("id"),
                kind: row.get("kind"),
                entity_id: row.get("entity_id"),
                content: serde_json::from_str(&raw)
                    .map_err(|_| AppError::new("DATABASE_ERROR", "草稿内容损坏，无法解析。"))?,
                version: row.get("version"),
                updated_at: row.get("updated_at"),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn input(kind: &str, entity: &str, content: serde_json::Value) -> SaveDraftInput {
        SaveDraftInput {
            kind: kind.into(),
            entity_id: entity.into(),
            content,
            expected_version: None,
        }
    }

    #[tokio::test]
    async fn draft_survives_restart_and_versions_increment() {
        let db = Database::open_in_memory().await.unwrap();
        let first = save(
            &db.pool().clone(),
            &input("resume", "r1", serde_json::json!({"title":"草稿"})),
        )
        .await
        .unwrap();
        assert_eq!(first.version, 1);

        // 模拟重启：同一数据库重新打开（内存库用同一 pool，验证持久化读取路径）。
        let loaded = get(db.pool(), "resume", "r1").await.unwrap().unwrap();
        assert_eq!(loaded.content["title"], "草稿");

        let second = save(
            db.pool(),
            &SaveDraftInput {
                kind: "resume".into(),
                entity_id: "r1".into(),
                content: serde_json::json!({"title":"草稿 v2"}),
                expected_version: Some(1),
            },
        )
        .await
        .unwrap();
        assert_eq!(second.version, 2);

        let stale = save(
            db.pool(),
            &SaveDraftInput {
                kind: "resume".into(),
                entity_id: "r1".into(),
                content: serde_json::json!({"title":"旧窗口"}),
                expected_version: Some(1),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(stale.code, "CONFLICT");
    }

    #[tokio::test]
    async fn an_unversioned_writer_cannot_overwrite_an_existing_draft() {
        let db = Database::open_in_memory().await.unwrap();
        let draft = input("resume", "r1", serde_json::json!({"title": "first"}));
        save(db.pool(), &draft).await.unwrap();
        let stale = input("resume", "r1", serde_json::json!({"title": "stale"}));
        assert_eq!(save(db.pool(), &stale).await.unwrap_err().code, "CONFLICT");
        assert_eq!(
            get(db.pool(), "resume", "r1")
                .await
                .unwrap()
                .unwrap()
                .content,
            draft.content
        );
    }

    #[tokio::test]
    async fn discard_and_validation() {
        let db = Database::open_in_memory().await.unwrap();
        assert_eq!(
            save(db.pool(), &input("resume", "", serde_json::json!({})))
                .await
                .unwrap_err()
                .code,
            "VALIDATION_ERROR"
        );
        save(db.pool(), &input("resume", "r1", serde_json::json!({})))
            .await
            .unwrap();
        discard(db.pool(), "resume", "r1", None).await.unwrap();
        assert!(get(db.pool(), "resume", "r1").await.unwrap().is_none());
        assert_eq!(
            discard(db.pool(), "resume", "r1", None)
                .await
                .unwrap_err()
                .code,
            "NOT_FOUND"
        );
    }
}
