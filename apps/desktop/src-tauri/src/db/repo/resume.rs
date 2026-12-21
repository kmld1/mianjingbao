//! Resume Repository。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{CreateResumeInput, Resume, ResumeSummary, UpdateResumeInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::{OWNER_ID, excerpt};

const COLUMNS: &str = "id, title, content, is_default, created_at, updated_at, deleted_at";

fn map_resume(row: &sqlx::sqlite::SqliteRow) -> Result<Resume, AppError> {
    Ok(Resume {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("简历数据读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("简历数据读取失败。"))?,
        content: row
            .try_get("content")
            .map_err(|_| AppError::database("简历数据读取失败。"))?,
        is_default: super::to_bool(row.try_get("is_default").unwrap_or(0)),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("简历数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("简历数据读取失败。"))?,
        deleted_at: super::opt_string(row, "deleted_at"),
    })
}

pub async fn list(
    pool: &SqlitePool,
    include_deleted: bool,
    limit: i64,
) -> Result<Vec<ResumeSummary>, AppError> {
    let sql = if include_deleted {
        "SELECT id, title, is_default, updated_at, deleted_at, substr(content, 1, 280) AS excerpt
         FROM resume WHERE owner_id = ?1 ORDER BY is_default DESC, updated_at DESC LIMIT ?2"
    } else {
        "SELECT id, title, is_default, updated_at, deleted_at, substr(content, 1, 280) AS excerpt
         FROM resume WHERE owner_id = ?1 AND deleted_at IS NULL
         ORDER BY is_default DESC, updated_at DESC LIMIT ?2"
    };
    let rows = sqlx::query(sql)
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| ResumeSummary {
            id: row.get("id"),
            title: row.get("title"),
            is_default: super::to_bool(row.get::<i64, _>("is_default")),
            updated_at: row.get("updated_at"),
            deleted_at: row.get("deleted_at"),
            excerpt: excerpt(&row.get::<String, _>("excerpt"), 160),
        })
        .collect())
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<Resume>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM resume WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_resume).transpose()
}

pub async fn create(pool: &SqlitePool, input: &CreateResumeInput) -> Result<Resume, AppError> {
    if input.title.trim().is_empty() {
        return Err(AppError::validation("简历标题不能为空。"));
    }
    if input.content.trim().is_empty() {
        return Err(AppError::validation("简历内容不能为空。"));
    }
    let now = now_iso();
    let id = uuid::Uuid::new_v4().to_string();
    let mut tx = pool.begin().await.map_err(map_sqlx)?;
    if input.is_default {
        sqlx::query("UPDATE resume SET is_default = 0 WHERE owner_id = ?1")
            .bind(OWNER_ID)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    }
    sqlx::query(
        "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.title.trim())
    .bind(&input.content)
    .bind(i64::from(input.is_default))
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("简历写入后无法读取。"))
}

pub async fn update(pool: &SqlitePool, input: &UpdateResumeInput) -> Result<Resume, AppError> {
    if input.title.trim().is_empty() || input.content.trim().is_empty() {
        return Err(AppError::validation("简历标题与内容不能为空。"));
    }
    let now = crate::db::next_revision(input.expected_updated_at.as_deref());
    let mut tx = pool.begin().await.map_err(map_sqlx)?;
    if input.is_default {
        sqlx::query("UPDATE resume SET is_default = 0 WHERE owner_id = ?1 AND id <> ?2")
            .bind(OWNER_ID)
            .bind(&input.id)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    }
    let affected = sqlx::query(
        "UPDATE resume SET title = ?1, content = ?2, is_default = ?3, updated_at = ?4
         WHERE id = ?5 AND owner_id = ?6 AND deleted_at IS NULL
           AND (?7 IS NULL OR updated_at = ?7)",
    )
    .bind(input.title.trim())
    .bind(&input.content)
    .bind(i64::from(input.is_default))
    .bind(&now)
    .bind(&input.id)
    .bind(OWNER_ID)
    .bind(input.expected_updated_at.as_deref())
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM resume WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(&input.id)
        .bind(OWNER_ID)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        return Err(if exists == 0 {
            AppError::new("NOT_FOUND", "简历不存在或已被删除。")
        } else {
            AppError::conflict("简历已被其他窗口修改，请刷新后重试。")
        });
    }
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &input.id)
        .await?
        .ok_or_else(|| AppError::internal("简历更新后无法读取。"))
}

