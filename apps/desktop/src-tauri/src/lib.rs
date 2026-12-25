//! 面经宝 MJB-NEXT Tauri 2 入口。
//!
//! M1 骨架：只装配应用状态、命令与最小权限窗口。
//! 业务服务在 M2–M4 逐层加入；Commands 保持薄入口，不承载业务规则。

pub mod backup;
pub mod commands;
pub mod commands_assets;
pub mod commands_audit;
pub mod commands_backup;
pub mod commands_business;
pub mod commands_extended;
pub mod commands_import;
pub mod commands_library;
pub mod commands_preparation;
pub mod contracts;
pub mod db;
mod desktop_files;
mod durability;
pub mod error;
pub mod library_registry;
#[cfg(target_os = "macos")]
mod mac_menu;
#[cfg(all(feature = "qa-native", target_os = "macos"))]
mod macos_qa;
pub mod migration;
pub mod preferences;
pub mod providers;
pub mod services;
mod speech;
mod window_close;
pub mod workspace;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::Manager;

#[cfg(not(feature = "qa-native"))]
type AppSecretStore = providers::secrets::KeyringSecretStore;
#[cfg(feature = "qa-native")]
type AppSecretStore = providers::secrets::MemorySecretStore;

/// 应用级共享状态：本地偏好 + 资料库 + 安全凭证 + 分析取消注册表。
pub struct AppState {
    pub data_dir: PathBuf,
    _application_lock: std::fs::File,
    pub(crate) library_transition: tokio::sync::Mutex<()>,
    /// 默认资料库位置，仅用于首次启动与错误提示；实际位置以 `library_manager()` 为准。
    pub library_dir: PathBuf,
    pub registry_store: library_registry::LibraryRegistryStore,
    pub registry: Mutex<library_registry::LibraryRegistry>,
    /// 注册表未来版本或读写失败时保留错误，避免覆盖更高版本数据。
    pub registry_error: Option<String>,
    preferences: preferences::PreferenceStore,
    library: std::sync::OnceLock<db::LibraryManager>,
    can_relocate: bool,
    library_error: Option<String>,
    pub(crate) secrets: AppSecretStore,
    analysis_cancels: Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
}

impl AppState {
    /// 当前界面语言；报告模板与 AI 输出语言使用同一来源。
    pub fn locale(&self) -> contracts::Locale {
        self.preferences
            .load()
            .map(|prefs| prefs.locale)
            .unwrap_or(contracts::Locale::ZhCn)
    }

