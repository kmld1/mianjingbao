//! G7 长期记忆、画像事实、短板评估与推荐。
//!
//! 规则：
//! - 记忆只能来自证据；候选需用户确认后才影响推荐。
//! - 删除记忆后，引用它的画像事实失效，短板评估按剩余证据重算。
//! - 单次证据不足以形成长期短板：`insufficient_evidence`。
//! - 教练上下文只读取已确认记忆与有证据的短板。

use serde_json::Value;
use sqlx::Row;
use sqlx::sqlite::{SqliteConnection, SqlitePool};

use crate::db::map_sqlx;
use crate::db::models::{MemoryItem, WeaknessAssessment};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub struct NewMemory {
    pub layer: String,
    pub kind: String,
    pub content: String,
    pub summary: String,
    pub source_kind: String,
    pub source_id: String,
    pub evidence_ids: Vec<String>,
}

fn parse_ids(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn map_memory(row: &sqlx::sqlite::SqliteRow) -> Result<MemoryItem, AppError> {
    let ids_raw: String = row
        .try_get("evidence_ids_json")
        .map_err(|_| AppError::database("记忆数据读取失败。"))?;
    Ok(MemoryItem {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        layer: row
            .try_get("layer")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        kind: row
            .try_get("kind")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        content: row
            .try_get("content")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        summary: row
            .try_get("summary")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        source_kind: row
            .try_get("source_kind")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        source_id: row
            .try_get("source_id")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        evidence_ids: parse_ids(&ids_raw),
        evidence_count: row
            .try_get("evidence_count")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        confidence: row
            .try_get("confidence")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        user_confirmed: super::to_bool(row.try_get("user_confirmed").unwrap_or(0)),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("记忆数据读取失败。"))?,
    })
}

const MEMORY_COLUMNS: &str = "id, layer, kind, content, summary, source_kind, source_id,
    evidence_ids_json, evidence_count, confidence, status, user_confirmed, created_at, updated_at";

// FTS JOIN 时 memory_fts 也有 content/summary，必须限定为 memory_item 的列。
const MEMORY_COLUMNS_JOINED: &str = "m.id, m.layer, m.kind, m.content, m.summary, m.source_kind,
    m.source_id, m.evidence_ids_json, m.evidence_count, m.confidence, m.status, m.user_confirmed,
    m.created_at, m.updated_at";

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<MemoryItem>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {MEMORY_COLUMNS} FROM memory_item WHERE id = ?1 AND owner_id = ?2"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    row.as_ref().map(map_memory).transpose()
}

pub(crate) const TRUSTED_EVIDENCE: &str = "((m.source_kind='resume' AND EXISTS(SELECT 1 FROM coach_citation cc JOIN resume r ON cc.resume_id=r.id AND r.updated_at=cc.resume_version JOIN preparation_case p ON p.id=cc.case_id AND p.resume_id=r.id WHERE cc.memory_id=m.id AND r.owner_id=m.owner_id AND p.owner_id=m.owner_id AND r.deleted_at IS NULL AND p.deleted_at IS NULL AND instr(r.content,cc.quote)>0)) OR (json_array_length(m.evidence_ids_json) > 0
    AND NOT EXISTS (
        SELECT 1 FROM json_each(m.evidence_ids_json) ref WHERE NOT EXISTS (
            SELECT 1 FROM evidence_chain e
            WHERE e.id = ref.value AND e.owner_id = m.owner_id AND e.memory_status = 'active'
              AND NOT EXISTS (SELECT 1 FROM coach_practice chain WHERE chain.task_id=e.task_id AND chain.valid=0)
              AND (m.source_kind <> 'failure-debrief' OR EXISTS (
                  SELECT 1 FROM failure_debrief d JOIN json_each(d.detail_json, '$.evidenceIds') link
                  WHERE d.id = m.source_id AND d.owner_id = m.owner_id
                    AND json_type(d.detail_json, '$.evidenceIds') = 'array'
                    AND link.type = 'text' AND link.value = e.id))))))";

pub async fn list(
    pool: &SqlitePool,
    status: Option<&str>,
    layer: Option<&str>,
) -> Result<Vec<MemoryItem>, AppError> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {MEMORY_COLUMNS} FROM memory_item m
         WHERE owner_id = ?1 AND deleted_at IS NULL
           AND (status NOT IN ('candidate','confirmed') OR ({TRUSTED_EVIDENCE}))
           AND (?2 IS NULL OR status = ?2) AND (?3 IS NULL OR layer = ?3)
         ORDER BY updated_at DESC LIMIT 500"
    )))
    .bind(OWNER_ID)
    .bind(status)
    .bind(layer)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_memory).collect()
}

/// 从证据创建候选记忆。证据必须存在且未被删除；置信度随独立证据数增加。
pub async fn create_candidate(
    pool: &SqlitePool,
    input: &NewMemory,
) -> Result<MemoryItem, AppError> {
    if input.source_kind == "failure-debrief" {
        return Err(AppError::validation("请从已保存的复盘创建候选记忆。"));
    }
    let tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    create_candidate_in_transaction(pool, tx, input).await
}

