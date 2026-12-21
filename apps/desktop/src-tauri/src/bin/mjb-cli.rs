//! 面经宝本地资料库维护 CLI。
//!
//! 与桌面 GUI 共用 `db::LibraryManager`、`backup`、`migration` 的打开、锁、
//! 恢复与完整性检查实现，不另写一套恢复逻辑。
//!
//! 安全边界：
//! - 只操作 `--library` 指定的目录，不使用正式 AppData，不读取用户偏好。
//! - 不访问系统 Credential Manager；含密钥备份请在桌面应用内创建。
//! - 不含任何测试钩子或调试端口。

use std::collections::HashMap;
use std::path::PathBuf;

use mianjingbao_desktop_lib::backup::{self, BackupOptions, RestoreOptions};
use mianjingbao_desktop_lib::db::LibraryManager;
use mianjingbao_desktop_lib::providers::secrets::MemorySecretStore;

fn usage() -> &'static str {
    "用法：
  mjb-cli status   --library <目录>
  mjb-cli recover  --library <目录>
  mjb-cli backup   --library <目录> --out <文件>
  mjb-cli restore  --library <目录> --backup <文件> [--target <目录>] [--allow-replace]

说明：
  - status/recover 打开资料库时执行与 GUI 相同的中断恢复和完整性检查。
  - backup 生成不含系统凭据的 .mjbbackup；含密钥备份请在桌面应用内创建。
  - restore 默认恢复到当前资料库；--target 可恢复到已存在的独立目录。"
}

struct Options {
    values: HashMap<String, String>,
    flags: Vec<String>,
}

impl Options {
    fn parse(args: impl Iterator<Item = String>) -> Result<Self, String> {
        let mut values = HashMap::new();
        let mut flags = Vec::new();
        let mut args = args.peekable();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--library" | "--out" | "--backup" | "--target" => {
                    let value = args
                        .next()
                        .filter(|value| !value.starts_with("--"))
                        .ok_or_else(|| format!("{arg} 缺少参数值。"))?;
                    if values
                        .insert(arg.trim_start_matches("--").to_string(), value)
                        .is_some()
                    {
                        return Err(format!("{arg} 不得重复。"));
                    }
                }
                "--allow-replace" if !flags.contains(&arg) => flags.push(arg),
                _ => return Err("无法识别或重复的参数。".into()),
            }
        }
        Ok(Self { values, flags })
    }

    fn required(&self, name: &str) -> Result<String, String> {
        self.values
            .get(name)
            .cloned()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| format!("缺少 --{name}。"))
    }

    fn flag(&self, name: &str) -> bool {
        self.flags.iter().any(|flag| flag == name)
    }
}

fn emit(value: serde_json::Value, code: i32) -> ! {
    println!(
        "{}",
        serde_json::to_string_pretty(&value).unwrap_or_default()
    );
    std::process::exit(code)
}

fn fail(error: mianjingbao_desktop_lib::error::AppError) -> ! {
    emit(
        serde_json::json!({
            "ok": false,
            "code": error.code,
            "message": error.message,
        }),
        1,
    )
}

fn fail_message(message: impl Into<String>) -> ! {
    emit(
        serde_json::json!({"ok": false, "code": "CLI_USAGE", "message": message.into()}),
        2,
    )
}

async fn open(library: &str) -> Result<LibraryManager, mianjingbao_desktop_lib::error::AppError> {
    let directory = PathBuf::from(library);
    if !directory.is_absolute() {
        return Err(mianjingbao_desktop_lib::error::AppError::validation(
            "资料库目录必须是绝对路径。",
        ));
    }
    LibraryManager::open_existing(directory).await
}

async fn status(
    library: &str,
) -> Result<serde_json::Value, mianjingbao_desktop_lib::error::AppError> {
    let manager = open(library).await?;
    let db = manager.db().await?;
    let counts = db.counts().await?;
    Ok(serde_json::json!({
        "ok": true,
        "libraryId": manager.library_id(),
        "directory": manager.directory().to_string_lossy(),
        "database": db.path().to_string_lossy(),
        "schemaVersion": mianjingbao_desktop_lib::db::APP_SCHEMA_VERSION,
        "counts": counts,
    }))
}

async fn backup(
    library: &str,
    out: &str,
) -> Result<serde_json::Value, mianjingbao_desktop_lib::error::AppError> {
    let manager = open(library).await?;
    let lease = manager.backup_lease().await;
    let db = lease
        .as_ref()
        .ok_or_else(|| mianjingbao_desktop_lib::error::AppError::database("资料库未打开。"))?;
    let summary = backup::create_backup(
        db.pool(),
        db.path(),
        &manager.directory(),
        &manager.reports_dir(),
        std::path::Path::new(out),
        &BackupOptions {
            include_credentials: false,
            passphrase: None,
            preferences_path: None,
        },
        None,
    )
    .await?;
    Ok(serde_json::json!({
        "ok": true,
        "backup": summary,
        "credentials": "NOT_INCLUDED_CLI",
    }))
}

async fn restore(
    library: &str,
    backup_path: &str,
    target: Option<&str>,
    allow_replace: bool,
) -> Result<serde_json::Value, mianjingbao_desktop_lib::error::AppError> {
    let manager = open(library).await?;
    let target = target
        .map(PathBuf::from)
        .unwrap_or_else(|| manager.directory());
    let store = MemorySecretStore::new();
    let outcome = manager
        .restore_backup(
            std::path::Path::new(backup_path),
            &target,
            &RestoreOptions {
                expected_manifest: None,
                passphrase: None,
                restore_credentials: false,
                allow_replace,
            },
            &store,
        )
        .await?;
    Ok(serde_json::json!({"ok": true, "restore": outcome}))
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut args = std::env::args().skip(1);
    let command = match args.next() {
        Some(command) => command,
        None => fail_message(usage()),
    };
    if command == "--version" && args.next().is_none() {
        println!("mjb-cli {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let options = match Options::parse(args) {
        Ok(options) => options,
        Err(message) => fail_message(message),
    };
    let library = match options.required("library") {
        Ok(library) => library,
        Err(message) => fail_message(message),
    };
    let result = match command.as_str() {
        "status" | "recover" => status(&library).await,
        "backup" => match options.required("out") {
            Ok(out) => backup(&library, &out).await,
            Err(message) => fail_message(message),
        },
        "restore" => match options.required("backup") {
            Ok(path) => {
                let target = options.values.get("target").cloned();
                restore(
                    &library,
                    &path,
                    target.as_deref(),
                    options.flag("--allow-replace"),
                )
                .await
            }
            Err(message) => fail_message(message),
        },
        "help" | "--help" | "-h" => {
            println!("{}", usage());
            return;
        }
        other => fail_message(format!("未知命令：{other}\n\n{}", usage())),
    };
    match result {
        Ok(value) => emit(value, 0),
        Err(error) => fail(error),
    }
}
