//! G4 业务 Commands —— 薄入口：参数校验、状态读取、服务调用、错误映射。
//!
//! 前端通过这些命令访问 SQLite / AI；不得直接读取文件或密钥。

use serde::{Deserialize, Serialize};
use tauri::{Emitter, State};

use crate::AppState;
use crate::db::models::{
    Analysis, AnalysisSummary, CreateCaseInput, CreateJobDescriptionInput, CreateResumeInput,
    DeleteReportInput, Draft, FeedbackRecord, HistoryRecord, ImportOutcome, JobDescription,
    JobDescriptionSummary, LibraryStatus, ListQuery, ObjectResolution, PreparationCase,
    ReportDocument, ReportSummary, Resume, ResumeSummary, SaveDraftInput, SearchHit,
    SubmitFeedbackInput, UpdateCaseInput, UpdateJobDescriptionInput, UpdateReportInput,
    UpdateResumeInput,
};
use crate::db::{APP_SCHEMA_VERSION, now_iso, repo};
use crate::error::AppError;
use crate::migration::{self, ImportRequest};
use crate::providers::catalog::{self, Capabilities, NetworkScope, Protocol, ProviderPreset};
use crate::providers::config::{
    AiSettings, ProviderConfig, load_settings, normalize_config, set_active_provider, set_mode,
};
use crate::providers::secrets::{SecretStore, origin_of};
use crate::services::analysis::{
    RunAnalysisInput, RunJdBreakdownInput, RunRoleGapInput, run_analysis as run_analysis_service,
    run_jd_breakdown as run_jd_breakdown_service, run_role_gap as run_role_gap_service,
};

fn limit(query: Option<ListQuery>) -> i64 {
    query
        .and_then(|query| query.limit)
        .unwrap_or(200)
        .clamp(1, 500)
}

fn include_deleted(query: Option<&ListQuery>) -> bool {
    query.map(|query| query.include_deleted).unwrap_or(false)
}

/* ------------------------------------------------------------------ 简历 */

#[tauri::command]
pub async fn list_resumes(
    state: State<'_, AppState>,
    query: Option<ListQuery>,
) -> Result<Vec<ResumeSummary>, AppError> {
    let db = state.db().await?;
    repo::resume::list(db.pool(), include_deleted(query.as_ref()), limit(query)).await
}

#[tauri::command]
pub async fn get_resume(state: State<'_, AppState>, id: String) -> Result<Resume, AppError> {
    let db = state.db().await?;
    repo::resume::get(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "简历不存在。"))
}

#[tauri::command]
pub async fn create_resume(
    state: State<'_, AppState>,
    input: CreateResumeInput,
) -> Result<Resume, AppError> {
    let db = state.db().await?;
    repo::resume::create(db.pool(), &input).await
}

#[tauri::command]
pub async fn update_resume(
    state: State<'_, AppState>,
    input: UpdateResumeInput,
) -> Result<Resume, AppError> {
    let db = state.db().await?;
    repo::resume::update(db.pool(), &input).await
}

#[tauri::command]
pub async fn delete_resume(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::resume::soft_delete(db.pool(), &id).await
}

#[tauri::command]
pub async fn restore_resume(state: State<'_, AppState>, id: String) -> Result<Resume, AppError> {
    let db = state.db().await?;
    repo::resume::restore(db.pool(), &id).await
}

#[tauri::command]
pub async fn set_default_resume(
    state: State<'_, AppState>,
    id: String,
) -> Result<Resume, AppError> {
    let db = state.db().await?;
    repo::resume::set_default(db.pool(), &id).await
}

/* --------------------------------------------------------------------- JD */

#[tauri::command]
pub async fn list_job_descriptions(
    state: State<'_, AppState>,
    query: Option<ListQuery>,
) -> Result<Vec<JobDescriptionSummary>, AppError> {
    let db = state.db().await?;
    repo::jd::list(db.pool(), include_deleted(query.as_ref()), limit(query)).await
}

#[tauri::command]
pub async fn get_job_description(
    state: State<'_, AppState>,
    id: String,
) -> Result<JobDescription, AppError> {
    let db = state.db().await?;
    repo::jd::get(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "JD 不存在。"))
}

#[tauri::command]
pub async fn create_job_description(
    state: State<'_, AppState>,
    input: CreateJobDescriptionInput,
) -> Result<JobDescription, AppError> {
    let db = state.db().await?;
    repo::jd::create(db.pool(), &input).await
}

