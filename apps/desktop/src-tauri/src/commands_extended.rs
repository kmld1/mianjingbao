//! G5–G7 Commands：面试、训练、长期记忆与域内教练。

use serde::Deserialize;
use serde_json::Value;
use tauri::State;

use crate::AppState;
use crate::db::models::{
    GrowthSnapshot, InterviewSession, MemoryItem, ReportDocument, TrainingTask, WeaknessAssessment,
};
use crate::error::AppError;
use crate::services::agent;
use crate::services::interview::{self, CreateInterviewInput, SubmitAnswerInput};
use crate::services::memory::{self, ProposeMemoryInput};
use crate::services::reports;
use crate::services::training::{
    self, CreateTaskInput, EvaluateTaskInput, GenerateTasksInput, GenerateVariantInput,
};

/* --------------------------------------------------------------- 模拟面试 */

#[tauri::command]
pub async fn create_interview(
    state: State<'_, AppState>,
    input: CreateInterviewInput,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    let cancel = state.register_analysis_cancel("interview:new")?;
    interview::create_interview(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn submit_interview_answer(
    state: State<'_, AppState>,
    input: SubmitAnswerInput,
) -> Result<InterviewSession, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    let _round = state
        .register_analysis_cancel(&format!("round:{}:{}", input.session_id, input.round_index))?;
    interview::submit_answer(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn complete_interview(
    state: State<'_, AppState>,
    id: String,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    let locale = state.locale();
    interview::complete_interview(db.pool(), Some(&db.reports_dir()), &id, locale).await
}

#[tauri::command]
pub async fn get_interview_report(
    state: State<'_, AppState>,
    id: String,
) -> Result<ReportDocument, AppError> {
    let db = state.db().await?;
    let locale = state.locale();
    reports::ensure_interview_report(db.pool(), &db.reports_dir(), &id, locale).await
}

#[tauri::command]
pub async fn pause_interview(
    state: State<'_, AppState>,
    id: String,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    interview::pause_interview(db.pool(), &id).await
}

#[tauri::command]
pub async fn resume_interview(
    state: State<'_, AppState>,
    id: String,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    interview::resume_interview(db.pool(), &id).await
}

#[tauri::command]
pub async fn abort_interview(
    state: State<'_, AppState>,
    id: String,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    interview::abort_interview(db.pool(), &id).await
}

#[tauri::command]
pub async fn list_interviews(
    state: State<'_, AppState>,
) -> Result<Vec<InterviewSession>, AppError> {
    let db = state.db().await?;
    interview::list_interviews(db.pool()).await
}

#[tauri::command]
pub async fn get_interview(
    state: State<'_, AppState>,
    id: String,
) -> Result<InterviewSession, AppError> {
    let db = state.db().await?;
    interview::get_interview(db.pool(), &id).await
}

#[tauri::command]
pub async fn compare_interviews(
    state: State<'_, AppState>,
    from_id: String,
    to_id: String,
) -> Result<Value, AppError> {
    let db = state.db().await?;
    interview::compare_sessions(db.pool(), &from_id, &to_id).await
}

/* ------------------------------------------------------------------ 训练 */

#[tauri::command]
pub async fn list_training_tasks(
    state: State<'_, AppState>,
    status: Option<String>,
) -> Result<Vec<TrainingTask>, AppError> {
    let db = state.db().await?;
    training::list_tasks(
        db.pool(),
        status.as_deref().filter(|value| !value.is_empty()),
    )
    .await
}

#[tauri::command]
pub async fn get_training_task(
    state: State<'_, AppState>,
    id: String,
) -> Result<TrainingTask, AppError> {
    let db = state.db().await?;
    training::get_task(db.pool(), &id).await
}

#[tauri::command]
pub async fn create_training_task(
    state: State<'_, AppState>,
    input: CreateTaskInput,
    gap_result_id: Option<String>,
) -> Result<TrainingTask, AppError> {
    let db = state.db().await?;
    training::create_task(db.pool(), &input, gap_result_id.as_deref()).await
}

#[tauri::command]
pub async fn start_training_task(
    state: State<'_, AppState>,
    id: String,
) -> Result<TrainingTask, AppError> {
    let db = state.db().await?;
    training::start_task(db.pool(), &id).await
}

#[tauri::command]
pub async fn evaluate_training_task(
    state: State<'_, AppState>,
    input: EvaluateTaskInput,
) -> Result<TrainingTask, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    let locale = state.locale();
    let _task = state.register_analysis_cancel(&format!("training:{}", input.task_id))?;
    training::evaluate_task(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
        Some(&db.reports_dir()),
        locale,
    )
    .await
}

#[tauri::command]
pub async fn get_training_report(
    state: State<'_, AppState>,
    id: String,
) -> Result<ReportDocument, AppError> {
    let db = state.db().await?;
    let locale = state.locale();
    reports::ensure_training_report(db.pool(), &db.reports_dir(), &id, locale).await
}

#[tauri::command]
pub async fn generate_training_tasks(
    state: State<'_, AppState>,
    input: GenerateTasksInput,
) -> Result<training::GenerateTasksOutcome, AppError> {
    let db = state.db().await?;
    training::generate_tasks(db.pool(), &input).await
}

#[tauri::command]
pub async fn create_growth_snapshot(
    state: State<'_, AppState>,
    period: Option<String>,
) -> Result<GrowthSnapshot, AppError> {
    let db = state.db().await?;
    training::create_snapshot(db.pool(), period.as_deref()).await
}

#[tauri::command]
pub async fn list_growth_snapshots(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<GrowthSnapshot>, AppError> {
    let db = state.db().await?;
    training::list_snapshots(db.pool(), limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn compare_growth_snapshots(
    state: State<'_, AppState>,
    from_id: String,
    to_id: String,
) -> Result<Value, AppError> {
    let db = state.db().await?;
    training::compare_snapshots(db.pool(), &from_id, &to_id).await
}

#[tauri::command]
pub async fn retest_training_task(
    state: State<'_, AppState>,
    parent_id: String,
) -> Result<TrainingTask, AppError> {
    let db = state.db().await?;
    training::retest_task(db.pool(), &parent_id).await
}

#[tauri::command]
pub async fn generate_training_variant(
    state: State<'_, AppState>,
    input: GenerateVariantInput,
) -> Result<TrainingTask, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    training::generate_variant(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn list_skills(state: State<'_, AppState>) -> Result<Vec<SkillRow>, AppError> {
    let db = state.db().await?;
    Ok(training::list_skills(db.pool())
        .await?
        .into_iter()
        .map(|(skill_key, score, level, evidence_count)| SkillRow {
            skill_key,
            score,
            level,
            evidence_count,
        })
        .collect())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRow {
    pub skill_key: String,
    pub score: u8,
    pub level: String,
    pub evidence_count: i64,
}

/* -------------------------------------------------------------- 长期记忆 */

#[tauri::command]
pub async fn list_memories(
    state: State<'_, AppState>,
    status: Option<String>,
    layer: Option<String>,
) -> Result<Vec<MemoryItem>, AppError> {
    let db = state.db().await?;
    memory::list_memories(
        db.pool(),
        status.as_deref().filter(|value| !value.is_empty()),
        layer.as_deref().filter(|value| !value.is_empty()),
    )
    .await
}

#[tauri::command]
pub async fn propose_memory(
    state: State<'_, AppState>,
    input: ProposeMemoryInput,
) -> Result<MemoryItem, AppError> {
    if input.source_kind == "agent-tool" {
        return Err(AppError::validation("工具证据来源由运行时分配。"));
    }
    let db = state.db().await?;
    memory::propose_memory(db.pool(), &input).await
}

#[tauri::command]
pub async fn confirm_memory(
    state: State<'_, AppState>,
    id: String,
) -> Result<MemoryItem, AppError> {
    let db = state.db().await?;
    memory::confirm_memory(db.pool(), &id).await
}

#[tauri::command]
pub async fn correct_memory(
    state: State<'_, AppState>,
    id: String,
    content: String,
) -> Result<MemoryItem, AppError> {
    let db = state.db().await?;
    memory::correct_memory(db.pool(), &id, &content).await
}

#[tauri::command]
pub async fn dispute_memory(
    state: State<'_, AppState>,
    id: String,
) -> Result<MemoryItem, AppError> {
    let db = state.db().await?;
    memory::dispute_memory(db.pool(), &id).await
}

#[tauri::command]
pub async fn pause_memory(state: State<'_, AppState>, id: String) -> Result<MemoryItem, AppError> {
    let db = state.db().await?;
    memory::pause_memory(db.pool(), &id).await
}

#[tauri::command]
pub async fn delete_memory(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    memory::delete_memory(db.pool(), &id).await
}

#[tauri::command]
pub async fn search_memories(
    state: State<'_, AppState>,
    query: String,
    include_candidates: Option<bool>,
) -> Result<Vec<MemoryItem>, AppError> {
    let db = state.db().await?;
    memory::search_memories(db.pool(), &query, include_candidates.unwrap_or(true)).await
}

#[tauri::command]
pub async fn assess_weakness(
    state: State<'_, AppState>,
    skill_key: String,
) -> Result<WeaknessAssessment, AppError> {
    let db = state.db().await?;
    memory::assess_weakness(db.pool(), &skill_key).await
}

#[tauri::command]
pub async fn coach_context(state: State<'_, AppState>) -> Result<Value, AppError> {
    let db = state.db().await?;
    let case_id = crate::services::adaptive::current(db.pool()).await?;
    crate::services::adaptive::context(db.pool(), &case_id, "").await
}

/* ---------------------------------------------------------------- 教练 */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachCommandInput {
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[tauri::command]
pub async fn coach(
    state: State<'_, AppState>,
    input: CoachCommandInput,
) -> Result<Value, AppError> {
    let cancel =
        state.register_analysis_cancel(input.request_id.as_deref().unwrap_or("coach:answer"))?;
    let db = state.db().await?;
    agent::coach(
        db.pool(),
        &state.secrets_for(&db).await?,
        &agent::CoachInput {
            provider_id: input.provider_id,
            goal: input.goal,
        },
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub fn agent_tools() -> Vec<&'static str> {
    agent::TOOL_WHITELIST.to_vec()
}

#[tauri::command]
pub async fn agent_start_run(state: State<'_, AppState>, goal: String) -> Result<String, AppError> {
    let db = state.db().await?;
    agent::start_run(db.pool(), &goal).await
}

#[tauri::command]
pub async fn agent_call_tool(
    state: State<'_, AppState>,
    run_id: String,
    tool_name: String,
    args: Value,
) -> Result<Value, AppError> {
    let _guard = state.library_transition.lock().await;
    let db = state.db().await?;
    agent::call_tool(db.pool(), &run_id, &tool_name, args).await
}
