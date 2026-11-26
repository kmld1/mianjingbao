//! F51 只读审计 Commands。

use tauri::State;

use crate::AppState;
use crate::db::repo::audit::{
    self, AgentRunDetail, AgentRunSummary, AuditEventView, AuditFilter, AuditSummary,
};
use crate::error::AppError;

#[tauri::command]
pub async fn audit_summary(state: State<'_, AppState>) -> Result<AuditSummary, AppError> {
    let db = state.db().await?;
    audit::audit_summary(db.pool()).await
}

#[tauri::command]
pub async fn list_agent_runs(
    state: State<'_, AppState>,
    filter: Option<AuditFilter>,
) -> Result<Vec<AgentRunSummary>, AppError> {
    let db = state.db().await?;
    audit::list_agent_runs(db.pool(), &filter.unwrap_or_default()).await
}

#[tauri::command]
pub async fn get_agent_run(
    state: State<'_, AppState>,
    id: String,
) -> Result<AgentRunDetail, AppError> {
    if id.trim().is_empty() {
        return Err(AppError::validation("运行标识不能为空。"));
    }
    let db = state.db().await?;
    audit::get_agent_run(db.pool(), id.trim()).await
}

#[tauri::command]
pub async fn list_audit_events(
    state: State<'_, AppState>,
    filter: Option<AuditFilter>,
) -> Result<Vec<AuditEventView>, AppError> {
    let db = state.db().await?;
    audit::list_audit_events(db.pool(), &filter.unwrap_or_default()).await
}

/// 在当前资料库追加审计事件；失败只返回错误码供调用方决定是否告警。
pub(crate) async fn record_event(
    state: &AppState,
    kind: &str,
    subject_kind: &str,
    subject_id: &str,
    detail: serde_json::Value,
) -> Result<(), AppError> {
    let db = state.db().await?;
    audit::insert_event(db.pool(), kind, subject_kind, subject_id, detail).await
}
