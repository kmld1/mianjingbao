//! F33 岗位差距与 JD 拆解持久化。
//!
//! 结果全部带来源与 Prompt 溯源；`gapScore` / `sprintReadiness` 是 AI 参考估计，
//! 不作为正式成绩，也不进入成长趋势。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoleGapRecord {
    pub id: String,
    pub resume_id: String,
    pub jd_id: String,
    pub resume_sha256: String,
    pub jd_sha256: String,
    pub result: Value,
    pub source_type: String,
    pub confidence: String,
    pub last_verified_at: Option<String>,
    pub provider_id: String,
    pub model_id: String,
    pub prompt_version: String,
    pub request_id: String,
    #[serde(default)]
    pub source_status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JdBreakdownRecord {
    pub id: String,
    pub jd_id: String,
    pub jd_sha256: String,
    pub jd_excerpt: String,
    pub result: Value,
    pub source_type: String,
    pub confidence: String,
    pub last_verified_at: Option<String>,
    pub provider_id: String,
    pub model_id: String,
    pub prompt_version: String,
    pub request_id: String,
    #[serde(default)]
    pub source_status: String,
    pub created_at: String,
}

pub struct NewRoleGap<'a> {
    pub resume_id: &'a str,
    pub jd_id: &'a str,
    pub resume_sha256: &'a str,
    pub jd_sha256: &'a str,
    pub result: &'a Value,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub prompt_version: &'a str,
    pub prompt_sha256: &'a str,
    pub request_id: &'a str,
}

pub struct NewJdBreakdown<'a> {
    pub jd_id: &'a str,
    pub jd_sha256: &'a str,
    pub jd_excerpt: &'a str,
    pub result: &'a Value,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub prompt_version: &'a str,
    pub prompt_sha256: &'a str,
    pub request_id: &'a str,
}

const ROLE_GAP_COLUMNS: &str = "id, resume_id, jd_id, resume_sha256, jd_sha256, result_json,
    source_type, confidence, provider_id, model_id, prompt_version, request_id, created_at";

const JD_BREAKDOWN_COLUMNS: &str = "id, jd_id, jd_sha256, jd_excerpt, result_json, source_type,
    confidence, provider_id, model_id, prompt_version, request_id, created_at";

fn map_role_gap(row: &sqlx::sqlite::SqliteRow) -> Result<RoleGapRecord, AppError> {
    Ok(RoleGapRecord {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("岗位差距分析读取失败。"))?,
        resume_id: row.try_get("resume_id").unwrap_or_default(),
        jd_id: row.try_get("jd_id").unwrap_or_default(),
        resume_sha256: row.try_get("resume_sha256").unwrap_or_default(),
        jd_sha256: row.try_get("jd_sha256").unwrap_or_default(),
        result: serde_json::from_str(&row.try_get::<String, _>("result_json").unwrap_or_default())
            .map_err(|_| AppError::database("岗位差距分析记录损坏。"))?,
        source_type: row.try_get("source_type").unwrap_or_default(),
        confidence: row.try_get("confidence").unwrap_or_default(),
        last_verified_at: None,
        provider_id: row.try_get("provider_id").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        prompt_version: row.try_get("prompt_version").unwrap_or_default(),
        request_id: row.try_get("request_id").unwrap_or_default(),
        source_status: "unknown".into(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("岗位差距分析读取失败。"))?,
    })
}

fn map_jd_breakdown(row: &sqlx::sqlite::SqliteRow) -> Result<JdBreakdownRecord, AppError> {
    Ok(JdBreakdownRecord {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("JD 拆解读取失败。"))?,
        jd_id: row.try_get("jd_id").unwrap_or_default(),
        jd_sha256: row.try_get("jd_sha256").unwrap_or_default(),
        jd_excerpt: row.try_get("jd_excerpt").unwrap_or_default(),
        result: serde_json::from_str(&row.try_get::<String, _>("result_json").unwrap_or_default())
            .map_err(|_| AppError::database("JD 拆解记录损坏。"))?,
        source_type: row.try_get("source_type").unwrap_or_default(),
        confidence: row.try_get("confidence").unwrap_or_default(),
        last_verified_at: None,
        provider_id: row.try_get("provider_id").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        prompt_version: row.try_get("prompt_version").unwrap_or_default(),
        request_id: row.try_get("request_id").unwrap_or_default(),
        source_status: "unknown".into(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("JD 拆解读取失败。"))?,
    })
}

