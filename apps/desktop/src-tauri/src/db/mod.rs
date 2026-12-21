//! G2 本地数据层：SQLite + SQLx。
//!
//! - 单一事实来源：`mianjingbao-v3.db`（应用数据目录下 `library/`）。
//! - 版本化迁移：编译期嵌入 `migrations/`，由 SQLx 维护 `_sqlx_migrations`。
//! - 高版本保护：目标库迁移版本高于本程序时拒绝打开，不覆盖更高版本数据。
//! - 单本地所有者：`local_owner` 只有一行；旧 `userId` 仅作 `legacy_user_id`。

pub mod models;
pub mod repo;
pub mod role_task_seeds;

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};

use crate::error::AppError;

pub static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

/// 本程序支持的最高迁移版本。与 `migrations/` 文件名前缀保持一致。
pub const APP_SCHEMA_VERSION: i64 = 11;

/// 统一时间戳：UTC ISO-8601 毫秒 + `+00:00`。
pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, false)
}

/// A successful optimistic update must consume the old token, even if the
/// previous edit happened in this millisecond or the clock went backwards.
pub(crate) fn next_revision(previous: Option<&str>) -> String {
    let next = previous
        .and_then(|text| text.parse::<chrono::DateTime<Utc>>().ok())
        .and_then(|stamp| stamp.checked_add_signed(chrono::Duration::milliseconds(1)));
    let now = Utc::now();
    next.unwrap_or(now)
        .max(now)
        .to_rfc3339_opts(SecondsFormat::Millis, false)
}

#[test]
fn optimistic_revision_advances_past_a_future_token() {
    assert_eq!(
        next_revision(Some("2099-01-01T00:00:00.999+00:00")),
        "2099-01-01T00:00:01.000+00:00"
    );
}

#[derive(Clone)]
pub struct Database {
    pool: SqlitePool,
    path: PathBuf,
}

/// 资料库管理器：允许导入/恢复完成后原子切换到新库，同时保持命令层使用克隆的 pool。
///
/// 同一进程内切换资料库时，先打开并校验目标库，再替换连接与目录锁；
/// 任何一步失败都保留当前库，不留下半切换状态。
pub struct LibraryManager {
    inner: tokio::sync::RwLock<Option<Database>>,
    path: std::sync::Mutex<PathBuf>,
    directory: std::sync::RwLock<PathBuf>,
    library_id: std::sync::RwLock<String>,
    _process_lock: std::sync::Mutex<crate::migration::LibraryLock>,
}

impl LibraryManager {
    pub async fn open(directory: PathBuf) -> Result<Self, AppError> {
        Self::open_checked(directory, None)
            .await
            .map(|(manager, _)| manager)
    }

    /// 打开资料库并核验稳定身份。`expected_id` 来自注册表；不一致时拒绝打开，
    /// 避免把复制/替换到同一路径的其他资料库当成原库。
    pub async fn open_checked(
        directory: PathBuf,
        expected_id: Option<&str>,
    ) -> Result<(Self, String), AppError> {
        Self::open_internal(directory, expected_id, expected_id.is_some()).await
    }

    pub async fn open_existing(directory: PathBuf) -> Result<Self, AppError> {
        Self::open_internal(directory, None, true)
            .await
            .map(|(manager, _)| manager)
    }

    async fn open_internal(
        directory: PathBuf,
        expected_id: Option<&str>,
        must_exist: bool,
    ) -> Result<(Self, String), AppError> {
        let directory = canonical_library_location(&directory)?;
        if must_exist && !directory.is_dir() && !crate::backup::has_restore_intent(&directory)? {
            return Err(library_not_found());
        }
        let process_lock = crate::migration::library_lock(&directory)?;
        crate::backup::recover_interrupted_restore(&directory)?;
        std::fs::create_dir_all(&directory)?;
        crate::migration::recover_imports(&directory)?;
        let path = resolve_library_path(&directory);
        if must_exist && !path.is_file() {
            return Err(library_not_found());
        }
        crate::backup::ordinary_path(&path)?;
        let db = Database::open(&path).await?;
        let library_id = ensure_library_identity(db.pool(), expected_id).await?;
        repo::report::recover(db.pool(), &directory.join("reports")).await?;
        Ok((
            Self {
                inner: tokio::sync::RwLock::new(Some(db)),
                path: std::sync::Mutex::new(path),
                directory: std::sync::RwLock::new(directory),
                library_id: std::sync::RwLock::new(library_id.clone()),
                _process_lock: std::sync::Mutex::new(process_lock),
            },
            library_id,
        ))
    }