pub async fn soft_delete(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE resume SET deleted_at = ?1, is_default = 0, updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND deleted_at IS NULL",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "简历不存在或已删除。"));
    }
    Ok(())
}

pub async fn restore(pool: &SqlitePool, id: &str) -> Result<Resume, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE resume SET deleted_at = NULL, updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND deleted_at IS NOT NULL",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "没有可恢复的已删除简历。"));
    }
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("简历恢复后无法读取。"))
}

pub async fn set_default(pool: &SqlitePool, id: &str) -> Result<Resume, AppError> {
    let now = now_iso();
    let mut tx = pool.begin().await.map_err(map_sqlx)?;
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM resume WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_one(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    if active == 0 {
        return Err(AppError::new("NOT_FOUND", "简历不存在或已删除。"));
    }
    sqlx::query("UPDATE resume SET is_default = 0 WHERE owner_id = ?1")
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    sqlx::query(
        "UPDATE resume SET is_default = 1, updated_at = ?1 WHERE id = ?2 AND owner_id = ?3",
    )
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("默认简历更新后无法读取。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn input(title: &str, content: &str, is_default: bool) -> CreateResumeInput {
        CreateResumeInput {
            title: title.into(),
            content: content.into(),
            is_default,
        }
    }

    #[tokio::test]
    async fn crud_roundtrip_and_soft_delete_restore() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(
            db.pool(),
            &input("后端简历", "负责订单系统。项目：库存重构。", true),
        )
        .await
        .unwrap();
        assert!(created.is_default);

        let listed = list(db.pool(), false, 50).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, "后端简历");
        assert!(listed[0].excerpt.contains("库存重构"));

        soft_delete(db.pool(), &created.id).await.unwrap();
        assert!(
            get(db.pool(), &created.id)
                .await
                .unwrap()
                .unwrap()
                .deleted_at
                .is_some()
        );
        assert!(list(db.pool(), false, 50).await.unwrap().is_empty());
        assert_eq!(list(db.pool(), true, 50).await.unwrap().len(), 1);

        let restored = restore(db.pool(), &created.id).await.unwrap();
        assert!(restored.deleted_at.is_none());
    }

    #[tokio::test]
    async fn only_one_default_resume() {
        let db = Database::open_in_memory().await.unwrap();
        let first = create(db.pool(), &input("A", "内容 A", true))
            .await
            .unwrap();
        let second = create(db.pool(), &input("B", "内容 B", true))
            .await
            .unwrap();
        let first = get(db.pool(), &first.id).await.unwrap().unwrap();
        let second = get(db.pool(), &second.id).await.unwrap().unwrap();
        assert!(!first.is_default);
        assert!(second.is_default);
        set_default(db.pool(), &first.id).await.unwrap();
        let first = get(db.pool(), &first.id).await.unwrap().unwrap();
        let second = get(db.pool(), &second.id).await.unwrap().unwrap();
        assert!(first.is_default);
        assert!(!second.is_default);
    }

    #[tokio::test]
    async fn optimistic_concurrency_rejects_stale_update() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(db.pool(), &input("A", "内容", false)).await.unwrap();
        let stale = created.updated_at.clone();
        let first = update(
            db.pool(),
            &UpdateResumeInput {
                id: created.id.clone(),
                title: "A1".into(),
                content: "更新一".into(),
                is_default: false,
                expected_updated_at: Some(stale.clone()),
            },
        )
        .await
        .unwrap();
        assert_eq!(first.title, "A1");
        let stale_err = update(
            db.pool(),
            &UpdateResumeInput {
                id: created.id,
                title: "A2".into(),
                content: "更新二".into(),
                is_default: false,
                expected_updated_at: Some(stale),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(stale_err.code, "CONFLICT");
    }

    #[tokio::test]
    async fn validation_rejects_empty_fields() {
        let db = Database::open_in_memory().await.unwrap();
        let err = create(db.pool(), &input("  ", "内容", false))
            .await
            .unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
    }
}