pub async fn create_debrief_candidate(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let (company, role, round, summary, detail): (String, String, String, String, String) =
        sqlx::query_as(
            "SELECT company, role, round, summary, detail_json FROM failure_debrief
                        WHERE id = ?1 AND owner_id = ?2",
        )
        .bind(id)
        .bind(OWNER_ID)
        .fetch_optional(&mut *tx)
        .await
        .map_err(map_sqlx)?
        .ok_or_else(|| AppError::new("NOT_FOUND", "失败复盘不存在。"))?;
    let detail: Value =
        serde_json::from_str(&detail).map_err(|_| AppError::database("复盘数据无效。"))?;
    let evidence_ids = detail
        .get("evidenceIds")
        .map(|value| serde_json::from_value::<Vec<String>>(value.clone()))
        .transpose()
        .map_err(|_| AppError::validation("复盘证据格式无效。"))?
        .unwrap_or_default();
    let reason = detail
        .get("topReasons")
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .and_then(Value::as_str)
        .unwrap_or("");
    let content = [summary.trim(), reason.trim()]
        .into_iter()
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>()
        .join("。");
    let input = NewMemory {
        layer: "episodic".into(),
        kind: "debrief".into(),
        content,
        summary: format!("{company} · {role} {round}").trim().to_string(),
        source_kind: "failure-debrief".into(),
        source_id: id.to_string(),
        evidence_ids,
    };
    create_candidate_in_transaction(pool, tx, &input).await
}

async fn create_candidate_in_transaction(
    pool: &SqlitePool,
    mut tx: sqlx::Transaction<'_, sqlx::Sqlite>,
    input: &NewMemory,
) -> Result<MemoryItem, AppError> {
    if !["episodic", "semantic", "procedural", "profile"].contains(&input.layer.as_str()) {
        return Err(AppError::validation("不支持的记忆层。"));
    }
    if input.content.trim().is_empty() || input.kind.trim().is_empty() {
        return Err(AppError::validation("记忆内容与类型不能为空。"));
    }
    if input.evidence_ids.is_empty() {
        return Err(AppError::new(
            "MEMORY_WITHOUT_EVIDENCE",
            "没有证据的长期记忆不会被创建。",
        ));
    }
    let mut validated = Vec::new();
    let mut groups = std::collections::HashSet::new();
    for evidence_id in &input.evidence_ids {
        let group: Option<String> = sqlx::query_scalar(
            "SELECT COALESCE(NULLIF(e.evidence_group_id,''), NULLIF(e.attempt_fingerprint,''), e.id)
             FROM coach_live_evidence e WHERE e.id=?1 AND e.owner_id=?2 AND e.memory_status='active'
               AND CASE ?3
                 WHEN 'training' THEN e.task_id=?4 AND e.source_kind='training'
                 WHEN 'interview' THEN e.task_id=?4 AND e.source_kind='interview'
                 WHEN 'case' THEN e.case_id=?4 AND e.case_id<>''
                 WHEN 'failure-debrief' THEN EXISTS (
                   SELECT 1 FROM failure_debrief d JOIN json_each(d.detail_json, '$.evidenceIds') link
                   WHERE d.id = ?4 AND d.owner_id = ?2
                     AND json_type(d.detail_json, '$.evidenceIds') = 'array'
                     AND link.type = 'text' AND link.value = e.id)
                 WHEN 'evidence' THEN e.id=?4
                 WHEN 'agent-tool' THEN EXISTS (
                   SELECT 1 FROM agent_tool_call producer
                   JOIN agent_run r ON r.id=producer.run_id AND r.owner_id=?2 AND r.status='running'
                   JOIN agent_tool_call reader ON reader.run_id=r.id
                   JOIN agent_tool_evidence link ON link.call_id=reader.id AND link.evidence_id=e.id
                   WHERE e.case_id IN (SELECT case_id FROM coach_tool_scope) AND producer.id=?4 AND producer.tool_name='propose_memory'
                     AND producer.status='error' AND reader.tool_name='read_evidence' AND reader.status='ok')
                 ELSE 0 END",
        ).bind(evidence_id).bind(OWNER_ID).bind(&input.source_kind).bind(&input.source_id)
            .fetch_optional(&mut *tx).await.map_err(map_sqlx)?;
        let Some(group) = group else {
            return Err(AppError::new(
                "MEMORY_EVIDENCE_MISSING",
                "记忆引用的证据不存在、已删除或被排除。",
            ));
        };
        groups.insert(group);
        if !validated.contains(evidence_id) {
            validated.push(evidence_id.clone());
        }
    }
    let evidence_count = groups.len() as i64;
    let confidence = (0.25 + 0.2 * evidence_count as f64).min(0.9);
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let evidence_json = serde_json::to_string(&validated)
        .map_err(|_| AppError::internal("记忆证据序列化失败。"))?;
    sqlx::query(
        "INSERT INTO memory_item(id, owner_id, layer, kind, content, summary, source_kind,
             source_id, evidence_ids_json, evidence_count, confidence, status, user_confirmed,
             created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'candidate', 0, ?12, ?12)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(&input.layer)
    .bind(&input.kind)
    .bind(input.content.trim())
    .bind(&input.summary)
    .bind(&input.source_kind)
    .bind(&input.source_id)
    .bind(&evidence_json)
    .bind(evidence_count)
    .bind(confidence)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    if input.source_kind == "agent-tool" {
        sqlx::query("UPDATE agent_tool_call SET status='ok' WHERE id=?")
            .bind(&input.source_id)
            .execute(&mut *tx)
            .await
            .map_err(map_sqlx)?;
    }
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("记忆写入后无法读取。"))
}