    pub fn path(&self) -> PathBuf {
        self.path
            .lock()
            .map(|path| path.clone())
            .unwrap_or_else(|_| self.directory().join(DEFAULT_DATABASE_FILE))
    }

    pub fn directory(&self) -> PathBuf {
        self.directory
            .read()
            .map(|directory| directory.clone())
            .unwrap_or_default()
    }

    pub fn reports_dir(&self) -> PathBuf {
        self.directory().join("reports")
    }

    pub fn library_id(&self) -> String {
        self.library_id
            .read()
            .map(|id| id.clone())
            .unwrap_or_default()
    }

    /// 切换到已存在的资料库目录。目标必须已有数据库文件；创建新库由注册表流程负责。
    ///
    /// 成功后才替换当前连接、目录与进程锁。目标被其他进程占用、路径失联、
    /// 身份不一致或数据库无法打开时，当前库保持可用。
    pub async fn switch_to(
        &self,
        target: &Path,
        expected_id: Option<&str>,
    ) -> Result<(String, PathBuf), AppError> {
        let target = canonical_library_location(target)?;
        let mut guard = self.inner.write().await;
        let current = self.directory();
        if target == current {
            return Err(AppError::conflict("该资料库已经是当前资料库。"));
        }
        if target.starts_with(&current) || current.starts_with(&target) {
            return Err(AppError::validation("目标资料库不得与当前资料库目录重叠。"));
        }
        let target_lock = crate::migration::library_lock(&target)?;
        crate::backup::recover_interrupted_restore(&target)?;
        if !target.is_dir() {
            return Err(library_not_found());
        }
        crate::migration::recover_imports(&target)?;
        let path = resolve_library_path(&target);
        if !path.is_file() {
            return Err(library_not_found());
        }
        crate::backup::ordinary_path(&path)?;
        let db = Database::open(&path).await?;
        let library_id = match ensure_library_identity(db.pool(), expected_id).await {
            Ok(id) => id,
            Err(error) => {
                db.close().await;
                return Err(error);
            }
        };
        repo::report::recover(db.pool(), &target.join("reports")).await?;

        if let Some(old) = guard.take() {
            old.close().await;
        }
        *guard = Some(db);
        if let Ok(mut current_path) = self.path.lock() {
            *current_path = path;
        }
        if let Ok(mut current_dir) = self.directory.write() {
            *current_dir = target.clone();
        }
        if let Ok(mut id) = self.library_id.write() {
            *id = library_id.clone();
        }
        if let Ok(mut lock) = self._process_lock.lock() {
            *lock = target_lock;
        }
        Ok((library_id, target))
    }

    pub async fn db(&self) -> Result<Database, AppError> {
        self.inner
            .read()
            .await
            .clone()
            .ok_or_else(|| AppError::database("本地资料库未打开，请重启应用或检查资料库位置。"))
    }

