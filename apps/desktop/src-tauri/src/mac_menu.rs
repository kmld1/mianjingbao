//! AppKit owns Command shortcuts. The renderer owns tab state and draft guards.
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as System, Submenu};
use tauri::{AppHandle, Emitter, Manager};

pub fn install(app: &AppHandle, locale: crate::contracts::Locale) -> tauri::Result<()> {
    let en = matches!(locale, crate::contracts::Locale::En);
    let tr = |zh: &'static str, english: &'static str| if en { english } else { zh };
    let settings = MenuItem::with_id(
        app,
        "settings",
        tr("设置…", "Settings…"),
        true,
        Some("Cmd+,"),
    )?;
    let search = MenuItem::with_id(
        app,
        "search",
        tr("查找或跳转…", "Find or jump…"),
        true,
        Some("Cmd+K"),
    )?;
    let close = MenuItem::with_id(
        app,
        "close",
        tr("关闭标签或窗口", "Close Tab or Window"),
        true,
        Some("Cmd+W"),
    )?;
    let show = MenuItem::with_id(
        app,
        "workspace",
        tr("显示工作区", "Show Workspace"),
        true,
        None::<&str>,
    )?;
    let menu = Submenu::with_items(
        app,
        "面经宝",
        true,
        &[
            &System::about(
                app,
                None,
                Some(tauri::menu::AboutMetadata {
                    name: Some("面经宝".into()),
                    version: Some(app.package_info().version.to_string()),
                    ..Default::default()
                }),
            )?,
            &settings,
            &System::separator(app)?,
            &System::services(app, None)?,
            &System::separator(app)?,
            &System::hide(app, None)?,
            &System::hide_others(app, None)?,
            &System::show_all(app, None)?,
            &System::separator(app)?,
            &System::quit(app, None)?,
        ],
    )?;
    let file = Submenu::with_items(app, tr("文件", "File"), true, &[&close])?;
    let edit = Submenu::with_items(
        app,
        tr("编辑", "Edit"),
        true,
        &[
            &System::undo(app, None)?,
            &System::redo(app, None)?,
            &System::separator(app)?,
            &System::cut(app, None)?,
            &System::copy(app, None)?,
            &System::paste(app, None)?,
            &System::select_all(app, None)?,
            &System::separator(app)?,
            &search,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        tr("窗口", "Window"),
        true,
        &[
            &System::minimize(app, None)?,
            &System::maximize(app, None)?,
            &System::fullscreen(app, None)?,
            &show,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&menu, &file, &edit, &window])?)?;
    window.set_as_windows_menu_for_nsapp()
}

pub fn reveal(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn dispatch(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let action = event.id().as_ref();
    if matches!(action, "search" | "settings" | "workspace") {
        reveal(app);
    }
    if matches!(action, "search" | "settings" | "close") {
        let _ = app.emit_to("main", "mjb:menu", action);
    }
}
