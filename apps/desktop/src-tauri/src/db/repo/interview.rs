//! InterviewSession / InterviewRound Repository。
//!
//! 完成面试是幂等操作：同一 session 重复完成不会重复累计证据或历史。

use serde_json::Value;
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{InterviewRound, InterviewSession};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub struct NewSession {
    pub case_id: String,
    pub target_role: String,
    pub jd_summary: String,
    pub mode: String,
    pub total_rounds: i64,
}

pub struct NewRound {
    pub round_index: i64,
    pub question: String,
}

pub struct RoundEvaluation {
    pub answer: String,
    pub score: u8,
    pub feedback: String,
    pub improvement_tip: String,
    pub dimensions: Value,
    pub follow_up_question: String,
    pub follow_up_type: String,
    pub follow_up_reason: String,
    pub output_status: String,
    pub provider_id: String,
    pub model_id: String,
    pub prompt_version: String,
}

fn map_session(
    row: &sqlx::sqlite::SqliteRow,
    rounds: Vec<InterviewRound>,
) -> Result<InterviewSession, AppError> {
    Ok(InterviewSession {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        case_id: row
            .try_get("case_id")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        target_role: row
            .try_get("target_role")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        jd_summary: row
            .try_get("jd_summary")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        mode: row
            .try_get("mode")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        current_round: row
            .try_get("current_round")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        total_rounds: row
            .try_get("total_rounds")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        overall_score: row
            .try_get::<Option<i64>, _>("overall_score")
            .ok()
            .flatten()
            .map(|s| s as u8),
        score_source: row
            .try_get("score_source")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        rubric_key: row
            .try_get("rubric_key")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        rubric_version: row
            .try_get("rubric_version")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        evidence_group_id: super::opt_string(row, "evidence_group_id"),
        operation_id: super::opt_string(row, "operation_id"),
        provider_id: row.try_get("provider_id").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        question_prompt_version: row.try_get("question_prompt_version").unwrap_or_default(),
        evaluation_prompt_version: row.try_get("evaluation_prompt_version").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("面试数据读取失败。"))?,
        rounds,
    })
}

fn map_round(row: &sqlx::sqlite::SqliteRow) -> Result<InterviewRound, AppError> {
    let dimensions_raw: String = row
        .try_get("dimensions_json")
        .map_err(|_| AppError::database("面试轮次读取失败。"))?;
    Ok(InterviewRound {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        session_id: row
            .try_get("session_id")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        round_index: row
            .try_get("round_index")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        question: row
            .try_get("question")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        answer: row
            .try_get("answer")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        follow_up_question: row
            .try_get("follow_up_question")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        follow_up_type: row
            .try_get("follow_up_type")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        follow_up_reason: row
            .try_get("follow_up_reason")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        score: row
            .try_get::<i64, _>("score")
            .map_err(|_| AppError::database("面试轮次读取失败。"))? as u8,
        feedback: row
            .try_get("feedback")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        improvement_tip: row
            .try_get("improvement_tip")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        dimensions: serde_json::from_str(&dimensions_raw)
            .map_err(|_| AppError::new("DATABASE_ERROR", "面试维度数据损坏。"))?,
        output_status: row
            .try_get("output_status")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        provider_id: row.try_get("provider_id").unwrap_or_default(),
        model_id: row.try_get("model_id").unwrap_or_default(),
        prompt_version: row.try_get("prompt_version").unwrap_or_default(),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("面试轮次读取失败。"))?,
    })
}