    pub async fn backup_lease(&self) -> tokio::sync::RwLockReadGuard<'_, Option<Database>> {
        self.inner.read().await
    }

    pub async fn import_legacy(
        &self,
        request: crate::migration::ImportRequest,
    ) -> Result<models::ImportOutcome, AppError> {
        let mut guard = self.inner.write().await;
        if self.path()
            != canonical_library_location(&request.library_dir)?.join(DEFAULT_DATABASE_FILE)
        {
            return Err(AppError::conflict(
                "当前资料库使用自定义路径，不能覆盖导入。",
            ));
        }
        if let Some(old) = guard.take() {
            old.close().await;
        }
        let directory = request.library_dir.clone();
        let previous_id = self.library_id();
        let outcome = crate::migration::import_legacy_locked(request).await;
        crate::migration::recover_imports(&directory)?;
        let reopened = Database::open(&self.path()).await;
        match reopened {
            Ok(db) => {
                // 导入会重建数据库文件；稳定身份属于资料库位置，不能被导入源覆盖。
                if let Err(error) = ensure_library_identity(db.pool(), Some(&previous_id)).await {
                    db.close().await;
                    return Err(error);
                }
                *guard = Some(db);
                outcome
            }
            Err(error) => Err(error),
        }
    }

    /// 校验候选数据库后提交目录及凭据，提交前保持新连接不可见。
    pub async fn restore_backup(
        &self,
        backup_path: &Path,
        target_dir: &Path,
        options: &crate::backup::RestoreOptions,
        store: &dyn crate::providers::secrets::SecretStore,
    ) -> Result<crate::backup::RestoreOutcome, AppError> {
        use crate::backup;
        use crate::providers::secrets::RestoreIdentity;

        let mut guard = self.inner.write().await;
        let canonical_target = canonical_library_location(target_dir)?;
        let current = self.directory();
        let switched = canonical_target == current;
        if !switched
            && (canonical_target.starts_with(&current) || current.starts_with(&canonical_target))
        {
            return Err(AppError::validation("恢复目标不得与当前资料库重叠。"));
        }
        let target_dir = if switched {
            current.as_path()
        } else {
            canonical_target.as_path()
        };
        let work_parent = target_dir
            .parent()
            .ok_or_else(|| AppError::validation("恢复目标路径无效。"))?;
        let old_path = self.path();
        if guard.is_none() {
            return Err(AppError::conflict("请先重新打开当前资料库再继续恢复。"));
        }
        let _target_lock = if switched {
            None
        } else {
            Some(crate::migration::library_lock(target_dir)?)
        };
        if !switched {
            backup::recover_interrupted_restore(target_dir)?;
        }
        let (original_id, original_schema) = if switched {
            (Some(self.library_id()), Some(APP_SCHEMA_VERSION))
        } else {
            restore_target_identity(target_dir).await?
        };
        let restored_id = original_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let prepared = backup::prepare_restore(backup_path, work_parent, options).await?;
        let entries = prepared.credentials.as_deref();
        let credential_lease = if let Some(entries) = entries {
            match store.begin_restore(
                target_dir,
                RestoreIdentity {
                    original_library_id: original_id,
                    original_schema,
                    restored_library_id: restored_id.clone(),
                    backup_schema: prepared.manifest.schema_version,
                },
                entries,
            ) {
                Ok(lease) => Some(lease),
                Err(error) => {
                    let _ = std::fs::remove_dir_all(&prepared.work_dir);
                    return Err(error);
                }
            }
        } else {
            None
        };
        let operation = credential_lease
            .as_ref()
            .map(|lease| lease.operation())
            .transpose()?;
        if switched && let Some(old) = guard.take() {
            old.close().await;
        }
        let mut candidate = None;
        let staged = async {
            let applied = backup::apply_prepared_with_credentials(&prepared, target_dir, options.allow_replace, operation)?;
            let database_path = target_dir.join(&applied.database_file);
            backup::verify_database_file(&database_path, Some(applied.schema_version), Some(&applied.counts)).await?;
            let opened = candidate.insert(Database::open(&database_path).await?);
            // A restored grant must never silently re-authorize outbound calls.
            sqlx::query("DELETE FROM provider_grant").execute(opened.pool()).await.map_err(map_sqlx)?;
            sqlx::query("DELETE FROM app_config WHERE key IN ('ai.mode','ai.active_provider')").execute(opened.pool()).await.map_err(map_sqlx)?;
            sqlx::query("UPDATE app_config SET value=json_set(value,'$.cloudConsent',json('false'),'$.enabled',json('false')) WHERE key GLOB 'ai.provider.*'").execute(opened.pool()).await.map_err(map_sqlx)?;
            sqlx::query("INSERT INTO library_meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                .bind(LIBRARY_ID_KEY)
                .bind(&restored_id)
                .execute(opened.pool())
                .await
                .map_err(map_sqlx)?;
            if !switched {
                opened.close().await;
                candidate = None;
            }
            if let (Some(lease), Some(entries)) = (&credential_lease, entries) {
                lease.write_credentials(entries)?;
            }
            Ok::<_, AppError>(applied)
        }.await;
        let applied = match staged {
            Ok(applied) => applied,
            Err(error) => {
                if let Some(db) = candidate.take() {
                    db.close().await;
                }
                if let Some(lease) = &credential_lease {
                    lease.finish()?;
                } else {
                    backup::recover_interrupted_restore(target_dir)?;
                }
                if switched {
                    *guard = Some(Database::open(&old_path).await?);
                }
                return Err(error);
            }
        };
        let commit = if let Some(lease) = &credential_lease {
            lease.commit()
        } else {
            backup::commit_restore(&applied)
        };
        if let Err(error) = commit {
            if let Some(db) = candidate.take() {
                db.close().await;
            }
            return Err(error);
        }
        if let Some(db) = candidate {
            *self
                .path
                .lock()
                .map_err(|_| AppError::internal("资料库路径不可用。"))? = db.path().to_owned();
            *guard = Some(db);
        }
        Ok(crate::backup::RestoreOutcome {
            target_dir: target_dir.to_string_lossy().to_string(),
            database_file: applied.database_file.clone(),
            counts: applied.counts.clone(),
            report_count: applied.report_count,
            credentials_restored: credential_lease.is_some(),
            workspace_restored: false,
            workspace_restore_error: None,
            pre_restore_dir: applied
                .pre_restore_dir
                .as_ref()
                .map(|path| path.to_string_lossy().to_string()),
            switched_current_library: switched,
            workspace_preferences: applied.workspace_preferences.clone(),
        })
    }
}