    fn new(app: &tauri::AppHandle) -> Result<Self, error::AppError> {
        #[cfg(feature = "qa-native")]
        let data_dir = qa_data_dir(app.config().identifier.as_str())?;
        #[cfg(not(feature = "qa-native"))]
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|err| error::AppError::platform(format!("无法确定应用数据目录：{err}")))?;
        std::fs::create_dir_all(&data_dir)
            .map_err(|err| error::AppError::platform(format!("无法创建应用数据目录：{err}")))?;
        let app_lock_path = data_dir.join(".application.lock");
        backup::ordinary_path(&app_lock_path)?;
        let application_lock = durability::lock(&app_lock_path, false)
            .map_err(|_| error::AppError::conflict("该应用数据目录已由另一个面经宝进程使用。"))?;
        let library_dir = data_dir.join("library");
        let registry_store = library_registry::LibraryRegistryStore::new(&data_dir);
        let (mut registry, registry_error) = match registry_store.load() {
            Ok(registry) => (registry, None),
            Err(error) => (
                library_registry::LibraryRegistry::default(),
                Some(error.message),
            ),
        };
        if registry.legacy_credential_library_id.is_none() {
            let default_path = db::canonical_library_location(&library_dir).ok();
            if let Some(default_path) = default_path {
                registry.legacy_credential_library_id = registry
                    .libraries
                    .iter()
                    .find(|entry| {
                        db::canonical_library_location(std::path::Path::new(&entry.path))
                            .is_ok_and(|path| path == default_path)
                    })
                    .map(|entry| entry.id.clone());
            }
        }
        let mut library = None;
        let mut library_error = registry_error.clone();
        #[cfg(not(feature = "qa-native"))]
        if library_error.is_none() {
            let secrets = AppSecretStore::new(&data_dir)
                .with_library_namespaces(registry.legacy_credential_library_id.clone());
            library_error = secrets
                .recover_pending_restore()
                .err()
                .map(|error| error.message);
        }
        let can_relocate = library_error.is_none();
        if can_relocate {
            let first_run = registry.is_empty();
            let active_record = registry.active().cloned();
            let active_path = active_record
                .as_ref()
                .map(|record| PathBuf::from(&record.path))
                .unwrap_or_else(|| library_dir.clone());
            let expected_id = active_record.as_ref().map(|record| record.id.clone());
            match backup::has_restore_intent(&active_path) {
                Err(error) => library_error = Some(error.message),
                Ok(has_intent) if !first_run && !active_path.is_dir() && !has_intent => {
                    library_error = Some(
                        "资料库路径已失联。请在本地资料库页面重新定位或切换到其他资料库。".into(),
                    );
                }
                Ok(_) => {
                    match tauri::async_runtime::block_on(db::LibraryManager::open_checked(
                        active_path.clone(),
                        expected_id.as_deref(),
                    )) {
                        Ok((manager, library_id)) => {
                            if first_run && active_path == library_dir {
                                registry.legacy_credential_library_id = Some(library_id.clone());
                            }
                            let name = active_record
                                .as_ref()
                                .map(|record| record.name.trim().to_string())
                                .filter(|name| !name.is_empty())
                                .unwrap_or_else(|| {
                                    if first_run {
                                        "默认资料库".into()
                                    } else {
                                        active_path
                                            .file_name()
                                            .and_then(|name| name.to_str())
                                            .unwrap_or("资料库")
                                            .to_string()
                                    }
                                });
                            let now = db::now_iso();
                            if let Err(error) =
                                registry.upsert(&library_id, &name, &active_path, &now)
                            {
                                library_error = Some(error.message);
                            } else if let Err(error) = registry_store.save(&registry) {
                                library_error =
                                    Some(format!("资料库注册表无法保存：{}", error.message));
                            } else {
                                library = Some(manager);
                            }
                        }
                        Err(error) => library_error = Some(error.message),
                    }
                }
            }
        }
        let preferences = preferences::PreferenceStore::new(&data_dir);
        #[cfg(not(feature = "qa-native"))]
        let secrets = AppSecretStore::new(&data_dir)
            .with_library_namespaces(registry.legacy_credential_library_id.clone());
        #[cfg(feature = "qa-native")]
        let secrets = AppSecretStore::default();
        Ok(Self {
            data_dir,
            _application_lock: application_lock,
            library_transition: tokio::sync::Mutex::new(()),
            library_dir,
            registry_store,
            registry: Mutex::new(registry),
            registry_error,
            preferences,
            library: library.map(std::sync::OnceLock::from).unwrap_or_default(),
            can_relocate,
            library_error,
            secrets,
            analysis_cancels: Mutex::new(HashMap::new()),
        })
    }

    pub async fn db(&self) -> Result<db::Database, error::AppError> {
        match self.library.get() {
            Some(library) => library.db().await,
            None => Err(error::AppError::database(
                self.library_error
                    .clone()
                    .unwrap_or_else(|| "本地资料库未初始化。".into()),
            )),
        }
    }

    pub(crate) async fn secrets_for(
        &self,
        db: &db::Database,
    ) -> Result<AppSecretStore, error::AppError> {
        let id = db::read_library_identity(db.pool())
            .await?
            .ok_or_else(|| error::AppError::database("当前资料库缺少凭据绑定身份。"))?;
        Ok(self.secrets.for_library(&id))
    }

    pub fn library_manager(&self) -> Option<&db::LibraryManager> {
        self.library.get()
    }

    pub fn current_library_dir(&self) -> PathBuf {
        self.library
            .get()
            .map(|library| library.directory())
            .unwrap_or_else(|| self.library_dir.clone())
    }

    pub fn library_id(&self) -> Option<String> {
        self.library.get().map(|library| library.library_id())
    }

    pub fn registry_snapshot(&self) -> Result<library_registry::LibraryRegistry, error::AppError> {
        self.registry
            .lock()
            .map(|registry| registry.clone())
            .map_err(|_| error::AppError::internal("资料库注册表不可用。"))
    }

    pub fn register_analysis_cancel(
        &self,
        request_id: &str,
    ) -> Result<RequestCancellation<'_>, error::AppError> {
        let (tx, rx) = tokio::sync::watch::channel(false);
        let mut cancels = self
            .analysis_cancels
            .lock()
            .map_err(|_| error::AppError::internal("请求取消状态不可用。"))?;
        if cancels.contains_key(request_id) {
            return Err(error::AppError::conflict("同一请求正在执行。"));
        }
        cancels.insert(request_id.to_string(), tx);
        Ok(RequestCancellation {
            state: self,
            id: request_id.to_string(),
            receiver: rx,
        })
    }

    pub(crate) fn require_idle(&self) -> Result<(), error::AppError> {
        if self
            .analysis_cancels
            .lock()
            .map_err(|_| error::AppError::internal("请求状态不可用。"))?
            .is_empty()
        {
            return Ok(());
        }
        Err(error::AppError::conflict(
            "有正在执行的模型请求，请先取消或等待完成。",
        ))
    }

    /// A permissions change interrupts in-flight streams and their retry loops.
    pub(crate) fn cancel_model_requests(&self) -> Result<(), error::AppError> {
        let cancels = self
            .analysis_cancels
            .lock()
            .map_err(|_| error::AppError::internal("请求状态不可用。"))?;
        for tx in cancels.values() {
            tx.send_replace(true);
        }
        Ok(())
    }

    pub fn cancel_analysis(&self, request_id: &str) -> bool {
        if let Ok(cancels) = self.analysis_cancels.lock()
            && let Some(tx) = cancels.get(request_id)
        {
            return tx.send(true).is_ok();
        }
        false
    }
}

