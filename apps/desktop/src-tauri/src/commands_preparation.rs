//! G4 准备资产 Commands：今日任务、面试结果、岗位任务、公司风格、STAR 故事、
//! 职业目标与准备度。Commands 只做参数校验与仓储调用，业务规则在 Repository/Service。

use serde_json::Value;
use tauri::State;

use crate::AppState;
use crate::db::models::{Mission, SaveMissionInput};
use crate::db::repo;
use crate::db::repo::career::{CareerGoal, SaveCareerGoalInput};
use crate::db::repo::event_log::{EventLogEntry, EventLogExport, EventLogFilter};
use crate::error::AppError;

/* ------------------------------------------------------------ F24 今日任务 */

#[tauri::command]
pub async fn get_today_mission(state: State<'_, AppState>) -> Result<Option<Mission>, AppError> {
    let db = state.db().await?;
    repo::mission::get_by_date(db.pool(), &repo::mission::today()).await
}

#[tauri::command]
pub async fn get_mission(state: State<'_, AppState>, id: String) -> Result<Mission, AppError> {
    let db = state.db().await?;
    repo::mission::get(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "今日任务不存在。"))
}

#[tauri::command]
pub async fn list_missions(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<Mission>, AppError> {
    let db = state.db().await?;
    repo::mission::list(db.pool(), limit.unwrap_or(30)).await
}

#[tauri::command]
pub async fn save_mission(
    state: State<'_, AppState>,
    input: SaveMissionInput,
) -> Result<Mission, AppError> {
    let db = state.db().await?;
    repo::mission::save(db.pool(), &input).await
}

#[tauri::command]
pub async fn create_suggested_mission(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<Mission, AppError> {
    let db = state.db().await?;
    repo::mission::create_suggested(db.pool(), date.as_deref()).await
}

#[tauri::command]
pub async fn set_mission_step_status(
    state: State<'_, AppState>,
    id: String,
    status: String,
) -> Result<Mission, AppError> {
    let db = state.db().await?;
    repo::mission::set_step_status(db.pool(), &id, &status).await
}

/* ------------------------------------------------------------ F31 职业目标 */

#[tauri::command]
pub async fn list_career_goals(state: State<'_, AppState>) -> Result<Vec<CareerGoal>, AppError> {
    let db = state.db().await?;
    repo::career::list(db.pool()).await
}

#[tauri::command]
pub async fn save_career_goal(
    state: State<'_, AppState>,
    input: SaveCareerGoalInput,
) -> Result<CareerGoal, AppError> {
    let db = state.db().await?;
    repo::career::save(db.pool(), &input).await
}

#[tauri::command]
pub async fn archive_career_goal(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::career::archive(db.pool(), &id).await
}

/* ------------------------------------------------------- F45 每日教练建议 */

#[tauri::command]
pub async fn daily_coach_suggestion(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<Value, AppError> {
    let db = state.db().await?;
    let date = date
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(repo::mission::today);
    repo::career::daily_suggestion(db.pool(), &date).await
}

/* ------------------------------------------------------------ F37 事件日志 */

#[tauri::command]
pub async fn list_event_log(
    state: State<'_, AppState>,
    filter: Option<EventLogFilter>,
) -> Result<Vec<EventLogEntry>, AppError> {
    let db = state.db().await?;
    repo::event_log::list(db.pool(), &filter.unwrap_or_default()).await
}

#[tauri::command]
pub async fn export_event_log(
    state: State<'_, AppState>,
    path: String,
    filter: Option<EventLogFilter>,
) -> Result<EventLogExport, AppError> {
    let db = state.db().await?;
    repo::event_log::export(db.pool(), &filter.unwrap_or_default(), &path).await
}
