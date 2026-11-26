//! 本地全文检索（FTS5 trigram + LIKE 回退）。
//!
//! 查询安全：
//! - FTS 查询串按 token 加双引号并转义内部双引号，不拼接原始语法。
//! - LIKE 回退使用参数绑定并转义 `%`/`_`/`\`。
//! - 少于 3 个字符的查询（trigram 限制）走 LIKE。
//! - 结果按软删除/状态过滤，删除后不复活。

use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::SearchHit;
use crate::error::AppError;

use super::{OWNER_ID, escape_like, excerpt};

pub const SEARCH_KINDS: [&str; 6] = ["resume", "jd", "analysis", "report", "evidence", "history"];

fn fts_query(query: &str) -> Option<String> {
    let terms: Vec<String> = query
        .split_whitespace()
        .filter(|term| !term.is_empty())
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() || terms.iter().any(|term| term.chars().count() < 5) {
        // 引号本身占 2 个字符；少于 3 个有效字符时 trigram 无法匹配。
        return None;
    }
    Some(terms.join(" AND "))
}

fn like_pattern(query: &str) -> String {
    format!("%{}%", escape_like(query))
}

async fn search_resumes(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT r.id, r.title, r.content, r.updated_at FROM resume_fts f
             JOIN resume r ON r.id = f.resume_id
             WHERE resume_fts MATCH ?1 AND r.owner_id = ?2 AND r.deleted_at IS NULL
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, title, content, updated_at FROM resume
             WHERE owner_id = ?1 AND deleted_at IS NULL
               AND (title LIKE ?2 ESCAPE '\\' OR content LIKE ?2 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| SearchHit {
            kind: "resume".into(),
            entity_id: row.get("id"),
            title: row.get("title"),
            excerpt: excerpt(&row.get::<String, _>("content"), 140),
            updated_at: row.try_get("updated_at").ok(),
        })
        .collect())
}

async fn search_jds(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT j.id, j.company, j.position, j.content, j.updated_at FROM jd_fts f
             JOIN job_description j ON j.id = f.jd_id
             WHERE jd_fts MATCH ?1 AND j.owner_id = ?2 AND j.deleted_at IS NULL
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, company, position, content, updated_at FROM job_description
             WHERE owner_id = ?1 AND deleted_at IS NULL
               AND (company LIKE ?2 ESCAPE '\\' OR position LIKE ?2 ESCAPE '\\' OR content LIKE ?2 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| {
            let company: String = row.get("company");
            let position: String = row.get("position");
            SearchHit {
                kind: "jd".into(),
                entity_id: row.get("id"),
                title: format!("{company} · {position}"),
                excerpt: excerpt(&row.get::<String, _>("content"), 140),
                updated_at: row.try_get("updated_at").ok(),
            }
        })
        .collect())
}

async fn search_analyses(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT a.id, a.summary, a.transcript, a.created_at FROM analysis_fts f
             JOIN analysis a ON a.id = f.analysis_id
             WHERE analysis_fts MATCH ?1 AND a.owner_id = ?2 AND a.deleted_at IS NULL
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, summary, transcript, created_at FROM analysis
             WHERE owner_id = ?1 AND deleted_at IS NULL
               AND (summary LIKE ?2 ESCAPE '\\' OR transcript LIKE ?2 ESCAPE '\\' OR per_question_json LIKE ?2 ESCAPE '\\')
             ORDER BY created_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| SearchHit {
            kind: "analysis".into(),
            entity_id: row.get("id"),
            title: excerpt(&row.get::<String, _>("summary"), 60),
            excerpt: excerpt(&row.get::<String, _>("transcript"), 140),
            updated_at: row.try_get("created_at").ok(),
        })
        .collect())
}

async fn search_reports(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT d.id, d.title, d.markdown, d.updated_at FROM report_fts f
             JOIN report_document d ON d.id = f.document_id
             WHERE report_fts MATCH ?1 AND d.owner_id = ?2 AND d.deleted_at IS NULL
               AND d.status = 'active'
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, title, markdown, updated_at FROM report_document
             WHERE owner_id = ?1 AND deleted_at IS NULL AND status = 'active'
               AND (title LIKE ?2 ESCAPE '\\' OR markdown LIKE ?2 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| SearchHit {
            kind: "report".into(),
            entity_id: row.get("id"),
            title: row.get("title"),
            excerpt: excerpt(&row.get::<String, _>("markdown"), 140),
            updated_at: row.try_get("updated_at").ok(),
        })
        .collect())
}

