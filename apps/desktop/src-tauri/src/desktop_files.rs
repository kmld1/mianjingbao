//! Native, user-directed file selection. IPC never accepts a Markdown
//! destination or an arbitrary file to reveal.
use crate::{AppState, backup, db::repo, durability, error::AppError};
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_MARKDOWN: usize = 16 * 1024 * 1024;

fn suggested(title: &str) -> String {
    let clean = title
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .map(|c| {
            if r#"<>:"/\|?*[]#^"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .take(48)
        .collect::<String>();
    let clean = clean.trim_matches(['.', ' ', '-']);
    let prefix = if clean.is_empty() { "Notes" } else { clean };
    format!("MJB - {prefix}.md")
}

#[tauri::command]
pub async fn pick_local_path(kind: String) -> Result<Option<String>, AppError> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        let panel = rfd::AsyncFileDialog::new().set_can_create_directories(true);
        let selected = match kind.as_str() {
            "folder" => panel.pick_folder().await,
            "legacy" => {
                panel
                    .add_filter("SQLite", &["db", "sqlite", "sqlite3"])
                    .pick_file()
                    .await
            }
            "backup" => {
                panel
                    .add_filter("MianJingBao", &["mjbbackup"])
                    .set_file_name(format!(
                        "MJB-{}.mjbbackup",
                        chrono::Local::now().format("%Y%m%d-%H%M%S")
                    ))
                    .save_file()
                    .await
            }
            "restore" => {
                panel
                    .add_filter("MianJingBao", &["mjbbackup"])
                    .pick_file()
                    .await
            }
            _ => return Err(AppError::validation("未知文件类型。")),
        };
        selected
            .map(|file| {
                file.path()
                    .to_str()
                    .map(str::to_owned)
                    .ok_or_else(|| AppError::validation("请选择可显示的目录名。"))
            })
            .transpose()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = kind;
        Err(AppError::platform("当前系统不支持文件选择。"))
    }
}

fn write_markdown(path: &Path, body: &str) -> Result<(), AppError> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|suffix| suffix.eq_ignore_ascii_case("md"))
        || body.is_empty()
        || body.len() > MAX_MARKDOWN
    {
        return Err(AppError::validation("请选择新的 Markdown 文件。"));
    }
    backup::ordinary_path(path)?;
    if path.try_exists()? {
        return Err(AppError::conflict("已有同名文件，请选择新文件名。"));
    }
    let tmp = path.with_file_name(format!(".mjb-export-{}", uuid::Uuid::new_v4()));
    let result = durability::create_synced(&tmp, body.as_bytes())
        .and_then(|()| durability::rename(&tmp, path, false));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(Into::into)
}

#[tauri::command]
pub async fn export_markdown(title: String, markdown: String) -> Result<bool, AppError> {
    #[cfg(any(windows, target_os = "macos"))]
    {
        let Some(file) = rfd::AsyncFileDialog::new()
            .set_file_name(suggested(&title))
            .add_filter("Markdown", &["md"])
            .save_file()
            .await
        else {
            return Ok(false);
        };
        write_markdown(file.path(), &markdown)?;
        Ok(true)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (title, markdown);
        Err(AppError::platform("当前平台不支持保存。"))
    }
}

async fn active_report(state: &AppState, id: &str) -> Result<PathBuf, AppError> {
    let db = state.db().await?;
    let dir = db.reports_dir();
    let report = repo::report::get(db.pool(), &dir, id)
        .await?
        .filter(|x| x.deleted_at.is_none())
        .ok_or_else(|| AppError::new("NOT_FOUND", "报告不存在。"))?;
    let path = repo::report::report_path(&dir, &report.file_name)?;
    backup::ordinary_path(&path)?;
    if !path.is_file() {
        return Err(AppError::new("NOT_FOUND", "未找到报告文件。"));
    }
    Ok(path)
}

#[tauri::command]
pub async fn reveal_report(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let path = active_report(&state, &id).await?;
    #[cfg(target_os = "macos")]
    {
        if !std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .status()?
            .success()
        {
            return Err(AppError::platform("无法在访达显示报告。"));
        }
    }
    #[cfg(windows)]
    {
        let explorer = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or_else(|| AppError::platform("无法定位系统目录。"))?
            .join("explorer.exe");
        std::process::Command::new(explorer)
            .arg("/select,")
            .arg(path)
            .spawn()?;
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_names_atomic_publication_and_collisions() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("模拟 面试 {}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let title = suggested("../我的|笔记: # [1] \u{202e}Doc");
        assert!(!title.contains(['|', ':', '/', '#', '[', ']', '\u{202e}']));
        let file = dir.join(&title);
        write_markdown(&file, "# 复盘\n\nI owned the API.\n").unwrap();
        assert_eq!(
            write_markdown(&file, "replacement").unwrap_err().code,
            "CONFLICT"
        );
        assert_eq!(
            std::fs::read_to_string(file).unwrap(),
            "# 复盘\n\nI owned the API.\n"
        );
        assert!(write_markdown(&dir.join("unsafe.txt"), "bad").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&dir, dir.join("alias")).unwrap();
            assert!(write_markdown(&dir.join("alias/test.md"), "bad").is_err());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