pub async fn insert_role_gap(
    pool: &SqlitePool,
    input: &NewRoleGap<'_>,
) -> Result<RoleGapRecord, AppError> {
    let raw = serde_json::to_string(input.result)
        .map_err(|_| AppError::internal("岗位差距分析序列化失败。"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let inserted = sqlx::query(
        "INSERT INTO role_gap_analysis(id, owner_id, resume_id, jd_id, resume_sha256, jd_sha256,
             result_json, source_type, confidence, provider_id, model_id, prompt_version,
             prompt_sha256, request_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'ai_generated', 'medium', ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(owner_id, request_id) DO NOTHING",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.resume_id)
    .bind(input.jd_id)
    .bind(input.resume_sha256)
    .bind(input.jd_sha256)
    .bind(&raw)
    .bind(input.provider_id)
    .bind(input.model_id)
    .bind(input.prompt_version)
    .bind(input.prompt_sha256)
    .bind(input.request_id)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if inserted == 0 {
        let existing = find_role_gap_by_request(pool, input.request_id)
            .await?
            .ok_or_else(|| AppError::internal("岗位差距分析写入后无法读取。"))?;
        if existing.resume_id != input.resume_id
            || existing.jd_id != input.jd_id
            || existing.resume_sha256 != input.resume_sha256
            || existing.jd_sha256 != input.jd_sha256
        {
            return Err(AppError::conflict("岗位差距分析请求 ID 已绑定其他材料。"));
        }
        return Ok(existing);
    }
    get_role_gap(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("岗位差距分析写入后无法读取。"))
}

pub async fn insert_jd_breakdown(
    pool: &SqlitePool,
    input: &NewJdBreakdown<'_>,
) -> Result<JdBreakdownRecord, AppError> {
    let raw = serde_json::to_string(input.result)
        .map_err(|_| AppError::internal("JD 拆解序列化失败。"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let inserted = sqlx::query(
        "INSERT INTO jd_breakdown(id, owner_id, jd_id, jd_sha256, jd_excerpt, result_json,
             source_type, confidence, provider_id, model_id, prompt_version, prompt_sha256,
             request_id, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'ai_generated', 'medium', ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(owner_id, request_id) DO NOTHING",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(input.jd_id)
    .bind(input.jd_sha256)
    .bind(input.jd_excerpt)
    .bind(&raw)
    .bind(input.provider_id)
    .bind(input.model_id)
    .bind(input.prompt_version)
    .bind(input.prompt_sha256)
    .bind(input.request_id)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if inserted == 0 {
        let existing = find_jd_breakdown_by_request(pool, input.request_id)
            .await?
            .ok_or_else(|| AppError::internal("JD 拆解写入后无法读取。"))?;
        if existing.jd_id != input.jd_id || existing.jd_sha256 != input.jd_sha256 {
            return Err(AppError::conflict("JD 拆解请求 ID 已绑定其他 JD。"));
        }
        return Ok(existing);
    }
    get_jd_breakdown(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("JD 拆解写入后无法读取。"))
}

fn sha256_hex(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

async fn enrich_role_gap(
    conn: &mut sqlx::SqliteConnection,
    mut record: RoleGapRecord,
) -> Result<RoleGapRecord, AppError> {
    record.source_status = role_gap_source_status(conn, &record).await?;
    Ok(record)
}

async fn enrich_jd_breakdown(
    conn: &mut sqlx::SqliteConnection,
    mut record: JdBreakdownRecord,
) -> Result<JdBreakdownRecord, AppError> {
    record.source_status = jd_breakdown_source_status(conn, &record).await?;
    Ok(record)
}

async fn role_gap_source_status(
    conn: &mut sqlx::SqliteConnection,
    record: &RoleGapRecord,
) -> Result<String, AppError> {
    let resume = if record.resume_id.is_empty() {
        None
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT content FROM resume WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(&record.resume_id)
        .bind(OWNER_ID)
        .fetch_optional(&mut *conn)
        .await
        .map_err(map_sqlx)?
    };
    let jd = if record.jd_id.is_empty() {
        None
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT content FROM job_description WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
        )
        .bind(&record.jd_id)
        .bind(OWNER_ID)
        .fetch_optional(conn)
        .await
        .map_err(map_sqlx)?
    };
    if (!record.resume_id.is_empty() && resume.is_none())
        || (!record.jd_id.is_empty() && jd.is_none())
    {
        return Ok("missing".into());
    }
    if record.resume_sha256.is_empty() || record.jd_sha256.is_empty() {
        return Ok("unknown".into());
    }
    let resume_changed = resume.is_some_and(|content| sha256_hex(&content) != record.resume_sha256);
    let jd_changed = jd.is_some_and(|content| sha256_hex(&content) != record.jd_sha256);
    Ok(if resume_changed || jd_changed {
        "changed"
    } else {
        "valid"
    }
    .into())
}

async fn jd_breakdown_source_status(
    conn: &mut sqlx::SqliteConnection,
    record: &JdBreakdownRecord,
) -> Result<String, AppError> {
    if record.jd_id.is_empty() {
        return Ok(if record.jd_sha256.is_empty() {
            "unknown"
        } else {
            "valid"
        }
        .into());
    }
    let jd = sqlx::query_scalar::<_, String>(
        "SELECT content FROM job_description WHERE id = ?1 AND owner_id = ?2 AND deleted_at IS NULL",
    )
    .bind(&record.jd_id)
    .bind(OWNER_ID)
    .fetch_optional(conn)
    .await
    .map_err(map_sqlx)?;
    match jd {
        None => Ok("missing".into()),
        Some(_) if record.jd_sha256.is_empty() => Ok("unknown".into()),
        Some(content) if sha256_hex(&content) != record.jd_sha256 => Ok("changed".into()),
        Some(_) => Ok("valid".into()),
    }
}

pub async fn validate_training_suggestion(
    conn: &mut sqlx::SqliteConnection,
    skill: &str,
    id: &str,
    question: &str,
) -> Result<(), AppError> {
    let record = match skill {
        "role-gap" => read_role_gap(conn, id)
            .await?
            .map(|record| (record.source_status, record.result, "nextStepPriority")),
        "jd-breakdown" => read_jd_breakdown(conn, id)
            .await?
            .map(|record| (record.source_status, record.result, "questionCategories")),
        _ => return Err(AppError::validation("训练建议类型无效。")),
    };
    let (status, result, field) =
        record.ok_or_else(|| AppError::new("NOT_FOUND", "当前资料库中没有这条训练建议。"))?;
    if status != "valid" {
        return Err(AppError::conflict(
            "分析材料已变化或缺失，请重新生成训练建议。",
        ));
    }
    if !result[field].as_array().is_some_and(|suggestions| {
        suggestions
            .iter()
            .any(|suggestion| suggestion.as_str() == Some(question))
    }) {
        return Err(AppError::validation("训练问题不属于这条分析结果。"));
    }
    Ok(())
}

pub async fn get_role_gap(pool: &SqlitePool, id: &str) -> Result<Option<RoleGapRecord>, AppError> {
    let mut conn = pool.acquire().await.map_err(map_sqlx)?;
    read_role_gap(&mut conn, id).await
}

async fn read_role_gap(
    conn: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<Option<RoleGapRecord>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {ROLE_GAP_COLUMNS} FROM role_gap_analysis WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(&mut *conn)
    .await
    .map_err(map_sqlx)?;
    match row.as_ref().map(map_role_gap).transpose()? {
        Some(record) => Ok(Some(enrich_role_gap(conn, record).await?)),
        None => Ok(None),
    }
}

pub async fn find_role_gap_by_request(
    pool: &SqlitePool,
    request_id: &str,
) -> Result<Option<RoleGapRecord>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {ROLE_GAP_COLUMNS} FROM role_gap_analysis
         WHERE owner_id = ?1 AND request_id = ?2"
    )))
    .bind(OWNER_ID)
    .bind(request_id)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    match row.as_ref().map(map_role_gap).transpose()? {
        Some(record) => {
            let mut conn = pool.acquire().await.map_err(map_sqlx)?;
            Ok(Some(enrich_role_gap(&mut conn, record).await?))
        }
        None => Ok(None),
    }
}

pub async fn list_role_gaps(pool: &SqlitePool, limit: i64) -> Result<Vec<RoleGapRecord>, AppError> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {ROLE_GAP_COLUMNS} FROM role_gap_analysis WHERE owner_id = ?1
         ORDER BY created_at DESC LIMIT ?2"
    )))
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let mut out = Vec::with_capacity(rows.len());
    let mut conn = pool.acquire().await.map_err(map_sqlx)?;
    for row in rows.iter() {
        out.push(enrich_role_gap(&mut conn, map_role_gap(row)?).await?);
    }
    Ok(out)
}