async fn load_rounds(pool: &SqlitePool, session_id: &str) -> Result<Vec<InterviewRound>, AppError> {
    let rows = sqlx::query(
        "SELECT id, session_id, round_index, question, answer, follow_up_question,
                follow_up_type, follow_up_reason, score, feedback, improvement_tip,
                dimensions_json, output_status, provider_id, model_id, prompt_version,
                created_at, updated_at
         FROM interview_round WHERE session_id = ?1 ORDER BY round_index",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    rows.iter().map(map_round).collect()
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<InterviewSession>, AppError> {
    let row = sqlx::query(
        "SELECT id, case_id, target_role, jd_summary, mode, status, current_round, total_rounds,
                overall_score, score_source, rubric_key, rubric_version, evidence_group_id,
                operation_id, provider_id, model_id, question_prompt_version,
                evaluation_prompt_version, created_at, updated_at
         FROM interview_session WHERE id = ?1 AND owner_id = ?2",
    )
    .bind(id)
    .bind(OWNER_ID)
    .fetch_optional(pool)
    .await
    .map_err(map_sqlx)?;
    match row {
        Some(row) => {
            let rounds = load_rounds(pool, id).await?;
            Ok(Some(map_session(&row, rounds)?))
        }
        None => Ok(None),
    }
}

pub async fn list(pool: &SqlitePool, limit: i64) -> Result<Vec<InterviewSession>, AppError> {
    let rows = sqlx::query(
        "SELECT id, case_id, target_role, jd_summary, mode, status, current_round, total_rounds,
                overall_score, score_source, rubric_key, rubric_version, evidence_group_id,
                operation_id, provider_id, model_id, question_prompt_version,
                evaluation_prompt_version, created_at, updated_at
         FROM interview_session WHERE owner_id = ?1 ORDER BY created_at DESC LIMIT ?2",
    )
    .bind(OWNER_ID)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    let mut sessions = Vec::with_capacity(rows.len());
    for row in &rows {
        let id: String = row.get("id");
        let rounds = load_rounds(pool, &id).await?;
        sessions.push(map_session(row, rounds)?);
    }
    Ok(sessions)
}

pub async fn create(pool: &SqlitePool, input: &NewSession) -> Result<InterviewSession, AppError> {
    create_with_opening(pool, input, None).await
}

pub struct Opening<'a> {
    pub question: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
    pub prompt: &'a str,
}
pub async fn create_with_opening(
    pool: &SqlitePool,
    input: &NewSession,
    opening: Option<Opening<'_>>,
) -> Result<InterviewSession, AppError> {
    if !(1..=20).contains(&input.total_rounds) {
        return Err(AppError::validation("面试轮次必须在 1–20 之间。"));
    }
    if !["technical", "hr", "pressure", "mixed"].contains(&input.mode.as_str()) {
        return Err(AppError::validation("不支持的面试模式。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO interview_session(id, owner_id, case_id, target_role, jd_summary, mode, status,
             current_round, total_rounds, score_source, rubric_key, rubric_version, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', 0, ?7, 'rust_scoring', 'interview.v1', '1', ?8, ?8)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(&input.case_id)
    .bind(&input.target_role)
    .bind(&input.jd_summary)
    .bind(&input.mode)
    .bind(input.total_rounds)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    if let Some(first) = opening {
        if first.question.trim().is_empty() {
            return Err(AppError::validation("面试问题不能为空。"));
        }
        sqlx::query("UPDATE interview_session SET provider_id=?,model_id=?,question_prompt_version=? WHERE id=?")
            .bind(first.provider).bind(first.model).bind(first.prompt).bind(&id).execute(&mut *tx).await.map_err(map_sqlx)?;
        sqlx::query("INSERT INTO interview_round(id,session_id,round_index,question,created_at,updated_at,provider_id,model_id,prompt_version)
          VALUES(?1,?2,0,?3,?4,?4,?5,?6,?7)")
          .bind(uuid::Uuid::new_v4().to_string()).bind(&id).bind(first.question.trim()).bind(&now)
          .bind(first.provider).bind(first.model).bind(first.prompt).execute(&mut *tx).await.map_err(map_sqlx)?;
    }
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, &id)
        .await?
        .ok_or_else(|| AppError::internal("面试会话写入后无法读取。"))
}

/// 记录面试会话的模型/Prompt 来源。轮次级来源在 `evaluate_round` 内写入。
pub async fn set_session_provenance(
    pool: &SqlitePool,
    session_id: &str,
    provider_id: &str,
    model_id: &str,
    question_prompt_version: &str,
    evaluation_prompt_version: &str,
) -> Result<(), AppError> {
    let affected = sqlx::query(
        "UPDATE interview_session SET provider_id = ?1, model_id = ?2,
             question_prompt_version = ?3, evaluation_prompt_version = ?4, updated_at = ?5
         WHERE id = ?6 AND owner_id = ?7",
    )
    .bind(provider_id)
    .bind(model_id)
    .bind(question_prompt_version)
    .bind(evaluation_prompt_version)
    .bind(now_iso())
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "面试会话不存在。"));
    }
    Ok(())
}

pub async fn add_round(
    pool: &SqlitePool,
    session_id: &str,
    input: &NewRound,
) -> Result<InterviewRound, AppError> {
    if input.question.trim().is_empty() {
        return Err(AppError::validation("面试问题不能为空。"));
    }
    let session = get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "面试会话不存在。"))?;
    if session.status != "active" {
        return Err(AppError::conflict("面试会话已结束，不能再添加轮次。"));
    }
    if input.round_index != session.current_round {
        return Err(AppError::conflict("轮次顺序不一致，请刷新后重试。"));
    }
    if input.round_index >= session.total_rounds {
        return Err(AppError::validation("已达到面试总轮次。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    let mut tx = pool.begin().await.map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO interview_round(id, session_id, round_index, question, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
    )
    .bind(&id)
    .bind(session_id)
    .bind(input.round_index)
    .bind(input.question.trim())
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query("UPDATE interview_session SET updated_at = ?1 WHERE id = ?2 AND owner_id = ?3")
        .bind(&now)
        .bind(session_id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    let rounds = load_rounds(pool, session_id).await?;
    rounds
        .into_iter()
        .find(|round| round.id == id)
        .ok_or_else(|| AppError::internal("面试轮次写入后无法读取。"))
}

pub async fn evaluate_round(
    pool: &SqlitePool,
    session_id: &str,
    round_index: i64,
    evaluation: &RoundEvaluation,
) -> Result<InterviewSession, AppError> {
    if evaluation.output_status != "complete" {
        return Err(AppError::new(
            "AI_OUTPUT_INCOMPLETE",
            "模型输出未确认完整，本轮评分未写入。",
        ));
    }
    if evaluation.answer.trim().is_empty() {
        return Err(AppError::validation("面试回答不能为空。"));
    }
    if evaluation.score > 100 {
        return Err(AppError::validation("轮次分数必须在 0–100 之间。"));
    }
    let session = get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "面试会话不存在。"))?;
    if session.status != "active" {
        return Err(AppError::conflict("面试会话已结束，不能提交回答。"));
    }
    let next_round = round_index + 1;
    let now = now_iso();
    let dimensions = serde_json::to_string(&evaluation.dimensions)
        .map_err(|_| AppError::internal("面试维度序列化失败。"))?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    let affected = sqlx::query(
        "UPDATE interview_round SET answer = ?1, score = ?2, feedback = ?3, improvement_tip = ?4,
             dimensions_json = ?5, follow_up_question = ?6, follow_up_type = ?7,
             follow_up_reason = ?8, output_status = ?9, provider_id = ?10, model_id = ?11,
             prompt_version = ?12, updated_at = ?13
         WHERE session_id = ?14 AND round_index = ?15 AND trim(answer) = ''
           AND EXISTS(SELECT 1 FROM interview_session s WHERE s.id = ?14
               AND s.owner_id = ?16 AND s.status = 'active' AND s.current_round = ?15)",
    )
    .bind(&evaluation.answer)
    .bind(i64::from(evaluation.score))
    .bind(&evaluation.feedback)
    .bind(&evaluation.improvement_tip)
    .bind(&dimensions)
    .bind(&evaluation.follow_up_question)
    .bind(&evaluation.follow_up_type)
    .bind(&evaluation.follow_up_reason)
    .bind(&evaluation.output_status)
    .bind(&evaluation.provider_id)
    .bind(&evaluation.model_id)
    .bind(&evaluation.prompt_version)
    .bind(&now)
    .bind(session_id)
    .bind(round_index)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("面试状态或轮次已更改，请刷新后重试。"));
    }
    if next_round < session.total_rounds && !evaluation.follow_up_question.trim().is_empty() {
        sqlx::query(
            "INSERT INTO interview_round(id, session_id, round_index, question, provider_id,
                 model_id, prompt_version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(session_id)
        .bind(next_round)
        .bind(evaluation.follow_up_question.trim())
        .bind(&evaluation.provider_id)
        .bind(&evaluation.model_id)
        .bind(&evaluation.prompt_version)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }
    sqlx::query(
        "UPDATE interview_session SET current_round = ?1, updated_at = ?2 WHERE id = ?3 AND owner_id = ?4",
    )
    .bind(next_round.min(session.total_rounds))
    .bind(&now)
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)?;
    get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::internal("面试会话更新后无法读取。"))
}