#[tauri::command]
pub async fn update_job_description(
    state: State<'_, AppState>,
    input: UpdateJobDescriptionInput,
) -> Result<JobDescription, AppError> {
    let db = state.db().await?;
    repo::jd::update(db.pool(), &input).await
}

#[tauri::command]
pub async fn delete_job_description(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::jd::soft_delete(db.pool(), &id).await
}

#[tauri::command]
pub async fn restore_job_description(
    state: State<'_, AppState>,
    id: String,
) -> Result<JobDescription, AppError> {
    let db = state.db().await?;
    repo::jd::restore(db.pool(), &id).await
}

/* --------------------------------------------------------------- 岗位准备 */

#[tauri::command]
pub async fn list_cases(
    state: State<'_, AppState>,
    query: Option<ListQuery>,
) -> Result<Vec<PreparationCase>, AppError> {
    let db = state.db().await?;
    repo::case::list(db.pool(), include_deleted(query.as_ref()), limit(query)).await
}

#[tauri::command]
pub async fn create_case(
    state: State<'_, AppState>,
    input: CreateCaseInput,
) -> Result<PreparationCase, AppError> {
    let db = state.db().await?;
    repo::case::create(db.pool(), &input).await
}

#[tauri::command]
pub async fn get_case(state: State<'_, AppState>, id: String) -> Result<PreparationCase, AppError> {
    let db = state.db().await?;
    repo::case::get(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "岗位准备不存在。"))
}

#[tauri::command]
pub async fn update_case(
    state: State<'_, AppState>,
    input: UpdateCaseInput,
) -> Result<PreparationCase, AppError> {
    let db = state.db().await?;
    repo::case::update(db.pool(), &input).await
}

#[tauri::command]
pub async fn delete_case(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::case::soft_delete(db.pool(), &id).await
}

#[tauri::command]
pub async fn restore_case(
    state: State<'_, AppState>,
    id: String,
) -> Result<PreparationCase, AppError> {
    let db = state.db().await?;
    repo::case::restore(db.pool(), &id).await
}

/* ------------------------------------------------------------------ 草稿 */

#[tauri::command]
pub async fn get_draft(
    state: State<'_, AppState>,
    kind: String,
    entity_id: String,
) -> Result<Option<Draft>, AppError> {
    let db = state.db().await?;
    repo::draft::get(db.pool(), &kind, &entity_id).await
}

#[tauri::command]
pub async fn save_draft(
    state: State<'_, AppState>,
    input: SaveDraftInput,
) -> Result<Draft, AppError> {
    let db = state.db().await?;
    repo::draft::save(db.pool(), &input).await
}

#[tauri::command]
pub async fn discard_draft(
    state: State<'_, AppState>,
    kind: String,
    entity_id: String,
    expected_version: Option<i64>,
) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::draft::discard(db.pool(), &kind, &entity_id, expected_version).await
}

/* ------------------------------------------------------------------ 分析 */