pub struct RequestCancellation<'a> {
    state: &'a AppState,
    id: String,
    pub receiver: tokio::sync::watch::Receiver<bool>,
}

impl Drop for RequestCancellation<'_> {
    fn drop(&mut self) {
        if let Ok(mut cancels) = self.state.analysis_cancels.lock() {
            cancels.remove(&self.id);
        }
    }
}

#[cfg(feature = "qa-native")]
fn qa_data_dir(identifier: &str) -> Result<PathBuf, error::AppError> {
    const QA_IDENTIFIER: &str = "com.mianjingbao.critical024.qa";
    let rejected = || error::AppError::platform("QA 应用身份或数据目录校验失败。");
    if identifier != QA_IDENTIFIER {
        return Err(rejected());
    }
    let path = PathBuf::from(std::env::var_os("MJB_QA_DATA_DIR").ok_or_else(rejected)?);
    let canonical = std::fs::canonicalize(&path).map_err(|_| rejected())?;
    if !path.is_absolute()
        || path.file_name().and_then(|name| name.to_str()) != Some(QA_IDENTIFIER)
        || canonical.file_name().and_then(|name| name.to_str()) != Some(QA_IDENTIFIER)
        || std::fs::read_to_string(canonical.join("qa-identity.txt"))
            .ok()
            .as_deref()
            != Some(QA_IDENTIFIER)
    {
        return Err(rejected());
    }
    for entry in std::fs::read_dir(&canonical)? {
        validate_qa_entry(&entry?.path())?;
    }
    Ok(canonical)
}

#[cfg(feature = "qa-native")]
fn validate_qa_entry(path: &std::path::Path) -> Result<(), error::AppError> {
    let metadata = std::fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let redirected = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let redirected = metadata.file_type().is_symlink();
    if redirected {
        return Err(error::AppError::platform("QA 数据目录含重解析点。"));
    }
    if metadata.is_dir() {
        for entry in std::fs::read_dir(path)? {
            validate_qa_entry(&entry?.path())?;
        }
    }
    Ok(())
}

