//! F51 只读审计查询。
//!
//! 投影严格限定字段：不返回工具参数/结果、记忆正文、API Key、密码或完整 Prompt。
//! agent 运行状态为 `running` 但超过 1 小时未结束时，只标记 `stale = true`，
//! 不改写持久化状态，避免伪造结束或破坏仍可恢复的运行。

use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

const MAX_SEARCH: usize = 100;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AuditFilter {
    /// `YYYY-MM-DD`，按 UTC 日界过滤。
    pub from: Option<String>,
    pub to: Option<String>,
    pub status: Option<String>,
    pub search: Option<String>,
    /// `agent`/`memory`/`library`/`restore`/`migration`/`backup` 前缀，或完整事件类型。
    pub kind: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

impl AuditFilter {
    fn limit(&self) -> i64 {
        self.limit.unwrap_or(50).clamp(1, 200)
    }

    fn offset(&self) -> i64 {
        self.offset.unwrap_or(0).clamp(0, 100_000)
    }

    fn search(&self) -> Option<String> {
        self.search
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| {
                let truncated: String = value.chars().take(MAX_SEARCH).collect();
                format!("%{}%", super::escape_like(&truncated))
            })
    }

    fn date_bound(value: &Option<String>, end: bool) -> Result<Option<String>, AppError> {
        let Some(raw) = value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            return Ok(None);
        };
        let date = NaiveDate::parse_from_str(raw, "%Y-%m-%d")
            .map_err(|_| AppError::validation("审计日期格式应为 YYYY-MM-DD。"))?;
        let time = if end { "23:59:59.999" } else { "00:00:00.000" };
        Ok(Some(format!("{date}T{time}+00:00")))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunSummary {
    pub id: String,
    pub status: String,
    pub model_provider_id: String,
    pub model_name: String,
    pub created_at: String,
    pub completed_at: Option<String>,
    pub tool_call_count: i64,
    pub ok_count: i64,
    pub denied_count: i64,
    pub error_count: i64,
    /// 运行状态仍为 running 且超过 1 小时：可能因进程中断未收尾。
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentToolCallView {
    pub id: String,
    pub tool_name: String,
    pub status: String,
    pub denial_code: Option<String>,
    pub error_code: Option<String>,
    pub evidence_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentMemoryView {
    pub id: String,
    pub layer: String,
    pub kind: String,
    pub status: String,
    pub evidence_count: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditRecommendationView {
    pub id: String,
    pub kind: String,
    pub target_id: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunDetail {
    pub run: AgentRunSummary,
    pub calls: Vec<AgentToolCallView>,
    pub memories: Vec<AgentMemoryView>,
    pub recommendation: Option<AuditRecommendationView>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEventView {
    pub id: String,
    pub kind: String,
    pub subject_kind: String,
    pub subject_id: String,
    pub detail: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditSummary {
    pub runs: i64,
    pub running_runs: i64,
    pub failed_runs: i64,
    pub denied_calls: i64,
    pub memories: i64,
    pub candidate_memories: i64,
    pub events: i64,
    pub last_event_at: Option<String>,
}

fn stale_running(created_at: &str) -> bool {
    DateTime::parse_from_rfc3339(created_at)
        .map(|created| Utc::now() - created.with_timezone(&Utc) > Duration::hours(1))
        .unwrap_or(false)
}

fn map_run_row(row: &sqlx::sqlite::SqliteRow) -> Result<AgentRunSummary, AppError> {
    let created_at: String = row
        .try_get("created_at")
        .map_err(|_| AppError::database("审计记录读取失败。"))?;
    let status: String = row
        .try_get("status")
        .map_err(|_| AppError::database("审计记录读取失败。"))?;
    Ok(AgentRunSummary {
        stale: status == "running" && stale_running(&created_at),
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("审计记录读取失败。"))?,
        status,
        model_provider_id: row
            .try_get("model_provider_id")
            .map_err(|_| AppError::database("审计记录读取失败。"))?,
        model_name: row
            .try_get("model_name")
            .map_err(|_| AppError::database("审计记录读取失败。"))?,
        created_at,
        completed_at: row.try_get("completed_at").ok(),
        tool_call_count: row.try_get("tool_call_count").unwrap_or(0),
        ok_count: row.try_get("ok_count").unwrap_or(0),
        denied_count: row.try_get("denied_count").unwrap_or(0),
        error_count: row.try_get("error_count").unwrap_or(0),
    })
}

const RUN_COLUMNS: &str = "r.id, r.status, r.model_provider_id, r.model_name,
    r.created_at, r.completed_at,
    COUNT(c.id) AS tool_call_count,
    COALESCE(SUM(CASE WHEN c.status = 'ok' THEN 1 ELSE 0 END), 0) AS ok_count,
    COALESCE(SUM(CASE WHEN c.status = 'denied' THEN 1 ELSE 0 END), 0) AS denied_count,
    COALESCE(SUM(CASE WHEN c.status = 'error' THEN 1 ELSE 0 END), 0) AS error_count";

fn run_where(filter: &AuditFilter) -> Result<(String, Vec<String>), AppError> {
    let mut where_sql = String::from(" WHERE r.owner_id = ?");
    let mut binds = vec![OWNER_ID.to_string()];
    if let Some(from) = AuditFilter::date_bound(&filter.from, false)? {
        where_sql.push_str(" AND r.created_at >= ?");
        binds.push(from);
    }
    if let Some(to) = AuditFilter::date_bound(&filter.to, true)? {
        where_sql.push_str(" AND r.created_at <= ?");
        binds.push(to);
    }
    if let Some(status) = filter
        .status
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if !["running", "completed", "failed", "cancelled"].contains(&status) {
            return Err(AppError::validation("审计运行状态无效。"));
        }
        where_sql.push_str(" AND r.status = ?");
        binds.push(status.to_string());
    }
    if let Some(search) = filter.search() {
        where_sql.push_str(" AND (r.id LIKE ? ESCAPE '\\' OR r.model_name LIKE ? ESCAPE '\\')");
        binds.push(search.clone());
        binds.push(search);
    }
    Ok((where_sql, binds))
}

pub async fn list_agent_runs(
    pool: &SqlitePool,
    filter: &AuditFilter,
) -> Result<Vec<AgentRunSummary>, AppError> {
    let (where_sql, binds) = run_where(filter)?;
    let sql = format!(
        "SELECT {RUN_COLUMNS} FROM agent_run r LEFT JOIN agent_tool_call c ON c.run_id = r.id
         {where_sql} GROUP BY r.id ORDER BY r.created_at DESC LIMIT ? OFFSET ?"
    );
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
    for bind in binds {
        query = query.bind(bind);
    }
    let rows = query
        .bind(filter.limit())
        .bind(filter.offset())
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    rows.iter().map(map_run_row).collect()
}

pub async fn get_agent_run(pool: &SqlitePool, id: &str) -> Result<AgentRunDetail, AppError> {
    let sql = format!(
        "SELECT {RUN_COLUMNS} FROM agent_run r LEFT JOIN agent_tool_call c ON c.run_id = r.id
         WHERE r.owner_id = ?1 AND r.id = ?2 GROUP BY r.id"
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(OWNER_ID)
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(map_sqlx)?
        .ok_or_else(|| AppError::new("NOT_FOUND", "教练运行记录不存在。"))?;
    let run = map_run_row(&row)?;

    let rows = sqlx::query(
        "SELECT c.id, c.tool_name, c.status, c.denial_code, c.error_code, c.created_at,
                (SELECT COUNT(*) FROM agent_tool_evidence e WHERE e.call_id = c.id) AS evidence_count
         FROM agent_tool_call c WHERE c.run_id = ?1 ORDER BY c.created_at ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let calls = rows
        .iter()
        .map(|row| {
            Ok(AgentToolCallView {
                id: row
                    .try_get("id")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                tool_name: row
                    .try_get("tool_name")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                status: row
                    .try_get("status")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                denial_code: row.try_get("denial_code").ok(),
                error_code: row.try_get("error_code").ok(),
                evidence_count: row.try_get("evidence_count").unwrap_or(0),
                created_at: row
                    .try_get("created_at")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
            })
        })
        .collect::<Result<Vec<_>, AppError>>()?;

    let memories = sqlx::query(
        "SELECT m.id, m.layer, m.kind, m.status, m.evidence_count, m.updated_at
         FROM memory_item m
         JOIN agent_tool_call c ON m.source_kind = 'agent-tool' AND m.source_id = c.id
         WHERE c.run_id = ?1 AND m.owner_id = ?2
         ORDER BY m.updated_at DESC LIMIT 100",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?
    .iter()
    .map(|row| {
        Ok(AgentMemoryView {
            id: row
                .try_get("id")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            layer: row
                .try_get("layer")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            kind: row
                .try_get("kind")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            status: row
                .try_get("status")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            evidence_count: row.try_get("evidence_count").unwrap_or(0),
            updated_at: row
                .try_get("updated_at")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
        })
    })
    .collect::<Result<Vec<_>, AppError>>()?;

    let recommendation = sqlx::query(
        "SELECT id, kind, target_id, status FROM recommendation
         WHERE owner_id = ?1 AND agent_run_id = ?2 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?
    .map(|row| -> Result<AuditRecommendationView, AppError> {
        Ok(AuditRecommendationView {
            id: row
                .try_get("id")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            kind: row
                .try_get("kind")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            target_id: row
                .try_get("target_id")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
            status: row
                .try_get("status")
                .map_err(|_| AppError::database("审计记录读取失败。"))?,
        })
    })
    .transpose()?;

    Ok(AgentRunDetail {
        run,
        calls,
        memories,
        recommendation,
    })
}

pub async fn list_audit_events(
    pool: &SqlitePool,
    filter: &AuditFilter,
) -> Result<Vec<AuditEventView>, AppError> {
    let mut where_sql = String::from(" WHERE owner_id = ?");
    let mut binds = vec![OWNER_ID.to_string()];
    if let Some(from) = AuditFilter::date_bound(&filter.from, false)? {
        where_sql.push_str(" AND created_at >= ?");
        binds.push(from);
    }
    if let Some(to) = AuditFilter::date_bound(&filter.to, true)? {
        where_sql.push_str(" AND created_at <= ?");
        binds.push(to);
    }
    if let Some(kind) = filter
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if kind.contains('.') {
            where_sql.push_str(" AND kind = ?");
            binds.push(kind.to_string());
        } else {
            if ![
                "agent",
                "memory",
                "library",
                "restore",
                "migration",
                "backup",
            ]
            .contains(&kind)
            {
                return Err(AppError::validation("审计事件分类无效。"));
            }
            where_sql.push_str(" AND kind LIKE ? ESCAPE '\\'");
            binds.push(format!("{kind}.%"));
        }
    }
    if let Some(search) = filter.search() {
        where_sql.push_str(" AND (kind LIKE ? ESCAPE '\\' OR subject_id LIKE ? ESCAPE '\\')");
        binds.push(search.clone());
        binds.push(search);
    }
    let sql = format!(
        "SELECT id, kind, subject_kind, subject_id, detail_json, created_at
         FROM audit_event{where_sql} ORDER BY created_at DESC LIMIT ? OFFSET ?"
    );
    let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
    for bind in binds {
        query = query.bind(bind);
    }
    let rows = query
        .bind(filter.limit())
        .bind(filter.offset())
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    rows.iter()
        .map(|row| {
            let detail: String = row
                .try_get("detail_json")
                .map_err(|_| AppError::database("审计记录读取失败。"))?;
            Ok(AuditEventView {
                id: row
                    .try_get("id")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                kind: row
                    .try_get("kind")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                subject_kind: row
                    .try_get("subject_kind")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                subject_id: row
                    .try_get("subject_id")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
                detail: event_metadata(serde_json::from_str(&detail).unwrap_or(Value::Null)),
                created_at: row
                    .try_get("created_at")
                    .map_err(|_| AppError::database("审计记录读取失败。"))?,
            })
        })
        .collect()
}

fn event_metadata(detail: Value) -> Value {
    let Some(fields) = detail.as_object() else {
        return json!({});
    };
    let metadata: serde_json::Map<_, _> = fields
        .iter()
        .filter(|(name, value)| match name.as_str() {
            "status" | "from" | "to" | "layer" | "kind" | "sourceKind" | "providerId" | "model"
            | "previousLibraryId" | "integrityCheck" => {
                value.as_str().is_some_and(|s| s.len() <= 128)
            }
            "evidenceCount" | "bytes" | "reportCount" | "reportFiles" | "foreignKeyViolations" => {
                value.is_u64()
            }
            "sessionRestored"
            | "registrySaved"
            | "credentialsIncluded"
            | "switched"
            | "switchedCurrentLibrary"
            | "credentialsRestored"
            | "preRestore" => value.is_boolean(),
            _ => false,
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    Value::Object(metadata)
}

pub async fn audit_summary(pool: &SqlitePool) -> Result<AuditSummary, AppError> {
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_run WHERE owner_id = ?1")
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
    let running_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_run WHERE owner_id = ?1 AND status = 'running'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let failed_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_run WHERE owner_id = ?1 AND status = 'failed'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let denied_calls: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_tool_call c JOIN agent_run r ON r.id = c.run_id
         WHERE r.owner_id = ?1 AND c.status = 'denied'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let memories: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM memory_item WHERE owner_id = ?1 AND status <> 'deleted'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let candidate_memories: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM memory_item WHERE owner_id = ?1 AND status = 'candidate'",
    )
    .bind(OWNER_ID)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_event WHERE owner_id = ?1")
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
    let last_event_at: Option<String> = sqlx::query_scalar(
        "SELECT created_at FROM audit_event WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT 1",
    )
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(AuditSummary {
        runs,
        running_runs,
        failed_runs,
        denied_calls,
        memories,
        candidate_memories,
        events,
        last_event_at,
    })
}

/// 追加一条本地审计事件。`detail` 由调用方保证不含密钥、密码、正文或完整 Prompt。
pub async fn insert_event(
    pool: &SqlitePool,
    kind: &str,
    subject_kind: &str,
    subject_id: &str,
    detail: Value,
) -> Result<(), AppError> {
    if kind.trim().is_empty() {
        return Err(AppError::validation("审计事件类型不能为空。"));
    }
    sqlx::query(
        "INSERT INTO audit_event(id, owner_id, kind, subject_kind, subject_id, detail_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(kind.trim())
    .bind(subject_kind.trim())
    .bind(subject_id.trim())
    .bind(event_metadata(detail).to_string())
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::services::agent;

    #[tokio::test]
    async fn audit_queries_filter_and_never_project_sensitive_payloads() {
        let db = Database::open_in_memory().await.unwrap();
        let pool = db.pool();
        sqlx::query(
            "INSERT INTO evidence_chain(id,owner_id,task_id,dimension,score,evidence,source_kind,created_at)
             VALUES ('evidence-1','local_owner','task-1','inventory',80,'synthetic','training',?)",
        )
        .bind(now_iso())
        .execute(pool)
        .await
        .unwrap();
        let run = agent::start_run(pool, "审计查询目标").await.unwrap();
        agent::call_tool(pool, &run, "read_evidence", json!({}))
            .await
            .unwrap();
        agent::call_tool(pool, &run, "shell", json!({"secret": "SHOULD_NOT_APPEAR"}))
            .await
            .unwrap_err();
        let memory = agent::call_tool(
            pool,
            &run,
            "propose_memory",
            json!({
                "layer": "episodic",
                "kind": "skill",
                "content": "SECRET-MEMORY-BODY",
                "summary": "合成记忆摘要",
                "evidenceIds": ["evidence-1"]
            }),
        )
        .await
        .unwrap();
        let memory_id = memory["id"].as_str().unwrap().to_string();
        crate::db::repo::memory::confirm(pool, &memory_id)
            .await
            .unwrap();

        insert_event(
            pool,
            "library.switched",
            "library",
            "lib-b",
            json!({"previousLibraryId": "lib-a", "sessionRestored": true, "prompt": "SECRET-AUDIT-PROMPT"}),
        )
        .await
        .unwrap();

        let runs = list_agent_runs(pool, &AuditFilter::default())
            .await
            .unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].tool_call_count, 3);
        assert_eq!(runs[0].denied_count, 1);
        let search = AuditFilter {
            search: Some(run.clone()),
            ..AuditFilter::default()
        };
        assert_eq!(list_agent_runs(pool, &search).await.unwrap().len(), 1);
        let future = AuditFilter {
            from: Some("2999-01-01".into()),
            ..AuditFilter::default()
        };
        assert!(list_agent_runs(pool, &future).await.unwrap().is_empty());
        let invalid = AuditFilter {
            status: Some("whatever".into()),
            ..AuditFilter::default()
        };
        assert_eq!(
            list_agent_runs(pool, &invalid).await.unwrap_err().code,
            "VALIDATION_ERROR"
        );

        let detail = get_agent_run(pool, &run).await.unwrap();
        let denied = detail
            .calls
            .iter()
            .find(|call| call.status == "denied")
            .unwrap();
        assert_eq!(denied.denial_code.as_deref(), Some("AGENT_TOOL_DENIED"));
        assert_eq!(detail.memories.len(), 1);
        assert_eq!(detail.memories[0].id, memory_id);
        let projected = serde_json::to_string(&detail).unwrap();
        assert!(!projected.contains("合成记忆摘要"));
        assert!(!projected.contains("审计查询目标"));
        assert!(!projected.contains("SECRET-MEMORY-BODY"));
        assert!(!projected.contains("SHOULD_NOT_APPEAR"));
        assert!(!projected.contains("result_json"));

        let memory_events = list_audit_events(
            pool,
            &AuditFilter {
                kind: Some("memory".into()),
                ..AuditFilter::default()
            },
        )
        .await
        .unwrap();
        assert!(
            memory_events
                .iter()
                .any(|event| event.kind == "memory.proposed")
        );
        assert!(
            memory_events
                .iter()
                .any(|event| event.kind == "memory.status_changed")
        );
        let library_event = list_audit_events(
            pool,
            &AuditFilter {
                kind: Some("library.switched".into()),
                ..AuditFilter::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(library_event.len(), 1);
        let event_json = serde_json::to_string(&library_event).unwrap();
        assert!(!event_json.contains("SECRET-AUDIT-PROMPT"));
        assert!(!event_json.contains("SECRET-MEMORY-BODY"));

        let summary = audit_summary(pool).await.unwrap();
        assert_eq!(summary.runs, 1);
        assert_eq!(summary.denied_calls, 1);
        assert_eq!(summary.memories, 1);
        assert!(summary.events >= 3);
        assert!(summary.last_event_at.is_some());
    }

    #[tokio::test]
    async fn stale_running_is_flagged_without_rewriting_status() {
        let db = Database::open_in_memory().await.unwrap();
        let run = agent::start_run(db.pool(), "旧运行").await.unwrap();
        let old = "2020-01-01T00:00:00.000+00:00";
        sqlx::query("UPDATE agent_run SET created_at = ?1 WHERE id = ?2")
            .bind(old)
            .bind(&run)
            .execute(db.pool())
            .await
            .unwrap();
        let runs = list_agent_runs(db.pool(), &AuditFilter::default())
            .await
            .unwrap();
        assert!(runs[0].stale);
        let status: String = sqlx::query_scalar("SELECT status FROM agent_run WHERE id = ?1")
            .bind(&run)
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(status, "running", "审计只标记，不改写运行状态");
    }

    #[tokio::test]
    async fn empty_audit_state_is_well_formed() {
        let db = Database::open_in_memory().await.unwrap();
        assert!(
            list_agent_runs(db.pool(), &AuditFilter::default())
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            list_audit_events(db.pool(), &AuditFilter::default())
                .await
                .unwrap()
                .is_empty()
        );
        let summary = audit_summary(db.pool()).await.unwrap();
        assert_eq!(summary.runs, 0);
        assert_eq!(summary.events, 0);
        assert!(summary.last_event_at.is_none());
    }
}