/// The same update is used by the original commands and the scoped reviewer.
/// An optional case limits the write to the same records as the read query.
#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Confirm,
    Correct,
    Pause,
    Reject,
    Delete,
    Resume,
}

const IN_CASE:&str="((m.source_kind='resume' AND m.source_id=?3) OR
  (json_array_length(m.evidence_ids_json)>0 AND NOT EXISTS(
    SELECT 1 FROM json_each(m.evidence_ids_json) j WHERE NOT EXISTS (
      SELECT 1 FROM evidence_chain e WHERE e.id=j.value AND e.owner_id=m.owner_id AND e.case_id=?3))))";
const UNASSIGNED:&str="NOT EXISTS (
  SELECT 1 FROM preparation_case role WHERE role.owner_id=m.owner_id AND role.deleted_at IS NULL AND
    ((m.source_kind='resume' AND m.source_id=role.id) OR
      (json_array_length(m.evidence_ids_json)>0 AND NOT EXISTS(
       SELECT 1 FROM json_each(m.evidence_ids_json) j WHERE NOT EXISTS(
        SELECT 1 FROM evidence_chain e WHERE e.id=j.value AND e.owner_id=m.owner_id AND e.case_id=role.id)))))";

/// An empty scope is only the explicit, unassigned-records view.
fn scope_filter(case_id: Option<&str>) -> &'static str {
    match case_id {
        None => "?3 IS NULL",
        Some("") => UNASSIGNED,
        Some(_) => IN_CASE,
    }
}

pub(crate) async fn review_in(
    conn: &mut SqliteConnection,
    id: &str,
    case_id: Option<&str>,
    decision: Decision,
    content: &str,
    now: &str,
) -> Result<(), AppError> {
    let status = match decision {
        Decision::Confirm | Decision::Correct | Decision::Resume => "confirmed",
        Decision::Reject => "disputed",
        Decision::Pause => "expired",
        Decision::Delete => "deleted",
    };
    let content = content.trim();
    if decision == Decision::Correct && (content.is_empty() || content.chars().count() > 2000) {
        return Err(AppError::validation("请填写更正内容，最多 2000 字。"));
    }
    let filter = scope_filter(case_id);
    let row: Option<(String, String)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT m.evidence_ids_json,m.status FROM memory_item m
         WHERE m.id=?1 AND m.owner_id=?2 AND (?3 IS NULL OR {filter}) AND m.deleted_at IS NULL
           AND (?4=0 OR ({TRUSTED_EVIDENCE}))"
    )))
    .bind(id)
    .bind(OWNER_ID)
    .bind(case_id)
    .bind(status == "confirmed")
    .fetch_optional(&mut *conn)
    .await
    .map_err(map_sqlx)?;
    let (evidence_raw, previous) =
        row.ok_or_else(|| AppError::new("NOT_FOUND", "记忆已删除、来源失效或不属于当前岗位。"))?;
    if case_id.is_some()
        && ((decision == Decision::Confirm && previous != "candidate")
            || (decision == Decision::Resume && previous != "expired"))
    {
        return Err(AppError::conflict("记忆状态已改变。"));
    }
    let replacement = match decision {
        Decision::Correct => Some(content),
        Decision::Delete => Some(""),
        _ => None,
    };
    sqlx::query("UPDATE memory_item SET content=coalesce(?1,content),summary=CASE WHEN ?1 IS NULL THEN summary ELSE '' END,
         status=?2,user_confirmed=?3,updated_at=?4,deleted_at=CASE WHEN ?2='deleted' THEN ?4 ELSE NULL END
         WHERE id=?5 AND owner_id=?6")
        .bind(replacement).bind(status).bind(status=="confirmed").bind(now).bind(id).bind(OWNER_ID)
        .execute(&mut *conn).await.map_err(map_sqlx)?;
    if decision != Decision::Confirm {
        expire_derivations(conn, &evidence_raw, now).await?;
    }
    Ok(())
}

