//! PreparationCase Repository。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{CreateCaseInput, PreparationCase, UpdateCaseInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const COLUMNS: &str = "id, resume_id, jd_id, company, role, status, current_stage,
    latest_analysis_id, current_task_id, created_at, updated_at, deleted_at";

fn map_case(row: &sqlx::sqlite::SqliteRow) -> Result<PreparationCase, AppError> {
    Ok(PreparationCase {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        resume_id: super::opt_string(row, "resume_id"),
        jd_id: super::opt_string(row, "jd_id"),
        company: row
            .try_get("company")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        role: row
            .try_get("role")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        current_stage: row
            .try_get("current_stage")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        latest_analysis_id: row
            .try_get("latest_analysis_id")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        current_task_id: row
            .try_get("current_task_id")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("岗位准备数据读取失败。"))?,
        deleted_at: super::opt_string(row, "deleted_at"),
    })
}

pub async fn list(
    pool: &SqlitePool,
    include_deleted: bool,
    limit: i64,
) -> Result<Vec<PreparationCase>, AppError> {
    let sql = if include_deleted {
        format!(
            "SELECT {COLUMNS} FROM preparation_case WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT ?2"
        )
    } else {
        format!(
            "SELECT {COLUMNS} FROM preparation_case WHERE owner_id = ?1 AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT ?2"
        )
    };
    let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 500))
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    rows.iter().map(map_case).collect()
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<PreparationCase>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM preparation_case WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_case).transpose()
}

async fn validate_links(
    pool: &SqlitePool,
    resume_id: Option<&str>,
    jd_id: Option<&str>,
) -> Result<(), AppError> {
    if let Some(resume_id) = resume_id.filter(|value| !value.is_empty()) {
        let active: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM resume WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(resume_id)
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
        if active == 0 {
            return Err(AppError::validation("所选简历不存在或已被删除。"));
        }
    }
    if let Some(jd_id) = jd_id.filter(|value| !value.is_empty()) {
        let active: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM job_description WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(jd_id)
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
        if active == 0 {
            return Err(AppError::validation("所选 JD 不存在或已被删除。"));
        }
    }
    Ok(())
}

pub async fn create(
    pool: &SqlitePool,
    input: &CreateCaseInput,
) -> Result<PreparationCase, AppError> {
    if input.company.trim().is_empty() || input.role.trim().is_empty() {
        return Err(AppError::validation("公司与岗位名称不能为空。"));
    }
    validate_links(pool, input.resume_id.as_deref(), input.jd_id.as_deref()).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    sqlx::query(
        "INSERT INTO preparation_case(id, owner_id, resume_id, jd_id, company, role, status,
             current_stage, latest_analysis_id, current_task_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', 'analysis', '', '', ?7, ?7)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.resume_id.as_deref())
    .bind(input.jd_id.as_deref())
    .bind(input.company.trim())
    .bind(input.role.trim())
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("岗位准备写入后无法读取。"))
}

pub async fn set_latest_analysis(
    pool: &SqlitePool,
    case_id: &str,
    analysis_id: &str,
) -> Result<(), AppError> {
    let now = now_iso();
    sqlx::query(
        "UPDATE preparation_case SET latest_analysis_id = ?1, current_stage = 'analysis',
             updated_at = ?2 WHERE id = ?3 AND owner_id = ?4 AND deleted_at IS NULL",
    )
    .bind(analysis_id)
    .bind(&now)
    .bind(case_id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

fn validate_label(value: &str, label: &str) -> Result<(), AppError> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 40 {
        return Err(AppError::validation(format!(
            "{label}不能为空且不超过 40 个字符。"
        )));
    }
    Ok(())
}

pub async fn update(
    pool: &SqlitePool,
    input: &UpdateCaseInput,
) -> Result<PreparationCase, AppError> {
    if input.company.trim().is_empty() || input.role.trim().is_empty() {
        return Err(AppError::validation("公司与岗位名称不能为空。"));
    }
    validate_label(&input.status, "岗位状态")?;
    validate_label(&input.current_stage, "当前阶段")?;
    validate_links(pool, input.resume_id.as_deref(), input.jd_id.as_deref()).await?;
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE preparation_case
         SET resume_id = ?1, jd_id = ?2, company = ?3, role = ?4, status = ?5,
             current_stage = ?6, updated_at = ?7
         WHERE id = ?8 AND owner_id = ?9 AND deleted_at IS NULL
           AND (?10 IS NULL OR updated_at = ?10)",
    )
    .bind(input.resume_id.as_deref().filter(|value| !value.is_empty()))
    .bind(input.jd_id.as_deref().filter(|value| !value.is_empty()))
    .bind(input.company.trim())
    .bind(input.role.trim())
    .bind(input.status.trim())
    .bind(input.current_stage.trim())
    .bind(&now)
    .bind(&input.id)
    .bind(OWNER_ID)
    .bind(input.expected_updated_at.as_deref())
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        let existing = get(pool, &input.id).await?;
        return match existing {
            None => Err(AppError::new("NOT_FOUND", "岗位准备不存在或已删除。")),
            Some(case) if case.deleted_at.is_some() => {
                Err(AppError::new("NOT_FOUND", "岗位准备不存在或已删除。"))
            }
            Some(_) => Err(AppError::conflict(
                "岗位准备已被其他操作修改，请刷新后重试。",
            )),
        };
    }
    get(pool, &input.id)
        .await?
        .ok_or_else(|| AppError::internal("岗位准备更新后无法读取。"))
}

