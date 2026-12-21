//! F18/F52 多资料库 Commands：创建、登记、切换与活动库状态。
//!
//! 命令层只做参数校验、锁与状态编排；目录打开、身份校验、恢复与数据库连接
//! 复用 `db::LibraryManager` 与 `migration`/`backup` 的既有实现。

use serde::Deserialize;
use serde_json::json;
use tauri::State;

use crate::AppState;
use crate::db::{self, Database};
use crate::error::AppError;
use crate::library_registry::{LibraryRegistry, LibrarySummary};

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListView {
    pub libraries: Vec<LibrarySummary>,
    pub active_id: Option<String>,
    pub registry_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPathInput {
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub switch_to: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchLibraryInput {
    pub id: String,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryMutationResult {
    pub library: LibrarySummary,
    pub switched: bool,
    pub switch_result: Option<SwitchLibraryResult>,
    pub warnings: Vec<String>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchLibraryResult {
    pub library_id: String,
    pub name: String,
    pub path: String,
    pub session_restored: bool,
    pub session_error: Option<String>,
    pub registry_saved: bool,
    pub requires_reload: bool,
}

fn registry_guard(
    state: &AppState,
) -> Result<std::sync::MutexGuard<'_, LibraryRegistry>, AppError> {
    state
        .registry
        .lock()
        .map_err(|_| AppError::internal("资料库注册表不可用。"))
}

fn ensure_registry_writable(state: &AppState) -> Result<(), AppError> {
    if let Some(error) = &state.registry_error {
        return Err(AppError::new(
            "LIBRARY_REGISTRY_READ_ONLY",
            format!("资料库注册表不可写：{error}"),
        ));
    }
    Ok(())
}

fn summary_for(registry: &LibraryRegistry, id: &str) -> Option<LibrarySummary> {
    registry
        .summaries()
        .into_iter()
        .find(|summary| summary.id == id)
}

fn default_session_value() -> serde_json::Value {
    serde_json::to_value(crate::contracts::WorkspaceSession::default()).unwrap_or_else(
        |_| json!({"version": 1, "tabs": [], "activeView": {"type": "home"}, "closed": []}),
    )
}

/// 切换活动资料库并在成功后替换工作区会话。
///
/// 目标打开/身份校验失败时当前库保持可用；注册表或会话写入失败只作为告警返回，
/// 因为此时资料库已经真实切换，不能把结果伪报为未切换。
async fn switch_to_inner(
    state: &AppState,
    target: &std::path::Path,
    expected_id: Option<&str>,
) -> Result<SwitchLibraryResult, AppError> {
    state.require_idle()?;
    if !state.can_relocate {
        return Err(AppError::conflict("请先修复注册表或凭据恢复错误。"));
    }
    let previous_id = state.library_id();
    let previous_session = state.preferences.session_snapshot()?;
    let (library_id, path) = if let Some(manager) = state.library_manager() {
        manager.switch_to(target, expected_id).await?
    } else {
        let id =
            expected_id.ok_or_else(|| AppError::validation("重新定位需要已核对的资料库身份。"))?;
        let (manager, identity) =
            db::LibraryManager::open_checked(target.to_path_buf(), Some(id)).await?;
        let path = manager.directory();
        state
            .library
            .set(manager)
            .map_err(|_| AppError::conflict("已有资料库打开。"))?;
        (identity, path)
    };
    let manager = state
        .library_manager()
        .ok_or_else(|| AppError::database("资料库未能打开。"))?;
    let mut warnings = Vec::new();
    let name = match registry_guard(state) {
        Ok(registry) => registry
            .find_by_id(&library_id)
            .map(|record| record.name.clone())
            .filter(|name| !name.trim().is_empty()),
        Err(error) => {
            warnings.push(format!("资料库注册表不可用：{}", error.message));
            None
        }
    }
    .unwrap_or_else(|| {
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("资料库")
            .to_string()
    });

    let mut registry_ready = true;
    let target_session = match registry_guard(state) {
        Ok(mut registry) => {
            if let Some(previous) = &previous_id {
                registry.snapshot_session(previous, previous_session);
            }
            let now = db::now_iso();
            if let Err(error) = registry.upsert(&library_id, &name, &path, &now) {
                warnings.push(format!("资料库注册表未更新：{}", error.message));
                registry_ready = false;
            }
            registry.session_for(&library_id)
        }
        Err(error) => {
            warnings.push(format!("资料库注册表不可用：{}", error.message));
            registry_ready = false;
            None
        }
    };

    let (session_restored, session_error) = match state
        .preferences
        .replace_session(&target_session.unwrap_or_else(default_session_value))
    {
        Ok(_) => (true, None),
        Err(error) => {
            warnings.push(format!("工作区会话未重置：{}", error.message));
            (false, Some(error.code))
        }
    };

    let registry_saved = registry_ready
        && match registry_guard(state) {
            Ok(registry) => match state.registry_store.save(&registry) {
                Ok(()) => true,
                Err(error) => {
                    warnings.push(format!("资料库注册表保存失败：{}", error.message));
                    false
                }
            },
            Err(error) => {
                warnings.push(format!("资料库注册表不可用：{}", error.message));
                false
            }
        };
    let mut audit_written = false;
    if let Ok(db) = manager.db().await
        && crate::db::repo::audit::insert_event(
            db.pool(),
            "library.switched",
            "library",
            &library_id,
            json!({
                "previousLibraryId": previous_id,
                "sessionRestored": session_restored,
                "registrySaved": registry_saved
            }),
        )
        .await
        .is_ok()
    {
        audit_written = true;
    }
    if !audit_written {
        warnings.push("审计事件未写入。".to_string());
    }
    Ok(SwitchLibraryResult {
        library_id,
        name,
        path: path.to_string_lossy().to_string(),
        session_restored,
        session_error,
        registry_saved,
        requires_reload: true,
    })
}

async fn current_switch_result(
    state: &AppState,
    expected_id: &str,
    target: &std::path::Path,
) -> Result<SwitchLibraryResult, AppError> {
    switch_to_inner(state, target, Some(expected_id)).await
}

#[tauri::command]
pub fn list_libraries(state: State<'_, AppState>) -> Result<LibraryListView, AppError> {
    let registry = registry_guard(&state)?;
    let current_id = state.library_id();
    let mut libraries = registry.summaries();
    if let Some(current_id) = current_id.as_deref() {
        for library in &mut libraries {
            library.active = library.id == current_id;
        }
    }
    Ok(LibraryListView {
        active_id: current_id.or_else(|| registry.active_id.clone()),
        libraries,
        registry_error: state.registry_error.clone(),
    })
}

fn prepare_directory(path: &str) -> Result<(std::path::PathBuf, bool), AppError> {
    let raw = std::path::Path::new(path.trim());
    if path.trim().is_empty() || !raw.is_absolute() {
        return Err(AppError::validation("资料库路径必须是绝对路径。"));
    }
    crate::backup::ordinary_path(raw)?;
    let _ = db::canonical_library_location(raw)?;
    if raw.exists() {
        if !raw.is_dir() {
            return Err(AppError::validation("资料库路径已存在且不是目录。"));
        }
        let mut entries = std::fs::read_dir(raw)?;
        if entries.next().is_some() {
            return Err(AppError::conflict(
                "该目录不是空目录。请使用「登记已有资料库」或选择空目录。",
            ));
        }
        return Ok((db::canonical_library_location(raw)?, false));
    }
    std::fs::create_dir_all(raw)?;
    Ok((db::canonical_library_location(raw)?, true))
}

async fn create_new_library(
    state: &AppState,
    name: &str,
    path: &str,
) -> Result<LibrarySummary, AppError> {
    ensure_registry_writable(state)?;
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("资料库名称不能为空。"));
    }
    let target = db::canonical_library_location(std::path::Path::new(path.trim()))?;
    ensure_separate(state, &target)?;
    let (directory, created) = prepare_directory(path)?;
    let registry_before = registry_guard(state)?.clone();
    let result: Result<LibrarySummary, AppError> = async {
        let lock = crate::migration::library_lock(&directory)?;
        let database_path = db::resolve_library_path(&directory);
        let database = Database::open(&database_path).await?;
        let identity = db::ensure_library_identity(database.pool(), None).await?;
        if let Err(error) = db::set_library_name(database.pool(), name).await {
            database.close().await;
            return Err(error);
        }
        std::fs::create_dir_all(directory.join("reports"))?;
        database.close().await;
        drop(lock);
        let now = db::now_iso();
        let inserted = {
            let mut registry = registry_guard(state)?;
            registry.upsert(&identity, name, &directory, &now)?;
            registry.active_id = registry_before.active_id.clone();
            registry.find_by_id(&identity).cloned()
        };
        let registry_snapshot = registry_guard(state)?.clone();
        state.registry_store.save(&registry_snapshot)?;
        inserted
            .map(|record| LibrarySummary {
                id: record.id,
                name: record.name,
                path: record.path,
                created_at: record.created_at,
                last_opened_at: record.last_opened_at,
                active: false,
                exists: true,
                available: true,
            })
            .ok_or_else(|| AppError::internal("资料库登记后无法读取。"))
    }
    .await;
    if result.is_err() {
        if let Ok(mut registry) = registry_guard(state) {
            *registry = registry_before;
        }
        if created {
            let _ = std::fs::remove_dir(&directory);
        }
    }
    result
}

pub(crate) fn ensure_separate(state: &AppState, target: &std::path::Path) -> Result<(), AppError> {
    if state.registry_snapshot()?.libraries.iter().any(|entry| {
        let dir = std::path::Path::new(&entry.path);
        dir != target && (target.starts_with(dir) || dir.starts_with(target))
    }) {
        return Err(AppError::validation("资料库目录不能相互嵌套。"));
    }
    Ok(())
}

async fn register_existing_library(
    state: &AppState,
    name: &str,
    path: &str,
) -> Result<(LibrarySummary, Option<String>), AppError> {
    ensure_registry_writable(state)?;
    let raw = std::path::Path::new(path.trim());
    if path.trim().is_empty() || !raw.is_absolute() || !raw.is_dir() {
        return Err(AppError::validation("请选择已存在的资料库目录。"));
    }
    let directory = db::canonical_library_location(raw)?;
    let database_path = db::resolve_library_path(&directory);
    if !database_path.is_file() {
        return Err(AppError::new(
            "LIBRARY_NOT_FOUND",
            "该目录中没有可识别的面经宝资料库。",
        ));
    }
    ensure_separate(state, &directory)?;
    crate::backup::ordinary_path(&database_path)?;
    let lock = crate::migration::library_lock(&directory)?;
    // Do not bootstrap a new database over an empty or unrelated SQLite file.
    crate::backup::verify_database_file(&database_path, None, None).await?;
    let read = crate::backup::open_readonly(&database_path).await?;
    let existing = db::read_library_identity(&read).await;
    read.close().await;
    if let Some(id) = existing? {
        let registry = state.registry_snapshot()?;
        if registry
            .find_by_path(&directory)
            .is_some_and(|record| record.id != id)
            || registry.find_by_id(&id).is_some_and(|record| {
                let other = std::path::Path::new(&record.path);
                other != directory && other.is_dir() && db::resolve_library_path(other).is_file()
            })
        {
            return Err(AppError::new(
                "LIBRARY_IDENTITY_MISMATCH",
                "已登记资料库与所选路径冲突，请使用独立恢复。",
            ));
        }
    }
    let database = Database::open(&database_path).await?;
    let identity = db::ensure_library_identity(database.pool(), None).await?;
    let stored_name = db::read_library_name(database.pool()).await?;
    database.close().await;
    drop(lock);
    let name = name.trim();
    let name = if name.is_empty() {
        stored_name
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| {
                directory
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("资料库")
                    .to_string()
            })
    } else {
        name.to_string()
    };
    let now = db::now_iso();
    let registry_before = registry_guard(state)?.clone();
    {
        let mut registry = registry_guard(state)?;
        registry.upsert(&identity, &name, &directory, &now)?;
        registry.active_id = registry_before.active_id.clone();
    }
    let registry = registry_guard(state)?.clone();
    if let Err(error) = state.registry_store.save(&registry) {
        if let Ok(mut current) = registry_guard(state) {
            *current = registry_before;
        }
        return Err(error);
    }
    let summary = summary_for(&registry, &identity)
        .ok_or_else(|| AppError::internal("资料库登记后无法读取。"))?;
    Ok((summary, Some(identity)))
}