pub async fn pause(pool: &SqlitePool, session_id: &str) -> Result<InterviewSession, AppError> {
    set_status(pool, session_id, "paused").await
}

pub async fn resume(pool: &SqlitePool, session_id: &str) -> Result<InterviewSession, AppError> {
    set_status(pool, session_id, "active").await
}

async fn set_status(
    pool: &SqlitePool,
    session_id: &str,
    status: &str,
) -> Result<InterviewSession, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE interview_session SET status = ?1, updated_at = ?2
         WHERE id = ?3 AND owner_id = ?4 AND status IN ('active', 'paused')",
    )
    .bind(status)
    .bind(&now)
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("面试会话已结束或不存在。"));
    }
    get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::internal("面试状态更新后无法读取。"))
}

pub async fn abort(pool: &SqlitePool, session_id: &str) -> Result<InterviewSession, AppError> {
    let now = now_iso();
    let affected = sqlx::query(
        "UPDATE interview_session SET status = 'aborted', updated_at = ?1
         WHERE id = ?2 AND owner_id = ?3 AND status IN ('active', 'paused')",
    )
    .bind(&now)
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("面试会话已结束或不存在。"));
    }
    get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::internal("面试状态更新后无法读取。"))
}

/// 确定性完成：总分由调用方（Rust Scoring Engine）计算后传入。
/// 幂等：重复完成返回原会话，不新增证据组/证据/历史。
pub async fn complete(
    pool: &SqlitePool,
    session_id: &str,
    overall_score: u8,
) -> Result<InterviewSession, AppError> {
    if overall_score > 100 {
        return Err(AppError::validation("面试总分必须在 0–100 之间。"));
    }
    let session = get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "面试会话不存在。"))?;
    if session.status == "completed" {
        return Ok(session);
    }
    if session.status == "aborted" {
        return Err(AppError::conflict("已中止的面试不能完成。"));
    }
    if session
        .rounds
        .iter()
        .any(|round| round.answer.trim().is_empty())
    {
        return Err(AppError::validation("仍有未回答的面试轮次。"));
    }
    let operation_id = format!("interview-complete:{session_id}");
    let group_id = format!("evidence-group:{session_id}");
    let now = now_iso();
    let mut tx = pool.begin().await.map_err(map_sqlx)?;

    // 证据组与 operation 幂等键：唯一约束保证并发/重复完成只产生一组。
    sqlx::query(
        "INSERT INTO evidence_group(group_id, owner_id, source_kind, source_id, operation_id, created_at)
         VALUES (?1, ?2, 'interview', ?3, ?4, ?5)
         ON CONFLICT(operation_id) DO NOTHING",
    )
    .bind(&group_id)
    .bind(OWNER_ID)
    .bind(session_id)
    .bind(&operation_id)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let group_id: String =
        sqlx::query_scalar("SELECT group_id FROM evidence_group WHERE operation_id = ?1")
            .bind(&operation_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(map_sqlx)?;

    let affected = sqlx::query(
        "UPDATE interview_session SET status = 'completed', overall_score = ?1,
             evidence_group_id = ?2, operation_id = ?3, updated_at = ?4
         WHERE id = ?5 AND owner_id = ?6 AND status IN ('active', 'paused')",
    )
    .bind(i64::from(overall_score))
    .bind(&group_id)
    .bind(&operation_id)
    .bind(&now)
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        // 并发完成：另一个事务已先完成，读取结果并回滚本轮写入。
        tx.rollback().await.map_err(map_sqlx)?;
        let current = get(pool, session_id)
            .await?
            .ok_or_else(|| AppError::new("NOT_FOUND", "面试会话不存在。"))?;
        if current.status == "completed" {
            return Ok(current);
        }
        return Err(AppError::conflict("面试会话状态已变化，请刷新后重试。"));
    }

    for round in &session.rounds {
        let attempt = format!("session:{session_id}:round:{}", round.round_index);
        sqlx::query(
            "INSERT INTO evidence_chain(id, owner_id, case_id, task_id, evidence_group_id, dimension,
                 score, evidence, feedback, improvement, question_fingerprint, attempt_fingerprint,
                 attempt_kind, source_kind, score_source, rubric_key, rubric_version,
                 question_text, answer_excerpt, operation_id, memory_status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'interview', ?6, ?7, ?8, ?9, ?10, ?11, 'interview',
                 'interview', 'rust_scoring', 'interview.v1', '1', ?12, ?13, ?14, 'active', ?15)
             ON CONFLICT(owner_id, task_id, attempt_fingerprint) DO NOTHING",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(OWNER_ID)
        .bind(&session.case_id)
        .bind(session_id)
        .bind(&group_id)
        .bind(i64::from(round.score))
        .bind(&round.feedback)
        .bind(&round.feedback)
        .bind(&round.improvement_tip)
        .bind(format!("question:{}:{}", session_id, round.round_index))
        .bind(attempt)
        .bind(&round.question)
        .bind(round.answer.chars().take(280).collect::<String>())
        .bind(&operation_id)
        .bind(&now)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    }

    let history_id = uuid::Uuid::new_v4().to_string();
    let detail = serde_json::json!({
        "sessionId": session_id,
        "mode": session.mode,
        "overallScore": overall_score,
        "evidenceGroupId": group_id,
        "operationId": operation_id,
    });
    sqlx::query(
        "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json, created_at)
         VALUES (?1, ?2, 'interview', ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(&history_id)
    .bind(OWNER_ID)
    .bind(format!("模拟面试 · {}", session.target_role))
    .bind(format!("完成 {} 轮模拟面试。", session.rounds.len()))
    .bind(i64::from(overall_score))
    .bind(serde_json::to_string(&detail).unwrap_or_else(|_| "{}".into()))
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    sqlx::query(
        "UPDATE interview_session SET history_record_id = ?1 WHERE id = ?2 AND owner_id = ?3",
    )
    .bind(&history_id)
    .bind(session_id)
    .bind(OWNER_ID)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    tx.commit().await.map_err(map_sqlx)?;
    get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::internal("面试完成结果无法读取。"))
}