#[tauri::command]
pub async fn run_analysis(
    state: State<'_, AppState>,
    input: RunAnalysisInput,
) -> Result<Analysis, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    run_analysis_service(
        db.pool(),
        &state.secrets_for(&db).await?,
        &db.reports_dir(),
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn cancel_analysis(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<bool, AppError> {
    Ok(state.cancel_analysis(&request_id))
}

#[tauri::command]
pub async fn list_analyses(
    state: State<'_, AppState>,
    query: Option<ListQuery>,
) -> Result<Vec<AnalysisSummary>, AppError> {
    let db = state.db().await?;
    repo::analysis::list(db.pool(), include_deleted(query.as_ref()), limit(query)).await
}

#[tauri::command]
pub async fn get_analysis(state: State<'_, AppState>, id: String) -> Result<Analysis, AppError> {
    let db = state.db().await?;
    repo::analysis::get(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "分析不存在。"))
}

#[tauri::command]
pub async fn delete_analysis(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::analysis::soft_delete(db.pool(), &id).await
}

/* ---------------------------------------- F33 岗位差距 / JD 拆解 */

#[tauri::command]
pub async fn run_role_gap(
    state: State<'_, AppState>,
    input: RunRoleGapInput,
) -> Result<repo::gap::RoleGapRecord, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    run_role_gap_service(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn run_jd_breakdown(
    state: State<'_, AppState>,
    input: RunJdBreakdownInput,
) -> Result<repo::gap::JdBreakdownRecord, AppError> {
    let cancel = state.register_analysis_cancel(&input.request_id)?;
    let db = state.db().await?;
    run_jd_breakdown_service(
        db.pool(),
        &state.secrets_for(&db).await?,
        &input,
        Some(cancel.receiver.clone()),
    )
    .await
}

#[tauri::command]
pub async fn list_role_gaps(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<repo::gap::RoleGapRecord>, AppError> {
    let db = state.db().await?;
    repo::gap::list_role_gaps(db.pool(), limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn get_role_gap(
    state: State<'_, AppState>,
    id: String,
) -> Result<repo::gap::RoleGapRecord, AppError> {
    let db = state.db().await?;
    repo::gap::get_role_gap(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "岗位差距分析不存在。"))
}

#[tauri::command]
pub async fn list_jd_breakdowns(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<repo::gap::JdBreakdownRecord>, AppError> {
    let db = state.db().await?;
    repo::gap::list_jd_breakdowns(db.pool(), limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn get_jd_breakdown(
    state: State<'_, AppState>,
    id: String,
) -> Result<repo::gap::JdBreakdownRecord, AppError> {
    let db = state.db().await?;
    repo::gap::get_jd_breakdown(db.pool(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "JD 拆解不存在。"))
}

/* ------------------------------------------------------------------ 报告 */

#[tauri::command]
pub async fn list_reports(
    state: State<'_, AppState>,
    query: Option<ListQuery>,
) -> Result<Vec<ReportSummary>, AppError> {
    let db = state.db().await?;
    repo::report::list(
        db.pool(),
        include_deleted(query.as_ref()),
        query.and_then(|q| q.limit).unwrap_or(200),
    )
    .await
}

#[tauri::command]
pub async fn get_report(
    state: State<'_, AppState>,
    id: String,
) -> Result<ReportDocument, AppError> {
    let db = state.db().await?;
    repo::report::get(db.pool(), &db.reports_dir(), &id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "报告不存在。"))
}

#[tauri::command]
pub async fn update_report(
    state: State<'_, AppState>,
    input: UpdateReportInput,
) -> Result<ReportDocument, AppError> {
    let db = state.db().await?;
    repo::report::update(db.pool(), &db.reports_dir(), &input).await
}

#[tauri::command]
pub async fn delete_report(
    state: State<'_, AppState>,
    input: DeleteReportInput,
) -> Result<(), AppError> {
    let db = state.db().await?;
    repo::report::soft_delete(db.pool(), &input.id, &input.expected_revision).await
}

#[tauri::command]
pub async fn restore_report(
    state: State<'_, AppState>,
    id: String,
) -> Result<ReportDocument, AppError> {
    let db = state.db().await?;
    repo::report::restore(db.pool(), &db.reports_dir(), &id).await
}

/* --------------------------------------------------------------- 反馈/事件 */

#[tauri::command]
pub async fn submit_feedback(
    state: State<'_, AppState>,
    input: SubmitFeedbackInput,
) -> Result<FeedbackRecord, AppError> {
    let db = state.db().await?;
    repo::feedback::submit(db.pool(), &input).await
}

#[tauri::command]
pub async fn list_feedback(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<FeedbackRecord>, AppError> {
    let db = state.db().await?;
    repo::feedback::list(db.pool(), limit.unwrap_or(20)).await
}

/* --------------------------------------------------------------- 历史/搜索 */

#[tauri::command]
pub async fn list_history(
    state: State<'_, AppState>,
    record_type: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<HistoryRecord>, AppError> {
    let db = state.db().await?;
    repo::history::list(
        db.pool(),
        record_type.as_deref().filter(|value| !value.is_empty()),
        limit.unwrap_or(200),
    )
    .await
}

#[tauri::command]
pub async fn search_library(
    state: State<'_, AppState>,
    query: String,
    kinds: Option<Vec<String>>,
    limit: Option<i64>,
) -> Result<Vec<SearchHit>, AppError> {
    let db = state.db().await?;
    repo::search::search(db.pool(), &query, kinds.as_deref(), limit.unwrap_or(50)).await
}

/* --------------------------------------------------------------- 资料库 */

#[tauri::command]
pub async fn library_status(state: State<'_, AppState>) -> Result<LibraryStatus, AppError> {
    let db = state.db().await?;
    let counts = db.counts().await?;
    let migration = db.migration_summary().await?;
    let source_diverged = migration::check_source_divergence(&db)
        .await
        .unwrap_or(false);
    let owner = db.owner().await.ok();
    let (library_id, library_name, library_directory) =
        crate::commands_library::library_identity_fields(&state);
    Ok(LibraryStatus {
        status: "ready".into(),
        library_id,
        library_name,
        library_directory,
        database_path: Some(db.path().to_string_lossy().to_string()),
        schema_version: APP_SCHEMA_VERSION,
        owner_id: owner.map(|owner| owner.id),
        counts,
        migration,
        source_diverged,
        checked_at: now_iso(),
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLegacyInput {
    pub source_path: String,
    pub reports_dir: String,
    pub confirm: bool,
}

#[tauri::command]
pub async fn import_legacy_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: ImportLegacyInput,
) -> Result<ImportOutcome, AppError> {
    if !input.confirm {
        return Err(AppError::validation("导入旧资料库需要明确确认。"));
    }
    let manager = state
        .library_manager()
        .ok_or_else(|| AppError::database("本地资料库未打开。"))?;
    migration::set_progress_sink(Some(Box::new(move |percent, stage| {
        let _ = app.emit(
            "library-import-progress",
            serde_json::json!({ "percent": percent, "stage": stage }),
        );
    })));
    struct ClearProgress;
    impl Drop for ClearProgress {
        fn drop(&mut self) {
            crate::migration::set_progress_sink(None);
        }
    }
    let _clear_progress = ClearProgress;
    let outcome = manager
        .import_legacy(ImportRequest {
            library_dir: manager.directory(),
            source_path: input.source_path.into(),
            reports_dir: input.reports_dir.into(),
        })
        .await?;
    if let Ok(db) = state.db().await {
        let _ = crate::db::repo::audit::insert_event(
            db.pool(),
            "migration.imported",
            "migration",
            &outcome.target_sha256,
            serde_json::json!({
                "reportFiles": outcome.report_files,
                "integrityCheck": outcome.integrity_check,
                "foreignKeyViolations": outcome.foreign_key_violations
            }),
        )
        .await;
    }
    Ok(outcome)
}

/* ------------------------------------------------------------- 对象解析 */

#[tauri::command]
pub async fn resolve_object(
    state: State<'_, AppState>,
    kind: String,
    entity_id: String,
) -> Result<ObjectResolution, AppError> {
    let db = match state.db().await {
        Ok(db) => db,
        Err(_) => {
            return Ok(ObjectResolution {
                status: "STORAGE_UNAVAILABLE".into(),
                kind,
                entity_id,
                title: None,
                route: None,
                detail: None,
            });
        }
    };
    let route = format!("/{kind}/{}", entity_id);
    let result: Result<Option<(String, bool)>, AppError> = match kind.as_str() {
        "resume" => repo::resume::get(db.pool(), &entity_id)
            .await
            .map(|row| row.map(|row| (row.title, row.deleted_at.is_some()))),
        "jd" => repo::jd::get(db.pool(), &entity_id).await.map(|row| {
            row.map(|row| {
                (
                    format!("{} · {}", row.company, row.position),
                    row.deleted_at.is_some(),
                )
            })
        }),
        "case" => repo::case::get(db.pool(), &entity_id).await.map(|row| {
            row.map(|row| {
                (
                    format!("{} · {}", row.company, row.role),
                    row.deleted_at.is_some(),
                )
            })
        }),
        "analysis" => repo::analysis::get(db.pool(), &entity_id).await.map(|row| {
            row.map(|row| {
                let title: String = row.summary.chars().take(60).collect();
                (title, row.deleted_at.is_some())
            })
        }),
        "interview" => repo::interview::get(db.pool(), &entity_id)
            .await
            .map(|row| {
                row.map(|row| {
                    let title = if row.target_role.is_empty() {
                        "模拟面试".to_string()
                    } else {
                        row.target_role
                    };
                    (title, false)
                })
            }),
        "training" => repo::training::get(db.pool(), &entity_id)
            .await
            .map(|row| row.map(|row| (row.title, false))),
        "report" => repo::report::get(db.pool(), &db.reports_dir(), &entity_id)
            .await
            .map(|row| row.map(|row| (row.title, row.deleted_at.is_some()))),
        _ => return Err(AppError::validation("不支持的对象类型。")),
    };
    match result {
        Ok(Some((title, deleted))) if !deleted => Ok(ObjectResolution {
            status: "VALID".into(),
            kind,
            entity_id: entity_id.clone(),
            title: Some(title),
            route: Some(route),
            detail: None,
        }),
        Ok(Some(_)) | Ok(None) => Ok(ObjectResolution {
            status: "CONFIRMED_DELETED".into(),
            kind,
            entity_id,
            title: None,
            route: None,
            detail: None,
        }),
        Err(_) => Ok(ObjectResolution {
            status: "READ_ERROR".into(),
            kind,
            entity_id,
            title: None,
            route: None,
            detail: None,
        }),
    }
}

/* --------------------------------------------------------------- AI 设置 */

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPresetView {
    pub id: &'static str,
    pub label: &'static str,
    pub protocol: Protocol,
    pub network_scope: NetworkScope,
    pub base_url: &'static str,
    pub default_model: &'static str,
    pub pro_model: Option<&'static str>,
    pub capabilities: Capabilities,
    pub requires_key: bool,
}

#[tauri::command]
pub fn list_provider_presets() -> Vec<ProviderPresetView> {
    catalog::PRESETS
        .iter()
        .map(|preset: &ProviderPreset| ProviderPresetView {
            id: preset.id,
            label: preset.label,
            protocol: preset.protocol,
            network_scope: preset.network_scope,
            base_url: preset.base_url,
            default_model: preset.default_model,
            pro_model: preset.pro_model,
            capabilities: preset.capabilities,
            requires_key: preset.requires_key,
        })
        .collect()
}

#[tauri::command]
pub async fn get_ai_settings(state: State<'_, AppState>) -> Result<AiSettings, AppError> {
    let db = state.db().await?;
    load_settings(db.pool(), &state.secrets_for(&db).await?).await
}

#[tauri::command]
pub async fn save_provider_config(
    state: State<'_, AppState>,
    config: ProviderConfig,
    purposes: Option<Vec<String>>,
) -> Result<ProviderConfig, AppError> {
    let _guard = state.library_transition.lock().await;
    let db = state.db().await?;
    state.cancel_model_requests()?;
    let saved = normalize_config(db.pool(), &state.secrets_for(&db).await?, &config).await?;
    crate::services::adaptive::policy::replace(db.pool(), &saved, &purposes.unwrap_or_default())
        .await?;
    Ok(saved)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetApiKeyInput {
    pub provider_id: String,
    pub base_url: String,
    pub model: String,
    pub network_scope: Option<String>,
    pub api_key: String,
}

#[tauri::command]
pub async fn set_provider_api_key(
    state: State<'_, AppState>,
    input: SetApiKeyInput,
) -> Result<bool, AppError> {
    let _guard = state.library_transition.lock().await;
    let db = state.db().await?;
    let config = ProviderConfig {
        provider_id: input.provider_id,
        base_url: input.base_url,
        model: input.model,
        network_scope: input.network_scope,
        enabled: true,
        cloud_consent: false,
    };
    let (_, url, _, _) = crate::providers::config::validate_config(&config)
        .map_err(|error| error.into_app_error())?;
    state.cancel_model_requests()?;
    let key = zeroize::Zeroizing::new(input.api_key);
    state
        .secrets_for(&db)
        .await?
        .set(&config.provider_id, &origin_of(&url), &key)
        .await?;
    Ok(true)
}

#[tauri::command]
pub async fn clear_provider_api_key(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<(), AppError> {
    let _guard = state.library_transition.lock().await;
    let db = state.db().await?;
    state.cancel_model_requests()?;
    crate::services::adaptive::policy::revoke(db.pool(), &provider_id).await?;
    state
        .secrets_for(&db)
        .await?
        .clear_provider(&provider_id)
        .await
}

#[tauri::command]
pub async fn set_ai_mode(state: State<'_, AppState>, mode: String) -> Result<(), AppError> {
    let _guard = state.library_transition.lock().await;
    let db = state.db().await?;
    state.cancel_model_requests()?;
    set_mode(db.pool(), &mode).await
}

#[tauri::command]
pub async fn set_provider_active(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<(), AppError> {
    let db = state.db().await?;
    set_active_provider(db.pool(), &provider_id).await
}

#[tauri::command]
pub async fn test_ai_connection(
    state: State<'_, AppState>,
    provider_id: String,
    request_id: String,
) -> Result<String, AppError> {
    let cancel = state.register_analysis_cancel(&request_id)?;
    let db = state.db().await?;
    crate::providers::runtime::connection_test(
        db.pool(),
        &state.secrets_for(&db).await?,
        &provider_id,
        Some(cancel.receiver.clone()),
    )
    .await
}