async fn single(
    pool: &SqlitePool,
    id: &str,
    decision: Decision,
    content: &str,
) -> Result<MemoryItem, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    review_in(&mut tx, id, None, decision, content, &now_iso()).await?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, id)
        .await?
        .ok_or_else(|| AppError::internal("记忆更新后无法读取。"))
}

pub async fn confirm(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    single(pool, id, Decision::Confirm, "").await
}
pub async fn dispute(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    single(pool, id, Decision::Reject, "").await
}
pub async fn pause(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    single(pool, id, Decision::Pause, "").await
}
pub async fn correct(pool: &SqlitePool, id: &str, content: &str) -> Result<MemoryItem, AppError> {
    single(pool, id, Decision::Correct, content).await
}
pub async fn delete(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    single(pool, id, Decision::Delete, "").await.map(|_| ())
}

pub(crate) async fn inspect(
    conn: &mut SqliteConnection,
    case_id: &str,
    query: &str,
    offset: i64,
) -> Result<Vec<Value>, AppError> {
    // Drive lookups from the few cited IDs. Reordering these joins causes
    // SQLite to scan the owner's entire evidence index for every memory.
    let filter = scope_filter(Some(case_id));
    let rows=sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {MEMORY_COLUMNS_JOINED},
        c.resume_id,c.resume_version,c.quote, ({TRUSTED_EVIDENCE}) AS valid,
        (SELECT json_group_array(json_object('id',e.id,'kind',e.source_kind,'taskId',e.task_id,
          'question',e.question_text,'answer',e.answer_excerpt,'time',e.created_at))
         FROM json_each(m.evidence_ids_json) j CROSS JOIN evidence_chain e ON e.id=j.value
         WHERE e.owner_id=m.owner_id AND e.memory_status='active') AS originals
        FROM memory_item m LEFT JOIN coach_citation c ON c.memory_id=m.id
        WHERE m.owner_id=?1 AND m.deleted_at IS NULL AND (?3 IS NOT NULL AND {filter})
          AND (?2='' OR instr(lower(m.content),lower(?2))>0 OR instr(lower(coalesce(c.quote,'')),lower(?2))>0
            OR EXISTS(SELECT 1 FROM json_each(m.evidence_ids_json) j CROSS JOIN evidence_chain e ON e.id=j.value
              WHERE e.owner_id=m.owner_id AND e.memory_status='active' AND instr(lower(e.question_text),lower(?2))>0))
        ORDER BY m.status='candidate' DESC,m.updated_at DESC,m.id LIMIT 31 OFFSET ?4")))
        .bind(OWNER_ID).bind(query.trim()).bind(case_id).bind(offset).fetch_all(&mut *conn).await.map_err(map_sqlx)?;
    rows.into_iter().map(|row|{
        let sources:Value=serde_json::from_str(row.get("originals")).map_err(|_|AppError::database("记忆来源无效。"))?;
        Ok(serde_json::json!({"item":map_memory(&row)?,"valid":row.get::<bool,_>("valid"),
           "resumeId":row.get::<Option<&str>,_>("resume_id"),"resumeVersion":row.get::<Option<&str>,_>("resume_version"),
           "quote":row.get::<Option<&str>,_>("quote"),"sources":sources}))
    }).collect()
}

async fn expire_derivations(
    conn: &mut SqliteConnection,
    evidence_json: &str,
    now: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE profile_fact SET status = 'expired', updated_at = ?2
         WHERE owner_id = ?1 AND status <> 'deleted'
           AND EXISTS (SELECT 1 FROM json_each(profile_fact.evidence_ids_json) stored
             JOIN json_each(?3) changed ON stored.value = changed.value)",
    )
    .bind(OWNER_ID)
    .bind(now)
    .bind(evidence_json)
    .execute(&mut *conn)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "UPDATE recommendation SET status = 'deleted', updated_at = ?2
         WHERE owner_id = ?1 AND status = 'active'
           AND EXISTS (SELECT 1 FROM json_each(recommendation.evidence_ids_json) stored
             JOIN json_each(?3) changed ON stored.value = changed.value)",
    )
    .bind(OWNER_ID)
    .bind(now)
    .bind(evidence_json)
    .execute(conn)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

pub(super) async fn invalidate_debrief(
    conn: &mut SqliteConnection,
    id: &str,
    now: &str,
) -> Result<(), AppError> {
    let evidence_lists: Vec<String> = sqlx::query_scalar(
        "UPDATE memory_item SET status = 'deleted', deleted_at = ?3, updated_at = ?3, user_confirmed = 0
         WHERE owner_id = ?1 AND source_kind = 'failure-debrief' AND source_id = ?2 AND deleted_at IS NULL
         RETURNING evidence_ids_json",
    ).bind(OWNER_ID).bind(id).bind(now).fetch_all(&mut *conn).await.map_err(map_sqlx)?;
    for raw in evidence_lists {
        expire_derivations(conn, &raw, now).await?;
    }
    Ok(())
}

