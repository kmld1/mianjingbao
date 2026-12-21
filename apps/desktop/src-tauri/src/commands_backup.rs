//! G2/G8 备份与恢复 Commands。
//!
//! Commands 只做参数校验、状态取用与错误映射；容器格式、校验与回滚在 `backup` 模块。

use serde::Deserialize;
use tauri::State;

use crate::AppState;
use crate::backup;
use crate::error::AppError;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBackupInput {
    pub dest_path: String,
    #[serde(default)]
    pub include_credentials: bool,
    #[serde(default)]
    pub passphrase: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupInput {
    pub backup_path: String,
    pub expected_manifest: String,
    #[serde(default)]
    pub target_dir: Option<String>,
    #[serde(default)]
    pub allow_replace: bool,
    #[serde(default)]
    pub passphrase: Option<String>,
    #[serde(default)]
    pub restore_credentials: bool,
}

#[tauri::command]
pub fn preview_backup(path: String) -> Result<backup::BackupPreview, AppError> {
    backup::preview_backup(std::path::Path::new(&path))
}

#[tauri::command]
pub async fn create_library_backup(
    state: State<'_, AppState>,
    input: CreateBackupInput,
) -> Result<backup::BackupSummary, AppError> {
    if input.dest_path.trim().is_empty() {
        return Err(AppError::validation("请选择备份文件路径。"));
    }
    let manager = state
        .library_manager()
        .ok_or_else(|| AppError::database("当前资料库未打开。"))?;
    let lease = manager.backup_lease().await;
    let db = lease
        .as_ref()
        .ok_or_else(|| AppError::database("当前资料库未打开。"))?;
    let secrets = state.secrets_for(db).await?;
    let dest = std::path::PathBuf::from(&input.dest_path);
    let preferences = state.data_dir.join("preferences.json");
    let library_dir = manager.directory();
    let reports_dir = manager.reports_dir();
    let summary = backup::create_backup(
        db.pool(),
        db.path(),
        &library_dir,
        &reports_dir,
        &dest,
        &backup::BackupOptions {
            include_credentials: input.include_credentials,
            passphrase: input.passphrase.map(zeroize::Zeroizing::new),
            preferences_path: Some(preferences),
        },
        Some(&secrets),
    )
    .await?;
    let _ = crate::db::repo::audit::insert_event(
        db.pool(),
        "backup.created",
        "backup",
        &summary.sha256,
        serde_json::json!({
            "bytes": summary.bytes,
            "reportCount": summary.report_count,
            "credentialsIncluded": summary.credentials_included
        }),
    )
    .await;
    Ok(summary)
}

#[tauri::command]
pub async fn restore_library_backup(
    state: State<'_, AppState>,
    input: RestoreBackupInput,
) -> Result<backup::RestoreOutcome, AppError> {
    let _transition = state.library_transition.lock().await;
    state.require_idle()?;
    if input.backup_path.trim().is_empty() {
        return Err(AppError::validation("请选择备份文件。"));
    }
    let manager = state
        .library_manager()
        .ok_or_else(|| AppError::database("本地资料库未初始化，无法恢复。"))?;
    let target = input
        .target_dir
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| manager.directory());
    if !target.is_absolute() {
        return Err(AppError::validation("恢复目标必须是绝对路径。"));
    }
    if input.target_dir.is_some() {
        let location = crate::db::canonical_library_location(&target)?;
        crate::commands_library::ensure_separate(&state, &location)?;
        if input.allow_replace || state.registry_snapshot()?.find_by_path(&location).is_some() {
            return Err(AppError::conflict("迁移只能选择未登记的空目录。"));
        }
    }
    let mut outcome = manager
        .restore_backup(
            std::path::Path::new(&input.backup_path),
            &target,
            &backup::RestoreOptions {
                expected_manifest: Some(input.expected_manifest),
                passphrase: input.passphrase.map(zeroize::Zeroizing::new),
                restore_credentials: input.restore_credentials,
                allow_replace: input.allow_replace,
            },
            &state.secrets,
        )
        .await?;
    if outcome.switched_current_library
        && let Some(bytes) = outcome.workspace_preferences.take()
    {
        match state.preferences.restore_missing(&bytes) {
            Ok(restored) => outcome.workspace_restored = restored,
            Err(error) => outcome.workspace_restore_error = Some(error.code),
        }
    }
    if let Ok(db) = manager.db().await {
        let _ = crate::db::repo::audit::insert_event(
            db.pool(),
            "restore.completed",
            "restore",
            &outcome.database_file,
            serde_json::json!({
                "switchedCurrentLibrary": outcome.switched_current_library,
                "reportCount": outcome.report_count,
                "credentialsRestored": outcome.credentials_restored,
                "preRestore": outcome.pre_restore_dir.is_some()
            }),
        )
        .await;
    }
    Ok(outcome)
}