async fn search_evidence(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT e.id, e.dimension, e.evidence, e.feedback, e.created_at FROM evidence_fts f
             JOIN evidence_chain e ON e.id = f.evidence_id
             WHERE evidence_fts MATCH ?1 AND e.owner_id = ?2 AND e.memory_status <> 'deleted'
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, dimension, evidence, feedback, created_at FROM evidence_chain
             WHERE owner_id = ?1 AND memory_status <> 'deleted'
               AND (evidence LIKE ?2 ESCAPE '\\' OR feedback LIKE ?2 ESCAPE '\\'
                    OR COALESCE(question_text, '') LIKE ?2 ESCAPE '\\')
             ORDER BY created_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| {
            let dimension: String = row.get("dimension");
            SearchHit {
                kind: "evidence".into(),
                entity_id: row.get("id"),
                title: format!("证据 · {dimension}"),
                excerpt: excerpt(&row.get::<String, _>("evidence"), 140),
                updated_at: row.try_get("created_at").ok(),
            }
        })
        .collect())
}

async fn search_history(
    pool: &SqlitePool,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let rows = if let Some(fts) = fts_query(query) {
        sqlx::query(
            "SELECT h.id, h.title, h.summary, h.created_at FROM history_fts f
             JOIN history_record h ON h.id = f.history_id
             WHERE history_fts MATCH ?1 AND h.owner_id = ?2
             ORDER BY rank LIMIT ?3",
        )
        .bind(fts)
        .bind(OWNER_ID)
        .bind(limit)
        .fetch_all(pool)
        .await
    } else {
        let pattern = like_pattern(query);
        sqlx::query(
            "SELECT id, title, summary, created_at FROM history_record
             WHERE owner_id = ?1
               AND (title LIKE ?2 ESCAPE '\\' OR summary LIKE ?2 ESCAPE '\\' OR detail_json LIKE ?2 ESCAPE '\\')
             ORDER BY created_at DESC LIMIT ?3",
        )
        .bind(OWNER_ID)
        .bind(pattern)
        .bind(limit)
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| SearchHit {
            kind: "history".into(),
            entity_id: row.get("id"),
            title: row.get("title"),
            excerpt: excerpt(&row.get::<String, _>("summary"), 140),
            updated_at: row.try_get("created_at").ok(),
        })
        .collect())
}