/// 检索记忆：只返回候选/已确认，删除与暂停不可检索。
pub async fn search(
    pool: &SqlitePool,
    query: &str,
    include_candidates: bool,
) -> Result<Vec<MemoryItem>, AppError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let rows = if query.chars().count() < 3 {
        let pattern = format!("%{}%", super::escape_like(query));
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {MEMORY_COLUMNS} FROM memory_item m
             WHERE owner_id = ?1 AND deleted_at IS NULL
               AND status IN ('candidate','confirmed') AND ({TRUSTED_EVIDENCE})
               AND (?2 = 1 OR status = 'confirmed')
               AND (content LIKE ?3 ESCAPE '\\' OR summary LIKE ?3 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT 50"
        )))
        .bind(OWNER_ID)
        .bind(i64::from(include_candidates))
        .bind(pattern)
        .fetch_all(pool)
        .await
    } else {
        let fts = format!("\"{}\"", query.replace('"', "\"\""));
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {MEMORY_COLUMNS_JOINED} FROM memory_fts f JOIN memory_item m ON m.id = f.memory_id
             WHERE memory_fts MATCH ?1 AND m.owner_id = ?2 AND m.deleted_at IS NULL
               AND m.status IN ('candidate','confirmed') AND ({TRUSTED_EVIDENCE})
               AND (?3 = 1 OR m.status = 'confirmed')
             ORDER BY rank LIMIT 50"
        )))
        .bind(fts)
        .bind(OWNER_ID)
        .bind(i64::from(include_candidates))
        .fetch_all(pool)
        .await
    }
    .map_err(map_sqlx)?;
    rows.iter().map(map_memory).collect()
}

/* --------------------------------------------------------- 短板与画像事实 */

/// 基于活跃证据重算短板。少于 2 条独立证据 → `insufficient_evidence`。
pub async fn assess_weakness(
    pool: &SqlitePool,
    skill_key: &str,
) -> Result<WeaknessAssessment, AppError> {
    let case_id = crate::services::adaptive::current(pool).await?;
    assess_in_case(pool, skill_key, &case_id).await
}

pub async fn assess_in_case(
    pool: &SqlitePool,
    skill_key: &str,
    case_id: &str,
) -> Result<WeaknessAssessment, AppError> {
    if skill_key.trim().is_empty() {
        return Err(AppError::validation("技能键不能为空。"));
    }
    let (count, average): (i64, Option<f64>) = sqlx::query_as(
        "WITH numbered AS (SELECT score, row_number() OVER (
         PARTITION BY coalesce(nullif(evidence_group_id,''),nullif(attempt_fingerprint,''),id)
         ORDER BY created_at DESC,source_order DESC) AS attempt,
         row_number() OVER (PARTITION BY coalesce(nullif(trim(answer_excerpt),''),id)
         ORDER BY created_at DESC,source_order DESC) AS repeated
         FROM coach_live_evidence WHERE owner_id=?1 AND dimension=?2 AND case_id=?3
           AND current_answer IS answer_excerpt)
         SELECT count(*),avg(score) FROM numbered WHERE attempt=1 AND repeated=1",
    )
    .bind(OWNER_ID)
    .bind(skill_key)
    .bind(case_id)
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    let status = if count >= 2 {
        "active"
    } else {
        "insufficient_evidence"
    };
    let score = if count >= 2 {
        average.map(|value| value.round().clamp(0.0, 100.0) as u8)
    } else {
        None
    };
    let confidence = if count >= 2 {
        (0.4 + 0.15 * count as f64).min(0.95)
    } else {
        0.2
    };
    // The v1 global table is keyed by skill alone. Do not persist role-scoped
    // summaries there or reuse one role's score during another assessment.
    if !case_id.is_empty() {
        return Ok(WeaknessAssessment {
            id: format!("{case_id}:{skill_key}"),
            skill_key: skill_key.into(),
            evidence_count: count,
            score,
            confidence,
            status: status.into(),
            updated_at: now_iso(),
        });
    }
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM weakness_assessment WHERE owner_id = ?1 AND skill_key = ?2",
    )
    .bind(OWNER_ID)
    .bind(skill_key)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = now_iso();
    sqlx::query(
        "INSERT INTO weakness_assessment(id, owner_id, skill_key, evidence_count, score, confidence,
             status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
         ON CONFLICT(owner_id, skill_key) DO UPDATE SET evidence_count = excluded.evidence_count,
             score = excluded.score, confidence = excluded.confidence, status = excluded.status,
             updated_at = excluded.updated_at",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(skill_key)
    .bind(count)
    .bind(score.map(i64::from))
    .bind(confidence)
    .bind(status)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(WeaknessAssessment {
        id,
        skill_key: skill_key.to_string(),
        evidence_count: count,
        score,
        confidence,
        status: status.to_string(),
        updated_at: now,
    })
}