fn library_not_found() -> AppError {
    AppError::new("LIBRARY_NOT_FOUND", "目标目录不是可用的面经宝资料库。")
}

async fn restore_target_identity(target: &Path) -> Result<(Option<String>, Option<i64>), AppError> {
    let database = resolve_library_path(target);
    crate::backup::ordinary_path(&database)?;
    if !database.is_file() {
        return Ok((None, None));
    }
    let Ok(pool) = crate::backup::open_readonly(&database).await else {
        return Ok((None, None));
    };
    let schema = sqlx::query_scalar::<_, Option<i64>>("SELECT MAX(version) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .ok()
        .flatten();
    let original_id = read_library_identity(&pool).await.ok().flatten();
    pool.close().await;
    if schema.is_some_and(|version| version > APP_SCHEMA_VERSION) {
        return Err(AppError::new(
            "DB_NEWER_THAN_APP",
            "不能替换更高版本的资料库。",
        ));
    }
    Ok((original_id, schema))
}

pub(crate) fn canonical_library_location(path: &Path) -> Result<PathBuf, AppError> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(AppError::validation("恢复目标路径无效。"));
    }
    crate::backup::ordinary_path(path)?;
    if path.try_exists()? {
        Ok(path.canonicalize()?)
    } else {
        let mut candidate = path.to_path_buf();
        let mut missing = Vec::new();
        while !candidate.try_exists()? {
            missing.push(
                candidate
                    .file_name()
                    .ok_or_else(|| AppError::validation("恢复目标路径无效。"))?
                    .to_os_string(),
            );
            candidate.pop();
        }
        let mut resolved = candidate.canonicalize()?;
        for part in missing.into_iter().rev() {
            resolved.push(part);
        }
        Ok(resolved)
    }
}

/// 资料库指针（`library.json`）。只允许同目录文件名，禁止路径穿越。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPointer {
    pub database: String,
    pub updated_at: String,
}

pub const DEFAULT_DATABASE_FILE: &str = "mianjingbao-v3.db";
pub const LIBRARY_POINTER_FILE: &str = "library.json";

/// 资料库稳定身份键。随数据库复制/移动保留，不依赖目录名或 UI 名称。
pub const LIBRARY_ID_KEY: &str = "libraryId";
/// 资料库可读名称键（注册表仍是名称的事实来源，此值用于移动后回退展示）。
pub const LIBRARY_NAME_KEY: &str = "libraryName";

pub async fn read_library_identity(pool: &SqlitePool) -> Result<Option<String>, AppError> {
    sqlx::query_scalar("SELECT value FROM library_meta WHERE key = ?1")
        .bind(LIBRARY_ID_KEY)
        .fetch_optional(pool)
        .await
        .map_err(map_sqlx)
}

/// 读取或建立稳定身份。已有身份与调用方预期不一致时拒绝，不覆盖库内身份。
pub async fn ensure_library_identity(
    pool: &SqlitePool,
    expected: Option<&str>,
) -> Result<String, AppError> {
    if let Some(existing) = read_library_identity(pool).await? {
        if let Some(expected) = expected
            && expected != existing
        {
            return Err(AppError::new(
                "LIBRARY_IDENTITY_MISMATCH",
                "资料库身份与注册记录不一致。请确认该路径未被其他资料库替换。",
            )
            .with_details(serde_json::json!({
                "expectedLibraryId": expected,
                "actualLibraryId": existing
            })));
        }
        return Ok(existing);
    }
    let id = expected
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    sqlx::query(
        "INSERT INTO library_meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO NOTHING",
    )
    .bind(LIBRARY_ID_KEY)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(id)
}

pub async fn set_library_name(pool: &SqlitePool, name: &str) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO library_meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(LIBRARY_NAME_KEY)
    .bind(name.trim())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