pub async fn search(
    pool: &SqlitePool,
    query: &str,
    kinds: Option<&[String]>,
    limit: i64,
) -> Result<Vec<SearchHit>, AppError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, 100);
    if let Some(kinds) = kinds {
        for kind in kinds {
            if !SEARCH_KINDS.contains(&kind.as_str()) {
                return Err(AppError::validation(format!("不支持的搜索类型：{kind}")));
            }
        }
    }
    // 多关键词但无法组成 FTS 查询（含 <3 字符词）时，逐词检索后取交集。
    let terms: Vec<String> = query.split_whitespace().map(str::to_string).collect();
    if terms.len() > 1 && fts_query(query).is_none() {
        let mut merged: Option<std::collections::HashMap<(String, String), SearchHit>> = None;
        for term in &terms {
            let hits = Box::pin(search(pool, term, kinds, limit)).await?;
            let map: std::collections::HashMap<(String, String), SearchHit> = hits
                .into_iter()
                .map(|hit| ((hit.kind.clone(), hit.entity_id.clone()), hit))
                .collect();
            merged = Some(match merged {
                None => map,
                Some(previous) => previous
                    .into_iter()
                    .filter(|(key, _)| map.contains_key(key))
                    .collect(),
            });
        }
        let mut hits: Vec<SearchHit> = merged.unwrap_or_default().into_values().collect();
        hits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        hits.truncate(limit as usize);
        return Ok(hits);
    }

    let wanted = |kind: &str| {
        kinds
            .map(|kinds| kinds.iter().any(|entry| entry == kind))
            .unwrap_or(true)
    };
    let per_kind = limit.max(10);
    let mut hits = Vec::new();
    if wanted("resume") {
        hits.extend(search_resumes(pool, query, per_kind).await?);
    }
    if wanted("jd") {
        hits.extend(search_jds(pool, query, per_kind).await?);
    }
    if wanted("analysis") {
        hits.extend(search_analyses(pool, query, per_kind).await?);
    }
    if wanted("report") {
        hits.extend(search_reports(pool, query, per_kind).await?);
    }
    if wanted("evidence") {
        hits.extend(search_evidence(pool, query, per_kind).await?);
    }
    if wanted("history") {
        hits.extend(search_history(pool, query, per_kind).await?);
    }
    hits.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    hits.truncate(limit as usize);
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::{CreateJobDescriptionInput, CreateResumeInput};
    use crate::db::{Database, repo};

    async fn seed(db: &Database) {
        repo::resume::create(
            db.pool(),
            &CreateResumeInput {
                title: "后端工程师简历".into(),
                content: "负责订单系统与库存重构项目，使用 Rust 与 SQLite。".into(),
                is_default: true,
            },
        )
        .await
        .unwrap();
        repo::jd::create(
            db.pool(),
            &CreateJobDescriptionInput {
                company: "星河科技".into(),
                position: "资深后端工程师".into(),
                location: Some("上海".into()),
                category: "backend".into(),
                content: "要求熟悉分布式系统、订单履约与库存一致性。".into(),
            },
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn chinese_multi_keyword_and_two_char_fallback() {
        let db = Database::open_in_memory().await.unwrap();
        seed(&db).await;
        let hits = search(db.pool(), "库存重构", None, 20).await.unwrap();
        assert!(hits.iter().any(|hit| hit.kind == "resume"));
        let hits = search(db.pool(), "库存", None, 20).await.unwrap();
        assert!(hits.iter().any(|hit| hit.kind == "resume"));
        assert!(hits.iter().any(|hit| hit.kind == "jd"));
        let hits = search(db.pool(), "订单 库存", None, 20).await.unwrap();
        assert!(hits.iter().any(|hit| hit.kind == "resume"));
        assert!(hits.iter().any(|hit| hit.kind == "jd"));
    }

    #[tokio::test]
    async fn empty_and_special_queries_are_safe() {
        let db = Database::open_in_memory().await.unwrap();
        seed(&db).await;
        assert!(search(db.pool(), "   ", None, 20).await.unwrap().is_empty());
        for query in ["\"", "*", "NEAR(", "库存\" OR \"订单", "100%_match"] {
            let result = search(db.pool(), query, None, 20).await;
            assert!(result.is_ok(), "query {query} should not fail");
        }
    }

    #[tokio::test]
    async fn kind_filter_and_deleted_cleanup() {
        let db = Database::open_in_memory().await.unwrap();
        seed(&db).await;
        let resumes = repo::resume::list(db.pool(), false, 10).await.unwrap();
        let hits = search(db.pool(), "库存", Some(&["resume".to_string()]), 20)
            .await
            .unwrap();
        assert!(hits.iter().all(|hit| hit.kind == "resume"));
        repo::resume::soft_delete(db.pool(), &resumes[0].id)
            .await
            .unwrap();
        let hits = search(db.pool(), "库存", Some(&["resume".to_string()]), 20)
            .await
            .unwrap();
        assert!(hits.is_empty());
        let invalid = search(db.pool(), "库存", Some(&["unknown".to_string()]), 20)
            .await
            .unwrap_err();
        assert_eq!(invalid.code, "VALIDATION_ERROR");
    }

    #[tokio::test]
    async fn update_reindexes_content() {
        let db = Database::open_in_memory().await.unwrap();
        seed(&db).await;
        let resumes = repo::resume::list(db.pool(), false, 10).await.unwrap();
        let resume = repo::resume::get(db.pool(), &resumes[0].id)
            .await
            .unwrap()
            .unwrap();
        repo::resume::update(
            db.pool(),
            &crate::db::models::UpdateResumeInput {
                id: resume.id.clone(),
                title: "后端工程师简历".into(),
                content: "现在专注可观测性平台建设。".into(),
                is_default: true,
                expected_updated_at: Some(resume.updated_at),
            },
        )
        .await
        .unwrap();
        assert!(
            search(db.pool(), "可观测性", None, 20)
                .await
                .unwrap()
                .iter()
                .any(|hit| hit.kind == "resume")
        );
        assert!(
            !search(db.pool(), "库存重构", None, 20)
                .await
                .unwrap()
                .iter()
                .any(|hit| hit.kind == "resume")
        );
    }
}