pub async fn restore(pool: &SqlitePool, id: &str) -> Result<PreparationCase, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE preparation_case SET deleted_at = NULL, updated_at = ?1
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
        return Err(AppError::new("NOT_FOUND", "岗位准备不存在或未删除。"));
    }
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("岗位准备恢复后无法读取。"))
}

pub async fn soft_delete(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE preparation_case SET deleted_at = ?1, updated_at = ?1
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
        return Err(AppError::new("NOT_FOUND", "岗位准备不存在或已删除。"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::{CreateJobDescriptionInput, CreateResumeInput};
    use crate::db::{Database, repo};

    #[tokio::test]
    async fn creates_case_with_valid_links_and_rejects_missing_resume() {
        let db = Database::open_in_memory().await.unwrap();
        let resume = repo::resume::create(
            db.pool(),
            &CreateResumeInput {
                title: "简历".into(),
                content: "内容".into(),
                is_default: true,
            },
        )
        .await
        .unwrap();
        let jd = repo::jd::create(
            db.pool(),
            &CreateJobDescriptionInput {
                company: "示例".into(),
                position: "工程师".into(),
                location: None,
                category: "backend".into(),
                content: "JD".into(),
            },
        )
        .await
        .unwrap();
        let case = create(
            db.pool(),
            &CreateCaseInput {
                resume_id: Some(resume.id.clone()),
                jd_id: Some(jd.id.clone()),
                company: "示例".into(),
                role: "工程师".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(case.resume_id, Some(resume.id));
        assert_eq!(case.current_stage, "analysis");
        assert_eq!(list(db.pool(), false, 10).await.unwrap().len(), 1);

        let err = create(
            db.pool(),
            &CreateCaseInput {
                resume_id: Some("missing".into()),
                jd_id: None,
                company: "A".into(),
                role: "B".into(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
    }

    #[tokio::test]
    async fn update_lifecycle_is_optimistic_and_restorable() {
        let db = Database::open_in_memory().await.unwrap();
        let case = create(
            db.pool(),
            &CreateCaseInput {
                resume_id: None,
                jd_id: None,
                company: "示例".into(),
                role: "工程师".into(),
            },
        )
        .await
        .unwrap();
        let updated = update(
            db.pool(),
            &UpdateCaseInput {
                id: case.id.clone(),
                resume_id: None,
                jd_id: None,
                company: "新公司".into(),
                role: "新岗位".into(),
                status: "paused".into(),
                current_stage: "interview".into(),
                expected_updated_at: Some(case.updated_at.clone()),
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.company, "新公司");
        assert_eq!(updated.status, "paused");
        assert_eq!(updated.current_stage, "interview");

        let stale = update(
            db.pool(),
            &UpdateCaseInput {
                id: case.id.clone(),
                resume_id: None,
                jd_id: None,
                company: "覆盖".into(),
                role: "覆盖".into(),
                status: "active".into(),
                current_stage: "analysis".into(),
                expected_updated_at: Some("2000-01-01T00:00:00.000+00:00".into()),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(stale.code, "CONFLICT");

        let missing_link = update(
            db.pool(),
            &UpdateCaseInput {
                id: case.id.clone(),
                resume_id: Some("missing".into()),
                jd_id: None,
                company: "A".into(),
                role: "B".into(),
                status: "active".into(),
                current_stage: "analysis".into(),
                expected_updated_at: None,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(missing_link.code, "VALIDATION_ERROR");

        soft_delete(db.pool(), &case.id).await.unwrap();
        assert_eq!(
            update(
                db.pool(),
                &UpdateCaseInput {
                    id: case.id.clone(),
                    resume_id: None,
                    jd_id: None,
                    company: "A".into(),
                    role: "B".into(),
                    status: "active".into(),
                    current_stage: "analysis".into(),
                    expected_updated_at: None,
                },
            )
            .await
            .unwrap_err()
            .code,
            "NOT_FOUND"
        );
        let restored = restore(db.pool(), &case.id).await.unwrap();
        assert!(restored.deleted_at.is_none());
        assert_eq!(restored.company, "新公司");
    }
}