pub async fn create_profile_fact(
    pool: &SqlitePool,
    kind: &str,
    value: &str,
    evidence_ids: &[String],
) -> Result<(), AppError> {
    if evidence_ids.is_empty() {
        return Err(AppError::new(
            "MEMORY_WITHOUT_EVIDENCE",
            "没有证据的画像事实不会被创建。",
        ));
    }
    for evidence_id in evidence_ids {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM evidence_chain WHERE id = ?1 AND owner_id = ?2 AND memory_status = 'active'",
        )
        .bind(evidence_id)
        .bind(OWNER_ID)
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
        if exists == 0 {
            return Err(AppError::new(
                "MEMORY_EVIDENCE_MISSING",
                "画像事实引用的证据不可用。",
            ));
        }
    }
    let now = now_iso();
    sqlx::query(
        "INSERT INTO profile_fact(id, owner_id, kind, value, evidence_ids_json, confidence,
             status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'candidate', ?7, ?7)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(kind)
    .bind(value)
    .bind(serde_json::to_string(evidence_ids).unwrap_or_else(|_| "[]".into()))
    .bind((0.3 + 0.15 * evidence_ids.len() as f64).min(0.9))
    .bind(&now)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

pub async fn build_coach_context(pool: &SqlitePool) -> Result<Value, AppError> {
    let memories = list(pool, Some("confirmed"), None).await?;
    let weaknesses = sqlx::query(
        "WITH live AS (
           SELECT dimension,
             COUNT(DISTINCT COALESCE(NULLIF(evidence_group_id,''), NULLIF(attempt_fingerprint,''), id)) AS n,
             CAST(ROUND(AVG(score)) AS INTEGER) AS score
           FROM evidence_chain WHERE owner_id=?1 AND memory_status='active' GROUP BY dimension
         )
         SELECT w.skill_key, COALESCE(l.n,0) AS evidence_count,
           CASE WHEN l.n>=2 THEN l.score ELSE NULL END AS score,
           CASE WHEN l.n>=2 THEN MIN(0.4+0.15*l.n,0.95) ELSE 0.2 END AS confidence,
           CASE WHEN l.n>=2 THEN 'active' ELSE 'insufficient_evidence' END AS status
         FROM weakness_assessment w LEFT JOIN live l ON l.dimension=w.skill_key
         WHERE w.owner_id=?1 AND w.status IN ('active','insufficient_evidence') ORDER BY w.skill_key",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let weakness_json: Vec<Value> = weaknesses
        .iter()
        .map(|row| {
            serde_json::json!({
                "skillKey": row.get::<String, _>("skill_key"),
                "evidenceCount": row.get::<i64, _>("evidence_count"),
                "score": row.get::<Option<i64>, _>("score"),
                "confidence": row.get::<f64, _>("confidence"),
                "status": row.get::<String, _>("status"),
            })
        })
        .collect();
    let recommendations = sqlx::query(
        "SELECT id, kind, target_id, reason, evidence_ids_json FROM recommendation
         WHERE owner_id = ?1 AND status = 'active' AND json_array_length(evidence_ids_json)>0
           AND NOT EXISTS (SELECT 1 FROM json_each(evidence_ids_json) ref
             WHERE NOT EXISTS (SELECT 1 FROM evidence_chain e WHERE e.id=ref.value
               AND e.owner_id='local_owner' AND e.memory_status='active')) ORDER BY created_at DESC LIMIT 20",
    )
    .bind(OWNER_ID)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let recommendation_json: Vec<Value> = recommendations
        .iter()
        .map(|row| {
            serde_json::json!({
                "id": row.get::<String, _>("id"),
                "kind": row.get::<String, _>("kind"),
                "targetId": row.get::<String, _>("target_id"),
                "reason": row.get::<String, _>("reason"),
                "evidenceIds": parse_ids(&row.get::<String, _>("evidence_ids_json")),
            })
        })
        .collect();
    Ok(serde_json::json!({
        "memories": memories,
        "weaknesses": weakness_json,
        "recommendations": recommendation_json,
        "rules": {
            "singleEvidenceIsNotALongTermLabel": true,
            "confirmedMemoriesOnly": true,
            "deletedMemoriesExcluded": true,
        }
    }))
}

pub async fn create_recommendation(
    pool: &SqlitePool,
    kind: &str,
    target_id: &str,
    reason: &str,
    evidence_ids: &[String],
) -> Result<String, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let id = insert_recommendation(&mut tx, kind, target_id, reason, evidence_ids, None).await?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(id)
}