pub async fn read_library_name(pool: &SqlitePool) -> Result<Option<String>, AppError> {
    sqlx::query_scalar("SELECT value FROM library_meta WHERE key = ?1")
        .bind(LIBRARY_NAME_KEY)
        .fetch_optional(pool)
        .await
        .map_err(map_sqlx)
}

pub fn resolve_library_path(library_dir: &Path) -> PathBuf {
    let pointer_path = library_dir.join(LIBRARY_POINTER_FILE);
    if let Ok(raw) = std::fs::read_to_string(&pointer_path)
        && let Ok(pointer) = serde_json::from_str::<LibraryPointer>(&raw)
    {
        let name = pointer.database.trim();
        let safe = !name.is_empty()
            && !name.contains("..")
            && !name.contains('/')
            && !name.contains(['\\', ':'])
            && Path::new(name)
                .extension()
                .map(|ext| ext.eq_ignore_ascii_case("db"))
                .unwrap_or(false);
        if safe {
            return library_dir.join(name);
        }
    }
    library_dir.join(DEFAULT_DATABASE_FILE)
}

pub fn write_library_pointer(library_dir: &Path, database: &str) -> Result<(), AppError> {
    let pointer = LibraryPointer {
        database: database.to_string(),
        updated_at: now_iso(),
    };
    let raw = serde_json::to_string_pretty(&pointer)
        .map_err(|_| AppError::internal("资料库指针序列化失败。"))?;
    let temp = library_dir.join(format!(".{LIBRARY_POINTER_FILE}.tmp"));
    std::fs::write(&temp, raw)?;
    std::fs::rename(temp, library_dir.join(LIBRARY_POINTER_FILE))?;
    Ok(())
}

impl Database {
    pub(crate) fn reports_dir(&self) -> PathBuf {
        self.path.with_file_name("reports")
    }

    pub async fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await
            .map_err(map_sqlx)?;
        Self::prepare(pool, path.to_path_buf()).await
    }

    /// 测试专用：内存数据库。`max_connections(1)` 保证所有连接看到同一内存库。
    pub async fn open_in_memory() -> Result<Self, AppError> {
        let options = SqliteConnectOptions::new()
            .filename(":memory:")
            .create_if_missing(true)
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .map_err(map_sqlx)?;
        Self::prepare(pool, PathBuf::from(":memory:")).await
    }

    async fn prepare(pool: SqlitePool, path: PathBuf) -> Result<Self, AppError> {
        guard_newer_than_app(&pool).await?;
        if path.is_absolute() {
            protect_upgrade(&pool, &path).await?;
        }
        MIGRATOR.run(&pool).await.map_err(|err| {
            AppError::database(format!("本地资料库迁移失败：{}", migrate_error_kind(&err)))
        })?;
        ensure_owner(&pool).await?;
        let db = Self { pool, path };
        db.ping().await?;
        Ok(db)
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 关闭连接池。用于导入前释放目标文件句柄（Windows 文件替换需要）。
    pub async fn close(&self) {
        self.pool.close().await;
    }

    pub async fn ping(&self) -> Result<(), AppError> {
        sqlx::query("SELECT 1")
            .execute(&self.pool)
            .await
            .map_err(map_sqlx)?;
        Ok(())
    }

    pub async fn apply_migrations(&self) -> Result<(), AppError> {
        MIGRATOR.run(&self.pool).await.map_err(|err| {
            AppError::database(format!("本地资料库迁移失败：{}", migrate_error_kind(&err)))
        })
    }

    pub async fn counts(&self) -> Result<models::LibraryCounts, AppError> {
        let count = |sql: &'static str| async move {
            sqlx::query_scalar::<_, i64>(sql)
                .fetch_one(&self.pool)
                .await
                .map_err(map_sqlx)
        };
        Ok(models::LibraryCounts {
            resumes: count("SELECT COUNT(*) FROM resume WHERE deleted_at IS NULL").await?,
            job_descriptions: count(
                "SELECT COUNT(*) FROM job_description WHERE deleted_at IS NULL",
            )
            .await?,
            analyses: count("SELECT COUNT(*) FROM analysis WHERE deleted_at IS NULL").await?,
            interviews: count("SELECT COUNT(*) FROM interview_session").await?,
            training_tasks: count("SELECT COUNT(*) FROM training_task").await?,
            reports: count("SELECT COUNT(*) FROM report_document WHERE deleted_at IS NULL").await?,
            history: count("SELECT COUNT(*) FROM history_record").await?,
            evidence: count("SELECT COUNT(*) FROM evidence_chain").await?,
            memories: count("SELECT COUNT(*) FROM memory_item WHERE deleted_at IS NULL").await?,
        })
    }

    /// 从 `migration_source_state` 读取导入摘要。
    pub async fn migration_summary(&self) -> Result<Option<models::MigrationSummary>, AppError> {
        let row = sqlx::query(
            "SELECT source_path, source_sha256, imported_at, manifest_json FROM migration_source_state WHERE id = 1",
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx)?;
        use sqlx::Row;
        Ok(row.map(|row| models::MigrationSummary {
            source_path: row.get("source_path"),
            source_sha256: row.get("source_sha256"),
            imported_at: row.get("imported_at"),
            report: serde_json::from_str(&row.get::<String, _>("manifest_json"))
                .unwrap_or_else(|_| serde_json::json!({"status":"CORRUPT_MANIFEST"})),
        }))
    }

    pub async fn owner(&self) -> Result<models::Owner, AppError> {
        use sqlx::Row;
        let row = sqlx::query(
            "SELECT id, display_name, locale, theme, created_at FROM local_owner LIMIT 1",
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(map_sqlx)?
        .ok_or_else(|| AppError::new("DATABASE_ERROR", "本地所有者缺失，资料库可能未初始化。"))?;
        Ok(models::Owner {
            id: row.get("id"),
            display_name: row.get("display_name"),
            locale: row.get("locale"),
            theme: row.get("theme"),
            created_at: row.get("created_at"),
        })
    }
}