pub async fn get_jd_breakdown(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<JdBreakdownRecord>, AppError> {
    let mut conn = pool.acquire().await.map_err(map_sqlx)?;
    read_jd_breakdown(&mut conn, id).await
}

async fn read_jd_breakdown(
    conn: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<Option<JdBreakdownRecord>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {JD_BREAKDOWN_COLUMNS} FROM jd_breakdown WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(&mut *conn)
    .await
    .map_err(map_sqlx)?;
    match row.as_ref().map(map_jd_breakdown).transpose()? {
        Some(record) => Ok(Some(enrich_jd_breakdown(conn, record).await?)),
        None => Ok(None),
    }
}

pub async fn find_jd_breakdown_by_request(
    pool: &SqlitePool,
    request_id: &str,
) -> Result<Option<JdBreakdownRecord>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {JD_BREAKDOWN_COLUMNS} FROM jd_breakdown
         WHERE owner_id = ?1 AND request_id = ?2"
    )))
    .bind(OWNER_ID)
    .bind(request_id)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    match row.as_ref().map(map_jd_breakdown).transpose()? {
        Some(record) => {
            let mut conn = pool.acquire().await.map_err(map_sqlx)?;
            Ok(Some(enrich_jd_breakdown(&mut conn, record).await?))
        }
        None => Ok(None),
    }
}

pub async fn list_jd_breakdowns(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<JdBreakdownRecord>, AppError> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {JD_BREAKDOWN_COLUMNS} FROM jd_breakdown WHERE owner_id = ?1
         ORDER BY created_at DESC LIMIT ?2"
    )))
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let mut out = Vec::with_capacity(rows.len());
    let mut conn = pool.acquire().await.map_err(map_sqlx)?;
    for row in rows.iter() {
        out.push(enrich_jd_breakdown(&mut conn, map_jd_breakdown(row)?).await?);
    }
    Ok(out)
}
