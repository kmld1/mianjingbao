//! JobDescription Repository。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{
    CreateJobDescriptionInput, JobDescription, JobDescriptionSummary, UpdateJobDescriptionInput,
};
use crate::db::now_iso;
use crate::error::AppError;

use super::{OWNER_ID, excerpt};

const COLUMNS: &str =
    "id, company, position, location, category, content, created_at, updated_at, deleted_at";

fn map_jd(row: &sqlx::sqlite::SqliteRow) -> Result<JobDescription, AppError> {
    Ok(JobDescription {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        company: row
            .try_get("company")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        position: row
            .try_get("position")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        location: super::opt_string(row, "location"),
        category: row
            .try_get("category")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        content: row
            .try_get("content")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("JD 数据读取失败。"))?,
        deleted_at: super::opt_string(row, "deleted_at"),
    })
}

pub async fn list(
    pool: &SqlitePool,
    include_deleted: bool,
    limit: i64,
) -> Result<Vec<JobDescriptionSummary>, AppError> {
    let sql = if include_deleted {
        "SELECT id, company, position, location, category, updated_at, deleted_at,
                substr(content, 1, 280) AS excerpt
         FROM job_description WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT ?2"
    } else {
        "SELECT id, company, position, location, category, updated_at, deleted_at,
                substr(content, 1, 280) AS excerpt
         FROM job_description WHERE owner_id = ?1 AND deleted_at IS NULL
         ORDER BY updated_at DESC LIMIT ?2"
    };
    let rows = sqlx::query(sql)
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| JobDescriptionSummary {
            id: row.get("id"),
            company: row.get("company"),
            position: row.get("position"),
            location: row.get("location"),
            category: row.get("category"),
            updated_at: row.get("updated_at"),
            deleted_at: row.get("deleted_at"),
            excerpt: excerpt(&row.get::<String, _>("excerpt"), 160),
        })
        .collect())
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<JobDescription>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM job_description WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_jd).transpose()
}

pub async fn create(
    pool: &SqlitePool,
    input: &CreateJobDescriptionInput,
) -> Result<JobDescription, AppError> {
    if input.company.trim().is_empty() || input.position.trim().is_empty() {
        return Err(AppError::validation("公司与岗位名称不能为空。"));
    }
    if input.content.trim().is_empty() {
        return Err(AppError::validation("JD 内容不能为空。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO job_description(id, owner_id, company, position, location, category, content, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.company.trim())
    .bind(input.position.trim())
    .bind(input.location.as_deref().map(str::trim).filter(|v| !v.is_empty()))
    .bind(input.category.trim())
    .bind(&input.content)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("JD 写入后无法读取。"))
}

pub async fn update(
    pool: &SqlitePool,
    input: &UpdateJobDescriptionInput,
) -> Result<JobDescription, AppError> {
    if input.company.trim().is_empty() || input.position.trim().is_empty() {
        return Err(AppError::validation("公司与岗位名称不能为空。"));
    }
    if input.content.trim().is_empty() {
        return Err(AppError::validation("JD 内容不能为空。"));
    }
    let now = crate::db::next_revision(input.expected_updated_at.as_deref());
    let affected = sqlx::query(
        "UPDATE job_description
         SET company = ?1, position = ?2, location = ?3, category = ?4, content = ?5, updated_at = ?6
         WHERE id = ?7 AND owner_id = ?8 AND deleted_at IS NULL
           AND (?9 IS NULL OR updated_at = ?9)",
    )
    .bind(input.company.trim())
    .bind(input.position.trim())
    .bind(input.location.as_deref().map(str::trim).filter(|v| !v.is_empty()))
    .bind(input.category.trim())
    .bind(&input.content)
    .bind(&now)
    .bind(&input.id)
    .bind(OWNER_ID)
    .bind(input.expected_updated_at.as_deref())
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM job_description WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(&input.id)
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
        return Err(if exists == 0 {
            AppError::new("NOT_FOUND", "JD 不存在或已被删除。")
        } else {
            AppError::conflict("JD 已被其他窗口修改，请刷新后重试。")
        });
    }
    get(pool, &input.id)
        .await?
        .ok_or_else(|| AppError::internal("JD 更新后无法读取。"))
}

pub async fn soft_delete(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE job_description SET deleted_at = ?1, updated_at = ?1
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
        return Err(AppError::new("NOT_FOUND", "JD 不存在或已删除。"));
    }
    Ok(())
}

pub async fn restore(pool: &SqlitePool, id: &str) -> Result<JobDescription, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE job_description SET deleted_at = NULL, updated_at = ?1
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
        return Err(AppError::new("NOT_FOUND", "没有可恢复的已删除 JD。"));
    }
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("JD 恢复后无法读取。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn input(company: &str, position: &str, content: &str) -> CreateJobDescriptionInput {
        CreateJobDescriptionInput {
            company: company.into(),
            position: position.into(),
            location: Some("上海".into()),
            category: "backend".into(),
            content: content.into(),
        }
    }

    #[tokio::test]
    async fn crud_and_search_fields() {
        let db = Database::open_in_memory().await.unwrap();
        let jd = create(
            db.pool(),
            &input(
                "示例科技",
                "后端工程师",
                "负责订单系统与库存服务，要求 Rust 经验。",
            ),
        )
        .await
        .unwrap();
        assert_eq!(jd.company, "示例科技");
        let listed = list(db.pool(), false, 10).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].excerpt.contains("订单系统"));

        let updated = update(
            db.pool(),
            &UpdateJobDescriptionInput {
                id: jd.id.clone(),
                company: "示例科技".into(),
                position: "高级后端工程师".into(),
                location: None,
                category: "backend".into(),
                content: "更新后的 JD 内容".into(),
                expected_updated_at: Some(jd.updated_at.clone()),
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.position, "高级后端工程师");
        assert!(updated.location.is_none());

        soft_delete(db.pool(), &jd.id).await.unwrap();
        assert!(
            get(db.pool(), &jd.id)
                .await
                .unwrap()
                .unwrap()
                .deleted_at
                .is_some()
        );
        assert!(
            restore(db.pool(), &jd.id)
                .await
                .unwrap()
                .deleted_at
                .is_none()
        );
    }

    #[tokio::test]
    async fn stale_update_is_rejected() {
        let db = Database::open_in_memory().await.unwrap();
        let jd = create(db.pool(), &input("A", "B", "C")).await.unwrap();
        let err = update(
            db.pool(),
            &UpdateJobDescriptionInput {
                id: jd.id,
                company: "A".into(),
                position: "B".into(),
                location: None,
                category: "general".into(),
                content: "D".into(),
                expected_updated_at: Some("2000-01-01T00:00:00.000+00:00".into()),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "CONFLICT");
    }
}
