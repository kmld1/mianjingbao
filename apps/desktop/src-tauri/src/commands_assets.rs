//! F27–F33 / F43 / F47–F51 准备资产 Commands。

use serde::Deserialize;
use serde_json::Value;
use tauri::State;

use crate::AppState;
use crate::db::models::{MemoryItem, TrainingTask};
use crate::db::repo::assets::{
    self, CompanyProfile, EvidenceOption, FailureDebrief, InterviewOutcome, LegacyLocalImport,
    ReadinessSnapshot, RoleTask, SaveCompanyInput, SaveDebriefInput, SaveOutcomeInput,
    SaveSprintInput, SaveStarStoryInput, SprintPlan, StarStory,
};
use crate::db::repo::insights::{self, ActivityInsights, ProgressInsights};
use crate::db::repo::memory;
use crate::db::repo::role_task::{self as role_task_repo, RoleTaskResultView};
use crate::error::AppError;
use crate::services::preparation_ai::{
    self, GenerateCompanyInput, GenerateDebriefInput, GenerateSprintInput,
};
use crate::services::role_task::{
    self as role_task_service, EvaluateRoleTaskInput, EvaluateRoleTaskOutcome,
};
use crate::services::star::{self, GenerateStarInput};

/* --------------------------------------------------------------- 冲刺计划 */

#[tauri::command]
pub async fn list_sprint_plans(state: State<'_, AppState>) -> Result<Vec<SprintPlan>, AppError> {
    let db = state.db().await?;
    assets::list_sprints(db.pool()).await
}

#[tauri::command]
pub async fn save_sprint_plan(
    state: State<'_, AppState>,
    input: SaveSprintInput,
) -> Result<SprintPlan, AppError> {
    let db = state.db().await?;
    assets::save_sprint(db.pool(), &input).await
}