async fn ensure_owner(pool: &SqlitePool) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO local_owner(id, legacy_user_id, display_name, locale, theme, created_at)
         VALUES ('local_owner', NULL, NULL, 'zh-CN', 'system', ?) ON CONFLICT(id) DO NOTHING",
    )
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO library_meta(key, value) VALUES ('schemaVersion', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(APP_SCHEMA_VERSION.to_string())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

// SQLx migrates tables in place. Keep a verified, recoverable pre-upgrade database
// next to the library; the forward migration does not change reports or attachments.
async fn protect_upgrade(pool: &SqlitePool, path: &Path) -> Result<(), AppError> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='_sqlx_migrations')",
    )
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    if !exists {
        return Ok(());
    }
    let version: i64 = sqlx::query_scalar("SELECT coalesce(max(version),0) FROM _sqlx_migrations")
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
    if !(1..APP_SCHEMA_VERSION).contains(&version) {
        return Ok(());
    }
    let root = path
        .parent()
        .ok_or_else(|| AppError::validation("资料库位置无效。"))?;
    let dir = root.join("backups");
    crate::backup::ordinary_path(&dir)?;
    std::fs::create_dir_all(&dir)?;
    let name = format!("before-v{version}-{}", uuid::Uuid::new_v4());
    if version == 10 {
        crate::backup::create_backup(
            pool,
            path,
            root,
            &root.join("reports"),
            &dir.join(format!("{name}.mjbbackup")),
            &crate::backup::BackupOptions {
                include_credentials: false,
                passphrase: None,
                preferences_path: None,
            },
            None,
        )
        .await?;
    } else {
        let dest = dir.join(format!("{name}.db"));
        crate::backup::snapshot_database(pool, &dest).await?;
        let copy = crate::backup::open_readonly(&dest).await?;
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&copy)
            .await
            .map_err(map_sqlx)?;
        copy.close().await;
        if integrity != "ok" {
            return Err(AppError::database("升级前副本未通过完整性检查。"));
        }
    }
    Ok(())
}

/// 高版本数据保护：如果目标库已有本程序不认识的迁移版本，拒绝写入。
async fn guard_newer_than_app(pool: &SqlitePool) -> Result<(), AppError> {
    let has_table: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_one(pool)
    .await
    .map_err(map_sqlx)?;
    if has_table == 0 {
        return Ok(());
    }
    let max_version: Option<i64> = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)?;
    if let Some(version) = max_version
        && version > APP_SCHEMA_VERSION
    {
        return Err(AppError::new(
            "DB_NEWER_THAN_APP",
            "本地资料库由更高版本的面经宝创建。请升级应用后再打开；本程序不会覆盖更高版本数据。",
        )
        .with_details(serde_json::json!({
            "databaseVersion": version,
            "appVersion": APP_SCHEMA_VERSION
        })));
    }
    Ok(())
}

