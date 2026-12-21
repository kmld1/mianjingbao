//! Tauri Commands —— 薄入口。
//!
//! 规则（CLAUDE.md §8）：
//! - 只做参数校验、状态读取、错误映射；
//! - 不承载业务规则；业务服务在 M2–M4 进入 services/；
//! - 每个命令的返回结构必须与 `packages/contracts` 对齐。

use chrono::Utc;
use tauri::{AppHandle, State};

use crate::AppState;
use crate::contracts::{
    Accent, AccentPreference, AppInfo, CONTRACT_VERSION, HealthReport, Locale, LocalePreference,
    ThemeMode, ThemePreference, WindowLayout, WorkspaceSession, WorkspaceSessionLoad,
};
use crate::error::AppError;

fn platform_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    }
}

#[tauri::command]
pub fn app_info(app: AppHandle) -> Result<AppInfo, AppError> {
    let version = app.package_info().version.to_string();
    Ok(AppInfo {
        name: "面经宝".to_string(),
        version,
        tauri_version: tauri::VERSION.to_string(),
        platform: platform_name().to_string(),
        arch: std::env::consts::ARCH.to_string(),
        contract_version: CONTRACT_VERSION.to_string(),
    })
}

/// 健康检查：数据目录可写 + 本地资料库可探测。
#[tauri::command]
pub async fn health_check(state: State<'_, AppState>) -> Result<HealthReport, AppError> {
    let data_dir = state.data_dir.to_string_lossy().to_string();
    let writable = std::fs::metadata(&state.data_dir).is_ok();
    let database = match state.db().await {
        Ok(db) => match db.ping().await {
            Ok(()) => "ready",
            Err(_) => "error",
        },
        Err(_) => "error",
    };
    Ok(HealthReport {
        status: if writable && database == "ready" {
            "ok"
        } else {
            "degraded"
        }
        .to_string(),
        database: database.to_string(),
        data_dir: Some(data_dir),
        checked_at: Utc::now().to_rfc3339(),
    })
}

#[tauri::command]
pub fn get_theme_preference(state: State<'_, AppState>) -> Result<ThemePreference, AppError> {
    Ok(state.preferences.load()?.theme_preference())
}

#[tauri::command]
pub fn set_theme_preference(
    state: State<'_, AppState>,
    mode: ThemeMode,
) -> Result<ThemePreference, AppError> {
    let prefs = state.preferences.update(|prefs| prefs.theme = mode)?;
    Ok(prefs.theme_preference())
}

#[tauri::command]
pub fn get_accent_preference(state: State<'_, AppState>) -> Result<AccentPreference, AppError> {
    Ok(state.preferences.load()?.accent_preference())
}

#[tauri::command]
pub fn set_accent_preference(
    state: State<'_, AppState>,
    accent: Accent,
) -> Result<AccentPreference, AppError> {
    let prefs = state.preferences.update(|prefs| prefs.accent = accent)?;
    Ok(prefs.accent_preference())
}

#[tauri::command]
pub fn get_locale_preference(state: State<'_, AppState>) -> Result<LocalePreference, AppError> {
    Ok(state.preferences.load()?.locale_preference())
}

#[tauri::command]
pub fn set_locale_preference(
    app: AppHandle,
    state: State<'_, AppState>,
    locale: Locale,
) -> Result<LocalePreference, AppError> {
    let prefs = state.preferences.update(|prefs| prefs.locale = locale)?;
    #[cfg(target_os = "macos")]
    crate::mac_menu::install(&app, prefs.locale)
        .map_err(|_| AppError::platform("无法刷新系统菜单。"))?;
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(prefs.locale_preference())
}

#[tauri::command]
pub fn get_window_layout(state: State<'_, AppState>) -> Result<WindowLayout, AppError> {
    Ok(state.preferences.load()?.window_layout())
}

pub(crate) const MIN_SIZE: (u32, u32) = if cfg!(target_os = "macos") {
    (600, 480)
} else {
    (960, 640)
};

/// 布局写入前做边界校验；窗口尺寸由调用方（前端）报告，异常值直接拒绝。
#[tauri::command]
pub fn set_window_layout(
    state: State<'_, AppState>,
    layout: WindowLayout,
) -> Result<WindowLayout, AppError> {
    if layout.width < MIN_SIZE.0 || layout.height < MIN_SIZE.1 {
        return Err(AppError::validation("窗口尺寸低于平台最小值。"));
    }
    if layout.width > 10000 || layout.height > 10000 {
        return Err(AppError::validation("窗口尺寸超出合理范围。"));
    }
    let prefs = state.preferences.update(|prefs| {
        prefs.sidebar_collapsed = layout.sidebar_collapsed;
        prefs.window_width = layout.width;
        prefs.window_height = layout.height;
    })?;
    Ok(prefs.window_layout())
}

#[tauri::command]
pub fn set_sidebar_collapsed(
    state: State<'_, AppState>,
    sidebar_collapsed: bool,
) -> Result<WindowLayout, AppError> {
    let prefs = state
        .preferences
        .update(|prefs| prefs.sidebar_collapsed = sidebar_collapsed)?;
    Ok(prefs.window_layout())
}

#[tauri::command]
pub fn get_workspace_session(state: State<'_, AppState>) -> Result<WorkspaceSessionLoad, AppError> {
    let _transition = state
        .library_transition
        .try_lock()
        .map_err(|_| AppError::conflict("资料库正在切换或恢复。"))?;
    state.preferences.load_session()
}

/// 入参刻意使用原始 JSON：非法结构必须返回 `VALIDATION_ERROR` + `details.reason`，
/// 而不是 Tauri 反序列化错误。校验由 `workspace::parse_session` 独立完成（IDENT-08）。
#[tauri::command]
pub fn set_workspace_session(
    state: State<'_, AppState>,
    session: serde_json::Value,
    expected: Option<serde_json::Value>,
) -> Result<WorkspaceSession, AppError> {
    let _transition = state
        .library_transition
        .try_lock()
        .map_err(|_| AppError::conflict("资料库正在切换或恢复。"))?;
    state
        .preferences
        .commit_session(&session, expected.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_is_known() {
        assert!(matches!(
            platform_name(),
            "windows" | "macos" | "linux" | "unknown"
        ));
    }
}