#[tauri::command]
pub async fn create_library(
    state: State<'_, AppState>,
    input: LibraryPathInput,
) -> Result<LibraryMutationResult, AppError> {
    let _transition = state.library_transition.lock().await;
    let summary = create_new_library(&state, &input.name, &input.path).await?;
    let mut warnings = Vec::new();
    let switch_result = if input.switch_to {
        let target = std::path::PathBuf::from(&summary.path);
        match current_switch_result(&state, &summary.id, &target).await {
            Ok(result) => Some(result),
            Err(error) => {
                warnings.push(format!("资料库已创建，但切换失败：{}", error.message));
                None
            }
        }
    } else {
        None
    };
    if let Err(error) = crate::commands_audit::record_event(
        &state,
        "library.created",
        "library",
        &summary.id,
        json!({"switched": switch_result.is_some()}),
    )
    .await
    {
        warnings.push(format!("审计事件未写入：{}", error.code));
    }
    Ok(LibraryMutationResult {
        library: summary,
        switched: switch_result.is_some(),
        switch_result,
        warnings,
    })
}

#[tauri::command]
pub async fn register_library(
    state: State<'_, AppState>,
    input: LibraryPathInput,
) -> Result<LibraryMutationResult, AppError> {
    let _transition = state.library_transition.lock().await;
    let (summary, identity) = register_existing_library(&state, &input.name, &input.path).await?;
    let mut warnings = Vec::new();
    let switch_result = if input.switch_to {
        let target = std::path::PathBuf::from(&summary.path);
        match current_switch_result(&state, identity.as_deref().unwrap_or(&summary.id), &target)
            .await
        {
            Ok(result) => Some(result),
            Err(error) => {
                warnings.push(format!("资料库已登记，但切换失败：{}", error.message));
                None
            }
        }
    } else {
        None
    };
    if let Err(error) = crate::commands_audit::record_event(
        &state,
        "library.registered",
        "library",
        &summary.id,
        json!({"switched": switch_result.is_some()}),
    )
    .await
    {
        warnings.push(format!("审计事件未写入：{}", error.code));
    }
    Ok(LibraryMutationResult {
        library: summary,
        switched: switch_result.is_some(),
        switch_result,
        warnings,
    })
}