#[tauri::command]
pub async fn generate_sprint_plan(
    state: State<'_, AppState>,
    input: GenerateSprintInput,
) -> Result<SprintPlan, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    preparation_ai::generate_sprint(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

/* -------------------------------------------------- 面试结果 / 失败复盘 */

#[tauri::command]
pub async fn list_interview_outcomes(
    state: State<'_, AppState>,
) -> Result<Vec<InterviewOutcome>, AppError> {
    let db = state.db().await?;
    assets::list_outcomes(db.pool()).await
}

#[tauri::command]
pub async fn save_interview_outcome(
    state: State<'_, AppState>,
    input: SaveOutcomeInput,
) -> Result<InterviewOutcome, AppError> {
    let db = state.db().await?;
    assets::save_outcome(db.pool(), &input).await
}

#[tauri::command]
pub async fn delete_interview_outcome(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let db = state.db().await?;
    assets::delete_outcome(db.pool(), &id).await
}

#[tauri::command]
pub async fn list_failure_debriefs(
    state: State<'_, AppState>,
) -> Result<Vec<FailureDebrief>, AppError> {
    let db = state.db().await?;
    assets::list_debriefs(db.pool()).await
}

#[tauri::command]
pub async fn save_failure_debrief(
    state: State<'_, AppState>,
    input: SaveDebriefInput,
) -> Result<FailureDebrief, AppError> {
    let db = state.db().await?;
    assets::save_debrief(db.pool(), &input).await
}

#[tauri::command]
pub async fn generate_failure_debrief(
    state: State<'_, AppState>,
    input: GenerateDebriefInput,
) -> Result<FailureDebrief, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    preparation_ai::generate_debrief(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebriefMemoryInput {
    pub id: String,
}

/// F50：只把用户明确写下的复盘结论作为候选记忆；用户确认后才影响推荐。
#[tauri::command]
pub async fn list_active_evidence(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<EvidenceOption>, AppError> {
    let db = state.db().await?;
    assets::list_active_evidence(db.pool(), limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn propose_debrief_memory(
    state: State<'_, AppState>,
    input: DebriefMemoryInput,
) -> Result<MemoryItem, AppError> {
    let db = state.db().await?;
    memory::create_debrief_candidate(db.pool(), &input.id).await
}

/* --------------------------------------------------------------- 岗位任务 */

#[tauri::command]
pub async fn list_role_tasks(state: State<'_, AppState>) -> Result<Vec<RoleTask>, AppError> {
    let db = state.db().await?;
    assets::list_role_tasks(db.pool()).await
}

#[tauri::command]
pub async fn get_role_task(state: State<'_, AppState>, id: String) -> Result<RoleTask, AppError> {
    let db = state.db().await?;
    assets::get_role_task(db.pool(), &id).await
}

#[tauri::command]
pub async fn delete_role_task(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    assets::delete_role_task(db.pool(), &id).await
}

#[tauri::command]
pub async fn list_role_task_results(
    state: State<'_, AppState>,
    role_task_id: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<RoleTaskResultView>, AppError> {
    let db = state.db().await?;
    role_task_repo::list_results(
        db.pool(),
        role_task_id.as_deref().filter(|value| !value.is_empty()),
        limit.unwrap_or(50),
    )
    .await
}

#[tauri::command]
pub async fn start_role_task(
    state: State<'_, AppState>,
    id: String,
    locale: Option<String>,
) -> Result<TrainingTask, AppError> {
    let db = state.db().await?;
    let locale = locale
        .as_deref()
        .filter(|value| *value == "en" || *value == "zh-CN")
        .unwrap_or("zh-CN");
    role_task_repo::start_session(db.pool(), &id, locale).await
}

#[tauri::command]
pub async fn evaluate_role_task(
    state: State<'_, AppState>,
    input: EvaluateRoleTaskInput,
) -> Result<EvaluateRoleTaskOutcome, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    role_task_service::evaluate(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
        Some(&db.reports_dir()),
    )
    .await
}

/* -------------------------------------------------------------- 公司风格 */

#[tauri::command]
pub async fn list_company_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<CompanyProfile>, AppError> {
    let db = state.db().await?;
    assets::list_companies(db.pool()).await
}

#[tauri::command]
pub async fn save_company_profile(
    state: State<'_, AppState>,
    input: SaveCompanyInput,
) -> Result<CompanyProfile, AppError> {
    let db = state.db().await?;
    assets::save_company(db.pool(), &input).await
}

#[tauri::command]
pub async fn generate_company_profile(
    state: State<'_, AppState>,
    input: GenerateCompanyInput,
) -> Result<CompanyProfile, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    preparation_ai::generate_company(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

/* ------------------------------------------------------------ STAR 故事 */

#[tauri::command]
pub async fn list_star_stories(state: State<'_, AppState>) -> Result<Vec<StarStory>, AppError> {
    let db = state.db().await?;
    assets::list_stories(db.pool()).await
}

#[tauri::command]
pub async fn save_star_story(
    state: State<'_, AppState>,
    input: SaveStarStoryInput,
) -> Result<StarStory, AppError> {
    let db = state.db().await?;
    assets::save_story(db.pool(), &input).await
}

#[tauri::command]
pub async fn delete_star_story(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    assets::delete_story(db.pool(), &id).await
}

#[tauri::command]
pub async fn generate_star_story(
    state: State<'_, AppState>,
    input: GenerateStarInput,
) -> Result<StarStory, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    star::generate_star(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

/* --------------------------------------------------------------- 准备度 */

#[tauri::command]
pub async fn compute_readiness(state: State<'_, AppState>) -> Result<ReadinessSnapshot, AppError> {
    let db = state.db().await?;
    assets::compute_readiness(db.pool()).await
}

#[tauri::command]
pub async fn list_readiness_snapshots(
    state: State<'_, AppState>,
) -> Result<Vec<ReadinessSnapshot>, AppError> {
    let db = state.db().await?;
    assets::list_readiness(db.pool()).await
}

/* ------------------------------------------------- 旧 localStorage 导入 */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLegacyLocalInput {
    pub kind: String,
    #[serde(default)]
    pub file_name: String,
    pub payload: Value,
}

#[tauri::command]
pub async fn import_legacy_local(
    state: State<'_, AppState>,
    input: ImportLegacyLocalInput,
) -> Result<LegacyLocalImport, AppError> {
    let db = state.db().await?;
    assets::import_local(db.pool(), &input.kind, &input.file_name, &input.payload).await
}

#[tauri::command]
pub async fn list_legacy_local_imports(
    state: State<'_, AppState>,
) -> Result<Vec<LegacyLocalImport>, AppError> {
    let db = state.db().await?;
    assets::list_local(db.pool()).await
}

#[tauri::command]
pub async fn get_activity_insights(
    state: State<'_, AppState>,
    days: Option<u64>,
) -> Result<ActivityInsights, AppError> {
    let db = state.db().await?;
    insights::activity(db.pool(), days).await
}

#[tauri::command]
pub async fn get_progress_insights(
    state: State<'_, AppState>,
    days: Option<u64>,
    page: i64,
) -> Result<ProgressInsights, AppError> {
    let db = state.db().await?;
    insights::progress(db.pool(), days, page).await
}

/// 对已导入的资料库，把 legacy_archive 中的旧能力投影到新版准备资产表。
#[tauri::command]
pub async fn project_legacy_assets(state: State<'_, AppState>) -> Result<Value, AppError> {
    let db = state.db().await?;
    let mut tx = db.pool().begin().await.map_err(crate::db::map_sqlx)?;
    let counts = crate::migration::assets::project_legacy_assets(&mut tx).await?;
    tx.commit().await.map_err(crate::db::map_sqlx)?;
    Ok(counts)
}
