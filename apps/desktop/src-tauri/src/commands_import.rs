//! F38 文件导入 Commands：路径导入与前端字节导入共用同一解析核心。

use crate::error::AppError;
use crate::services::import_file::{self, ParseImportBytesInput, ParsedImportFile};

#[tauri::command]
pub async fn parse_import_bytes(
    input: ParseImportBytesInput,
) -> Result<ParsedImportFile, AppError> {
    let permit = IMPORT_PARSER
        .try_acquire()
        .map_err(|_| AppError::new("IMPORT_BUSY", "另一个文件正在解析，请稍后重试。"))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        import_file::parse_bytes_input(&input)
    })
    .await
    .map_err(|_| AppError::validation("文件解析失败。"))?
}

static IMPORT_PARSER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