/// Serve the bounded PDF import subprocess before opening application state.
#[doc(hidden)]
pub fn run_pdf_import_worker() -> bool {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--mjb-pdf-worker")) {
        services::import_file::worker();
        true
    } else {
        false
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(feature = "qa-native")]
    if let Err(err) = qa_data_dir(context.config().identifier.as_str()) {
        eprintln!("{}", err.message);
        return;
    }
    let app = tauri::Builder::default()
        .manage(window_close::CloseCoordinator::default())
        .on_window_event(window_close::on_window_event)
        .setup(|app| {
            let state = AppState::new(app.handle())?;
            let layout = state
                .preferences
                .load()
                .ok()
                .map(|prefs| prefs.window_layout());
            #[cfg(target_os = "macos")]
            {
                window_close::install_quit_guard(app.handle())?;
                mac_menu::install(app.handle(), state.locale())?;
                app.on_menu_event(mac_menu::dispatch);
            }
            app.manage(state);
            #[cfg(all(feature = "qa-native", target_os = "macos"))]
            if let Some(window) = app.get_webview_window("main") {
                macos_qa::start(window);
            }
            if let (Some(window), Some(layout)) = (app.get_webview_window("main"), layout)
                && (commands::MIN_SIZE.0..=10000).contains(&layout.width)
                && (commands::MIN_SIZE.1..=10000).contains(&layout.height)
            {
                let _ = window.set_size(tauri::LogicalSize::new(layout.width, layout.height));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            speech::begin_dictation,
            speech::end_dictation,
            commands::app_info,
            commands::health_check,
            commands::get_theme_preference,
            commands::set_theme_preference,
            commands::get_accent_preference,
            commands::set_accent_preference,
            commands::get_locale_preference,
            commands::set_locale_preference,
            commands::get_window_layout,
            commands::set_window_layout,
            commands::set_sidebar_collapsed,
            commands::get_workspace_session,
            commands::set_workspace_session,
            commands_business::list_resumes,
            commands_business::get_resume,
            commands_business::create_resume,
            commands_business::update_resume,
            commands_business::delete_resume,
            commands_business::restore_resume,
            commands_business::set_default_resume,
            commands_business::list_job_descriptions,
            commands_business::get_job_description,
            commands_business::create_job_description,
            commands_business::update_job_description,
            commands_business::delete_job_description,
            commands_business::restore_job_description,
            commands_business::list_cases,
            commands_business::get_case,
            commands_business::create_case,
            commands_business::update_case,
            commands_business::delete_case,
            commands_business::restore_case,
            commands_business::get_draft,
            commands_business::save_draft,
            commands_business::discard_draft,
            commands_business::run_analysis,
            commands_business::cancel_analysis,
            commands_business::list_analyses,
            commands_business::get_analysis,
            commands_business::delete_analysis,
            commands_business::run_role_gap,
            commands_business::run_jd_breakdown,
            commands_business::list_role_gaps,
            commands_business::get_role_gap,
            commands_business::list_jd_breakdowns,
            commands_business::get_jd_breakdown,
            commands_business::list_reports,
            commands_business::get_report,
            desktop_files::pick_local_path,
            desktop_files::export_markdown,
            desktop_files::reveal_report,
            services::adaptive::coach_sources,
            services::adaptive::coach_view,
            services::adaptive::temporary::private_practice,
            services::adaptive::reader::coach_memories,
            services::adaptive::coach_action,
            services::adaptive::policy::provider_purposes,
            commands_business::update_report,
            commands_business::delete_report,
            commands_business::restore_report,
            commands_business::submit_feedback,
            commands_business::list_feedback,
            commands_preparation::get_today_mission,
            commands_preparation::get_mission,
            commands_preparation::list_missions,
            commands_preparation::save_mission,
            commands_preparation::create_suggested_mission,
            commands_preparation::set_mission_step_status,
            commands_preparation::list_career_goals,
            commands_preparation::save_career_goal,
            commands_preparation::archive_career_goal,
            commands_preparation::daily_coach_suggestion,
            commands_preparation::list_event_log,
            commands_preparation::export_event_log,
            commands_assets::list_sprint_plans,
            commands_assets::save_sprint_plan,
            commands_assets::generate_sprint_plan,
            commands_assets::list_interview_outcomes,
            commands_assets::save_interview_outcome,
            commands_assets::delete_interview_outcome,
            commands_assets::list_failure_debriefs,
            commands_assets::save_failure_debrief,
            commands_assets::generate_failure_debrief,
            commands_assets::list_active_evidence,
            commands_assets::propose_debrief_memory,
            commands_assets::list_role_tasks,
            commands_assets::get_role_task,
            commands_assets::delete_role_task,
            commands_assets::list_role_task_results,
            commands_assets::start_role_task,
            commands_assets::evaluate_role_task,
            commands_assets::list_company_profiles,
            commands_assets::save_company_profile,
            commands_assets::generate_company_profile,
            commands_assets::list_star_stories,
            commands_assets::save_star_story,
            commands_assets::delete_star_story,
            commands_assets::generate_star_story,
            commands_assets::compute_readiness,
            commands_assets::list_readiness_snapshots,
            commands_assets::import_legacy_local,
            commands_assets::list_legacy_local_imports,
            commands_assets::get_activity_insights,
            commands_assets::get_progress_insights,
            commands_assets::project_legacy_assets,
            commands_business::list_history,
            commands_business::search_library,
            commands_import::parse_import_bytes,
            commands_business::library_status,
            commands_business::import_legacy_library,
            commands_library::list_libraries,
            commands_library::create_library,
            commands_library::register_library,
            commands_library::switch_library,
            commands_audit::audit_summary,
            commands_audit::list_agent_runs,
            commands_audit::get_agent_run,
            commands_audit::list_audit_events,
            commands_backup::preview_backup,
            commands_backup::create_library_backup,
            commands_backup::restore_library_backup,
            commands_business::resolve_object,
            commands_business::list_provider_presets,
            commands_business::get_ai_settings,
            commands_business::save_provider_config,
            commands_business::set_provider_api_key,
            commands_business::clear_provider_api_key,
            commands_business::set_ai_mode,
            commands_business::set_provider_active,
            commands_business::test_ai_connection,
            commands_extended::create_interview,
            commands_extended::submit_interview_answer,
            commands_extended::complete_interview,
            commands_extended::pause_interview,
            commands_extended::resume_interview,
            commands_extended::abort_interview,
            commands_extended::list_interviews,
            commands_extended::get_interview,
            commands_extended::compare_interviews,
            commands_extended::get_interview_report,
            commands_extended::list_training_tasks,
            commands_extended::get_training_task,
            commands_extended::get_training_report,
            commands_extended::generate_training_tasks,
            commands_extended::create_growth_snapshot,
            commands_extended::list_growth_snapshots,
            commands_extended::compare_growth_snapshots,
            commands_extended::create_training_task,
            commands_extended::start_training_task,
            commands_extended::evaluate_training_task,
            commands_extended::retest_training_task,
            commands_extended::generate_training_variant,
            commands_extended::list_skills,
            commands_extended::list_memories,
            commands_extended::propose_memory,
            commands_extended::confirm_memory,
            commands_extended::correct_memory,
            commands_extended::dispute_memory,
            commands_extended::pause_memory,
            commands_extended::delete_memory,
            commands_extended::search_memories,
            commands_extended::assess_weakness,
            commands_extended::coach_context,
            commands_extended::coach,
            commands_extended::agent_tools,
            commands_extended::agent_start_run,
            commands_extended::agent_call_tool,
            window_close::pending_window_close,
            window_close::complete_window_close,
        ])
        .build(context)
        .expect("error while running MianJingBao");
    app.run(window_close::on_app_event);
}