#[tauri::command]
pub async fn switch_library(
    state: State<'_, AppState>,
    input: SwitchLibraryInput,
) -> Result<SwitchLibraryResult, AppError> {
    let _transition = state.library_transition.lock().await;
    ensure_registry_writable(&state)?;
    let record = {
        let registry = registry_guard(&state)?;
        registry.find_by_id(input.id.trim()).cloned()
    }
    .ok_or_else(|| AppError::new("LIBRARY_NOT_FOUND", "资料库记录不存在。"))?;
    let target = std::path::PathBuf::from(&record.path);
    if !target.is_dir() && !crate::backup::has_restore_intent(&target)? {
        return Err(AppError::new(
            "LIBRARY_PATH_MISSING",
            "资料库路径已失联。请重新定位或移除该记录后再切换。",
        ));
    }
    switch_to_inner(&state, &target, Some(&record.id)).await
}

/// 资料库状态补充：当前库身份、目录与名称。
pub fn library_identity_fields(
    state: &AppState,
) -> (Option<String>, Option<String>, Option<String>) {
    let id = state.library_id();
    let (name, directory) = match &id {
        Some(id) => {
            let registry = state.registry_snapshot().ok();
            let name = registry
                .as_ref()
                .and_then(|registry| registry.find_by_id(id))
                .map(|record| record.name.clone());
            (name, Some(state.current_library_dir()))
        }
        None => (None, None),
    };
    (
        id,
        name,
        directory.map(|path| path.to_string_lossy().to_string()),
    )
}