pub(crate) async fn insert_recommendation(
    tx: &mut sqlx::SqliteConnection,
    kind: &str,
    target_id: &str,
    reason: &str,
    evidence_ids: &[String],
    run: Option<&str>,
) -> Result<String, AppError> {
    if evidence_ids.is_empty() || reason.trim().is_empty() || target_id.trim().is_empty() {
        return Err(AppError::validation("推荐必须绑定目标与有效证据。"));
    }
    let refs: std::collections::BTreeSet<_> = evidence_ids.iter().collect();
    for id in &refs {
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM coach_live_evidence WHERE id=?1 AND owner_id=?2
             AND memory_status='active' AND CASE ?3
               WHEN 'training' THEN task_id=?4 AND source_kind='training'
               WHEN 'skill' THEN dimension=?4
               WHEN 'case' THEN case_id=?4
               WHEN 'interview' THEN task_id=?4 AND source_kind='interview'
               ELSE 0 END)",
        )
        .bind(*id)
        .bind(OWNER_ID)
        .bind(kind)
        .bind(target_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        if !ok {
            return Err(AppError::new(
                "AI_OUTPUT_INVALID",
                "推荐引用了无效或不属于目标的证据。",
            ));
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let evidence =
        serde_json::to_string(&refs).map_err(|_| AppError::internal("证据序列化失败。"))?;
    sqlx::query(
        "INSERT INTO recommendation(id, owner_id, kind, target_id, reason,
        evidence_ids_json, status, created_at, updated_at, agent_run_id)
        VALUES (?1,?2,?3,?4,?5,?6,'active',?7,?7,?8)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(kind)
    .bind(target_id)
    .bind(reason)
    .bind(evidence)
    .bind(now)
    .bind(run)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    async fn evidence(db: &Database, task: &str, score: i64) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO evidence_chain(id, owner_id, task_id, dimension, score, evidence,
                 attempt_fingerprint, memory_status, created_at, source_kind)
             VALUES (?1, ?2, ?3, 'inventory', ?4, '证据', ?1, 'active', ?5, 'training')",
        )
        .bind(&id)
        .bind(OWNER_ID)
        .bind(task)
        .bind(score)
        .bind(now_iso())
        .execute(db.pool())
        .await
        .unwrap();
        id
    }

    #[tokio::test]
    async fn memory_requires_evidence_and_user_confirmation() {
        let db = Database::open_in_memory().await.unwrap();
        let e1 = evidence(&db, "t1", 70).await;
        let err = create_candidate(
            db.pool(),
            &NewMemory {
                layer: "semantic".into(),
                kind: "weakness".into(),
                content: "深度不足".into(),
                summary: String::new(),
                source_kind: "training".into(),
                source_id: "t1".into(),
                evidence_ids: vec![],
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "MEMORY_WITHOUT_EVIDENCE");

        let memory = create_candidate(
            db.pool(),
            &NewMemory {
                layer: "semantic".into(),
                kind: "weakness".into(),
                content: "深度不足".into(),
                summary: "来自一次训练".into(),
                source_kind: "training".into(),
                source_id: "t1".into(),
                evidence_ids: vec![e1.clone()],
            },
        )
        .await
        .unwrap();
        assert_eq!(memory.status, "candidate");
        assert!(!memory.user_confirmed);

        let context = build_coach_context(db.pool()).await.unwrap();
        assert!(context["memories"].as_array().unwrap().is_empty());

        let confirmed = confirm(db.pool(), &memory.id).await.unwrap();
        assert_eq!(confirmed.status, "confirmed");
        assert!(confirmed.user_confirmed);
        let context = build_coach_context(db.pool()).await.unwrap();
        assert_eq!(context["memories"].as_array().unwrap().len(), 1);
        let corrected = correct(db.pool(), &memory.id, "已修正").await.unwrap();
        assert_eq!(corrected.content, "已修正");
        assert!(corrected.summary.is_empty());
        let context = build_coach_context(db.pool()).await.unwrap();
        assert!(!context.to_string().contains("来自一次训练"));
    }

    #[tokio::test]
    async fn delete_memory_invalidates_derived_facts_and_recommendations() {
        let db = Database::open_in_memory().await.unwrap();
        let e1 = evidence(&db, "t1", 70).await;
        let memory = create_candidate(
            db.pool(),
            &NewMemory {
                layer: "semantic".into(),
                kind: "weakness".into(),
                content: "深度不足".into(),
                summary: String::new(),
                source_kind: "training".into(),
                source_id: "t1".into(),
                evidence_ids: vec![e1.clone()],
            },
        )
        .await
        .unwrap();
        let recommendation = create_recommendation(
            db.pool(),
            "skill",
            "inventory",
            "基于深度证据",
            std::slice::from_ref(&e1),
        )
        .await
        .unwrap();
        create_profile_fact(db.pool(), "preference", "偏好结构化表达", &[e1])
            .await
            .unwrap();

        delete(db.pool(), &memory.id).await.unwrap();
        let fact_status: String = sqlx::query_scalar("SELECT status FROM profile_fact LIMIT 1")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(fact_status, "expired");
        let recommendation_status: String =
            sqlx::query_scalar("SELECT status FROM recommendation WHERE id = ?1")
                .bind(&recommendation)
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(recommendation_status, "deleted");
        assert!(search(db.pool(), "深度", true).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn weakness_requires_two_independent_evidence() {
        let db = Database::open_in_memory().await.unwrap();
        let e1 = evidence(&db, "t1", 60).await;
        let assessment = assess_weakness(db.pool(), "inventory").await.unwrap();
        assert_eq!(assessment.status, "insufficient_evidence");
        assert!(assessment.score.is_none());

        let _e2 = evidence(&db, "t2", 80).await;
        let assessment = assess_weakness(db.pool(), "inventory").await.unwrap();
        assert_eq!(assessment.status, "active");
        assert_eq!(assessment.score, Some(70));
        assert_eq!(assessment.evidence_count, 2);

        sqlx::query("UPDATE evidence_chain SET memory_status = 'deleted' WHERE id = ?1")
            .bind(&e1)
            .execute(db.pool())
            .await
            .unwrap();
        let assessment = assess_weakness(db.pool(), "inventory").await.unwrap();
        assert_eq!(assessment.status, "insufficient_evidence");
    }

    #[tokio::test]
    async fn fts_search_with_results_uses_qualified_columns() {
        let db = Database::open_in_memory().await.unwrap();
        let e1 = evidence(&db, "t1", 70).await;
        let memory = create_candidate(
            db.pool(),
            &NewMemory {
                layer: "procedural".into(),
                kind: "habit".into(),
                content: "面试回答要量化结果与个人贡献".into(),
                summary: "表达方法".into(),
                source_kind: "training".into(),
                source_id: "t1".into(),
                evidence_ids: vec![e1],
            },
        )
        .await
        .unwrap();
        confirm(db.pool(), &memory.id).await.unwrap();
        let hits = search(db.pool(), "量化结果", false).await.unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, memory.id);
        assert!(
            search(db.pool(), "接口风险", false)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn search_respects_candidate_filter_and_deletion() {
        let db = Database::open_in_memory().await.unwrap();
        let e1 = evidence(&db, "t1", 70).await;
        let memory = create_candidate(
            db.pool(),
            &NewMemory {
                layer: "procedural".into(),
                kind: "habit".into(),
                content: "回答前先给结论".into(),
                summary: "表达习惯".into(),
                source_kind: "training".into(),
                source_id: "t1".into(),
                evidence_ids: vec![e1],
            },
        )
        .await
        .unwrap();
        assert_eq!(search(db.pool(), "结论", false).await.unwrap().len(), 0);
        assert_eq!(search(db.pool(), "结论", true).await.unwrap().len(), 1);
        confirm(db.pool(), &memory.id).await.unwrap();
        assert_eq!(search(db.pool(), "结论", false).await.unwrap().len(), 1);
        delete(db.pool(), &memory.id).await.unwrap();
        assert_eq!(search(db.pool(), "结论", true).await.unwrap().len(), 0);
    }

    #[tokio::test]
    async fn debrief_proposal_preserves_provenance_and_invalidates_after_edit() {
        use crate::db::repo::assets::{SaveDebriefInput, save_debrief};
        let db = Database::open_in_memory().await.unwrap();
        let pool = db.pool();
        let evidence_id = evidence(&db, "t1", 70).await;
        assert_eq!(
            create_debrief_candidate(pool, "absent")
                .await
                .unwrap_err()
                .code,
            "NOT_FOUND"
        );
        let mut input: SaveDebriefInput = serde_json::from_value(serde_json::json!({
            "summary":"synthetic conclusion"
        }))
        .unwrap();
        let source = save_debrief(pool, &input).await.unwrap();
        assert_eq!(
            create_debrief_candidate(pool, &source.id)
                .await
                .unwrap_err()
                .code,
            "MEMORY_WITHOUT_EVIDENCE"
        );
        input.id = Some(source.id.clone());
        input.detail = Some(serde_json::json!({"evidenceIds": [evidence_id]}));
        save_debrief(pool, &input).await.unwrap();
        let candidate = create_debrief_candidate(pool, &source.id).await.unwrap();
        assert_eq!(
            candidate.evidence_ids.as_slice(),
            std::slice::from_ref(&evidence_id)
        );
        confirm(pool, &candidate.id).await.unwrap();
        save_debrief(pool, &input).await.unwrap();
        assert_eq!(search(pool, "synthetic", false).await.unwrap().len(), 1);
        input.summary = "updated conclusion".into();
        save_debrief(pool, &input).await.unwrap();
        assert!(search(pool, "synthetic", false).await.unwrap().is_empty());
        assert!(
            correct(pool, &candidate.id, "obsolete candidate")
                .await
                .is_err()
        );
        sqlx::query("UPDATE evidence_chain SET memory_status='deleted' WHERE id=?")
            .bind(&evidence_id)
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(
            create_debrief_candidate(pool, &source.id)
                .await
                .unwrap_err()
                .code,
            "MEMORY_EVIDENCE_MISSING"
        );
        let other = Database::open_in_memory().await.unwrap();
        assert_eq!(
            create_debrief_candidate(other.pool(), &source.id)
                .await
                .unwrap_err()
                .code,
            "NOT_FOUND"
        );
    }
}