pub fn map_sqlx(err: sqlx::Error) -> AppError {
    match &err {
        sqlx::Error::RowNotFound => AppError::new("NOT_FOUND", "请求的数据不存在或已被删除。"),
        sqlx::Error::PoolTimedOut | sqlx::Error::PoolClosed => {
            AppError::database("本地资料库繁忙或已关闭，请稍后重试。")
        }
        sqlx::Error::Database(db) => {
            let message = db.message();
            if message.contains("UNIQUE constraint failed") {
                AppError::conflict("数据已存在或已被其他操作修改，请刷新后重试。")
            } else if message.contains("FOREIGN KEY constraint failed") {
                AppError::validation("关联的数据不存在或已被删除。")
            } else if message.contains("CHECK constraint failed") {
                AppError::validation("数据不满足完整性约束。")
            } else {
                AppError::database("本地资料库操作失败，数据未被修改。")
            }
        }
        _ => AppError::database("本地资料库操作失败，数据未被修改。"),
    }
}

fn migrate_error_kind(err: &sqlx::migrate::MigrateError) -> &'static str {
    use sqlx::migrate::MigrateError;
    match err {
        MigrateError::VersionMissing(_) => "目标库版本高于当前应用",
        MigrateError::VersionNotPresent(_) => "目标库缺少必需迁移",
        MigrateError::Dirty(_) => "上一次迁移未完成",
        _ => "迁移执行失败",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn migrations_create_core_tables_and_default_owner() {
        let db = Database::open_in_memory().await.expect("open db");
        let owner = db.owner().await.expect("owner");
        assert_eq!(owner.id, "local_owner");
        assert_eq!(owner.locale, "zh-CN");

        let tables: Vec<String> =
            sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
                .fetch_all(db.pool())
                .await
                .unwrap();
        for expected in [
            "resume",
            "job_description",
            "analysis",
            "interview_session",
            "training_task",
            "evidence_chain",
            "report_document",
            "draft",
            "memory_item",
            "migration_source_state",
        ] {
            assert!(
                tables.iter().any(|t| t == expected),
                "missing table {expected}"
            );
        }
        let fts: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%_fts'",
        )
        .fetch_all(db.pool())
        .await
        .unwrap();
        assert!(fts.iter().any(|t| t == "resume_fts"));
        assert!(fts.iter().any(|t| t == "analysis_fts"));
        assert!(fts.iter().any(|t| t == "memory_fts"));
    }

    #[tokio::test]
    async fn newer_database_is_rejected() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(":memory:")
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        sqlx::query("CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO _sqlx_migrations(version) VALUES (99)")
            .execute(&pool)
            .await
            .unwrap();
        let err = guard_newer_than_app(&pool).await.unwrap_err();
        assert_eq!(err.code, "DB_NEWER_THAN_APP");
    }

    #[tokio::test]
    async fn foreign_keys_are_enabled() {
        let db = Database::open_in_memory().await.unwrap();
        let err = sqlx::query(
            "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
             VALUES ('r1', 'missing-owner', 't', 'c', 0, '2026-01-01T00:00:00.000+00:00', '2026-01-01T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap_err();
        let mapped = map_sqlx(err);
        assert_eq!(mapped.code, "VALIDATION_ERROR");
    }

    #[tokio::test]
    async fn unicode_siblings_share_only_the_legacy_lock() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let a = root.join("测试 恢复");
        let b = root.join("空白 岗位");
        let first = crate::migration::library_lock(&a).unwrap();
        let second = crate::migration::library_lock(&b).unwrap();
        assert!(crate::migration::library_lock(&a).is_err());
        drop(first);
        assert!(crate::migration::library_lock(&b).is_err());
        drop(second);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn library_switch_keeps_data_identity_and_failure_is_non_destructive() {
        let root = std::env::temp_dir().join(format!("mjb-switch-{}", uuid::Uuid::new_v4()));
        let a_dir = root.join("a");
        let b_dir = root.join("b");
        std::fs::create_dir_all(&a_dir).unwrap();
        std::fs::create_dir_all(&b_dir).unwrap();

        let manager = LibraryManager::open(a_dir.clone()).await.unwrap();
        let id_a = manager.library_id();
        assert!(!id_a.is_empty());
        let pool_a = manager.db().await.unwrap();
        sqlx::query(
            "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
             VALUES ('only-a','local_owner','A','A 库内容',0,'2026-01-01T00:00:00.000+00:00','2026-01-01T00:00:00.000+00:00')",
        )
        .execute(pool_a.pool())
        .await
        .unwrap();

        let b = LibraryManager::open(b_dir.clone()).await.unwrap();
        let id_b = b.library_id();
        drop(b);

        // 错误身份与不存在的目标都不能改变当前库。
        let mismatch = manager
            .switch_to(&b_dir, Some("another-id"))
            .await
            .unwrap_err();
        assert_eq!(mismatch.code, "LIBRARY_IDENTITY_MISMATCH");
        assert_eq!(manager.library_id(), id_a);
        let missing = manager
            .switch_to(&root.join("missing"), None)
            .await
            .unwrap_err();
        assert_eq!(missing.code, "LIBRARY_NOT_FOUND");
        assert_eq!(manager.library_id(), id_a);

        // 目标被占用时失败，当前库仍可使用。
        let held = LibraryManager::open(b_dir.clone()).await.unwrap();
        let busy = manager.switch_to(&b_dir, Some(&id_b)).await.unwrap_err();
        assert_eq!(busy.code, "CONFLICT");
        assert_eq!(manager.library_id(), id_a);
        let still_a: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM resume WHERE id='only-a'")
            .fetch_one(manager.db().await.unwrap().pool())
            .await
            .unwrap();
        assert_eq!(still_a, 1);
        drop(held);

        // 正常切换后看到目标库，且身份稳定。
        let (switched_id, switched_path) = manager.switch_to(&b_dir, Some(&id_b)).await.unwrap();
        assert_eq!(switched_id, id_b);
        assert_eq!(switched_path, b_dir.canonicalize().unwrap());
        assert_eq!(manager.library_id(), id_b);
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM resume")
            .fetch_one(manager.db().await.unwrap().pool())
            .await
            .unwrap();
        assert_eq!(rows, 0);

        // 切回 A 库：数据与身份都保留；重启后仍能按同一身份打开。
        manager.switch_to(&a_dir, Some(&id_a)).await.unwrap();
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM resume WHERE id='only-a'")
            .fetch_one(manager.db().await.unwrap().pool())
            .await
            .unwrap();
        assert_eq!(rows, 1);
        drop(manager);
        let (reopened, reopened_id) = LibraryManager::open_checked(a_dir, Some(&id_a))
            .await
            .unwrap();
        assert_eq!(reopened_id, id_a);
        assert_eq!(reopened.library_id(), id_a);
        drop(reopened);
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn restore_into_current_library_swaps_and_rolls_back_dir() {
        let parent =
            std::env::temp_dir().join(format!("mjb-restore-self-{}", uuid::Uuid::new_v4()));
        let library_dir = parent.join("library");
        std::fs::create_dir_all(&library_dir).unwrap();
        let manager = LibraryManager::open(library_dir.clone()).await.unwrap();
        {
            let db = manager.db().await.unwrap();
            sqlx::query(
                "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
                 VALUES ('keep','local_owner','保留','快照内',0,'2026-01-01T00:00:00.000+00:00','2026-01-01T00:00:00.000+00:00')",
            )
            .execute(db.pool())
            .await
            .unwrap();
            let backup = parent.join("current.mjbbackup");
            crate::backup::create_backup(
                db.pool(),
                db.path(),
                &library_dir,
                &library_dir.join("reports"),
                &backup,
                &crate::backup::BackupOptions::default(),
                None,
            )
            .await
            .unwrap();
            // 备份后新增的数据在恢复后应消失。
            sqlx::query(
                "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
                 VALUES ('extra','local_owner','新增','备份后',0,'2026-01-02T00:00:00.000+00:00','2026-01-02T00:00:00.000+00:00')",
            )
            .execute(db.pool())
            .await
            .unwrap();
            let outcome = manager
                .restore_backup(
                    &backup,
                    &library_dir,
                    &crate::backup::RestoreOptions {
                        allow_replace: true,
                        ..Default::default()
                    },
                    &crate::providers::secrets::MemorySecretStore::new(),
                )
                .await
                .unwrap();
            assert!(outcome.switched_current_library);
            assert_eq!(outcome.counts.resumes, 1);
            let restored = manager.db().await.unwrap();
            let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM resume ORDER BY id")
                .fetch_all(restored.pool())
                .await
                .unwrap();
            assert_eq!(ids, vec!["keep".to_string()]);
            assert!(outcome.pre_restore_dir.is_some());
        }
        drop(manager);
        let _ = std::fs::remove_dir_all(parent);
    }
}