/// 确定性面试总分：各轮平均分，四舍五入。
pub fn deterministic_total(rounds: &[InterviewRound]) -> u8 {
    if rounds.is_empty() {
        return 0;
    }
    let sum: u32 = rounds.iter().map(|round| u32::from(round.score)).sum();
    ((sum as f64) / (rounds.len() as f64))
        .round()
        .clamp(0.0, 100.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn session() -> NewSession {
        NewSession {
            case_id: String::new(),
            target_role: "后端工程师".into(),
            jd_summary: "Rust 后端".into(),
            mode: "technical".into(),
            total_rounds: 2,
        }
    }

    async fn answered_session(db: &Database) -> InterviewSession {
        let created = create(db.pool(), &session()).await.unwrap();
        add_round(
            db.pool(),
            &created.id,
            &NewRound {
                round_index: 0,
                question: "介绍项目".into(),
            },
        )
        .await
        .unwrap();
        let scored = evaluate_round(
            db.pool(),
            &created.id,
            0,
            &RoundEvaluation {
                answer: "我负责订单系统。".into(),
                score: 80,
                feedback: "结构清晰".into(),
                improvement_tip: "补充指标".into(),
                dimensions: serde_json::json!({"logic": 80}),
                follow_up_question: "库存一致性如何保证？".into(),
                follow_up_type: "deepen".into(),
                follow_up_reason: "验证深度".into(),
                output_status: "complete".into(),
                provider_id: "test".into(),
                model_id: "test-model".into(),
                prompt_version: "interview-evaluation-v1".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(scored.rounds[1].question, "库存一致性如何保证？");
        evaluate_round(
            db.pool(),
            &created.id,
            1,
            &RoundEvaluation {
                answer: "使用事务与幂等键。".into(),
                score: 60,
                feedback: "回答偏短".into(),
                improvement_tip: "展开方案".into(),
                dimensions: serde_json::json!({"logic": 60}),
                follow_up_question: String::new(),
                follow_up_type: "none".into(),
                follow_up_reason: String::new(),
                output_status: "complete".into(),
                provider_id: "test".into(),
                model_id: "test-model".into(),
                prompt_version: "interview-evaluation-v1".into(),
            },
        )
        .await
        .unwrap();
        get(db.pool(), &created.id).await.unwrap().unwrap()
    }

    #[tokio::test]
    async fn round_state_machine_and_duplicate_guard() {
        let db = Database::open_in_memory().await.unwrap();
        let session = answered_session(&db).await;
        assert_eq!(session.rounds.len(), 2);
        assert_eq!(deterministic_total(&session.rounds), 70);
        let duplicate = add_round(
            db.pool(),
            &session.id,
            &NewRound {
                round_index: 1,
                question: "重复".into(),
            },
        )
        .await
        .unwrap_err();
        assert_eq!(duplicate.code, "CONFLICT");
    }

    #[tokio::test]
    async fn completion_is_idempotent_and_creates_single_evidence_group() {
        let db = Database::open_in_memory().await.unwrap();
        let session = answered_session(&db).await;
        let first = complete(db.pool(), &session.id, 70).await.unwrap();
        assert_eq!(first.status, "completed");
        let evidence_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM evidence_chain")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(evidence_count, 2);
        let second = complete(db.pool(), &session.id, 70).await.unwrap();
        assert_eq!(second.status, "completed");
        let evidence_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM evidence_chain")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(evidence_count, 2);
        let history_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM history_record")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(history_count, 1);
    }

    #[tokio::test]
    async fn incomplete_session_cannot_complete() {
        let db = Database::open_in_memory().await.unwrap();
        let created = create(db.pool(), &session()).await.unwrap();
        add_round(
            db.pool(),
            &created.id,
            &NewRound {
                round_index: 0,
                question: "Q".into(),
            },
        )
        .await
        .unwrap();
        let err = complete(db.pool(), &created.id, 50).await.unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
    }
}