#[cfg(test)]
mod capability_tests {
    #[test]
    fn main_window_capability_only_grants_guarded_close() {
        let raw = include_str!("../capabilities/default.json");
        let value: serde_json::Value = serde_json::from_str(raw).expect("valid capability JSON");
        assert_eq!(value["webviews"], serde_json::json!(["main"]));
        assert!(value.get("remote").is_none());
        assert_eq!(
            value["permissions"],
            serde_json::json!([
                "core:event:allow-listen",
                "core:event:allow-unlisten",
                "core:window:allow-start-dragging",
                "core:window:allow-internal-toggle-maximize",
                "core:window:allow-minimize",
                "core:window:allow-toggle-maximize",
                "core:window:allow-is-maximized",
                "core:window:allow-close",
                "allow-app-preferences",
                "allow-business-data",
                "allow-pending-window-close",
                "allow-complete-window-close"
            ])
        );
    }
}

#[cfg(test)]
pub(crate) fn test_checkpoint(name: &str) {
    use std::io::{Read, Write};
    if std::env::var("MJB_TEST_CHECKPOINT").as_deref() == Ok(name) {
        println!("CHECKPOINT {name}");
        std::io::stdout().flush().unwrap();
        std::io::stdin().read_exact(&mut [0]).unwrap();
    }
}

#[cfg(test)]
mod critical_tests;

#[cfg(test)]
mod agent_eval;
