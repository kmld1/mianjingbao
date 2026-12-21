//! G2 旧版 Prisma 资料库 → 新 SQLx 资料库的复制导入。
//!
//! 不变量：
//! - 旧库只读；先复制到 staging（含 -wal），只打开副本。
//! - 单事务写入；失败删除 staging，目标指针不变，旧库保持可打开。
//! - 逐表计数、外键、JSON、时间、报告文件哈希校验。
//! - 同源重复导入拒绝（`ALREADY_IMPORTED`）；已有数据且来源不同 → `ALREADY_INITIALIZED`。
//! - 记录来源指纹；运行期重算不一致 → `SOURCE_DIVERGED`。

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Instant;

use chrono::{DateTime, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use sqlx::{Column, Row, ValueRef};

use crate::db::{DEFAULT_DATABASE_FILE, Database, map_sqlx, models::ImportOutcome, now_iso};

pub(crate) mod assets;
use crate::error::AppError;

const LEGACY_OWNER: &str = "local_owner";

const REQUIRED_SOURCE_TABLES: [&str; 17] = [
    "User",
    "Resume",
    "JobDescription",
    "PreparationCase",
    "Analysis",
    "InterviewSession",
    "InterviewRound",
    "TrainingPlan",
    "EvidenceChain",
    "SkillProfile",
    "Mission",
    "MissionStep",
    "ReportDocument",
    "AiCallLog",
    "EventLog",
    "AppConfig",
    "FeedbackRecord",
];

/// 不进入正式产品、只读归档的旧表（数据保留在 `legacy_archive`）。
const RETIRED_TABLES: [&str; 23] = [
    "Session",
    "Subscription",
    "UsageQuota",
    "PaymentLog",
    "PricingEvent",
    "UsageRecord",
    "Notification",
    "PersonalityProfile",
    "UserAchievement",
    "OfferReadiness",
    "FailureDebrief",
    "SprintPlan",
    "InterviewOutcome",
    "RoleTask",
    "RoleTaskResult",
    "CompanyInterviewProfile",
    "InterviewerConcern",
    "InterviewerConcernReport",
    "RoleExpressionPack",
    "AiUsageTrainingItem",
    "CareerGoal",
    "CareerStrategy",
    "ScoreTrend",
];

pub struct ImportRequest {
    pub library_dir: PathBuf,
    pub source_path: PathBuf,
    pub reports_dir: PathBuf,
}

#[derive(Default)]
struct TargetState {
    imported_source: Option<(String, Option<String>)>,
    has_data: bool,
}

pub(crate) struct LibraryLock {
    _legacy: std::sync::Arc<File>,
    _directory: File,
}

pub(crate) fn library_lock(dir: &Path) -> Result<LibraryLock, AppError> {
    // 锁文件放在资料库目录之外：恢复备份需要整体重命名目标目录，
    // 目录内保持打开的文件句柄会让 Windows 拒绝重命名。
    let name = dir
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("library");
    let safe: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .take(32)
        .collect();
    let parent = dir.parent().unwrap_or(dir);
    fs::create_dir_all(parent)?;
    // Retain the v1 process lock, which folds all non-ASCII characters to
    // underscores. Different names can share that legacy key within this
    // process. A second lock still excludes duplicate opens of the same path.
    use std::sync::{Arc, Mutex, OnceLock, Weak};
    static LOCKS: OnceLock<Mutex<std::collections::HashMap<PathBuf, Weak<File>>>> = OnceLock::new();
    let busy = || AppError::conflict("资料库正在由另一个进程使用，请关闭后重试。");
    let key = parent.join(format!(".{safe}.library.lock"));
    let mut locks = LOCKS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| busy())?;
    locks.retain(|_, lock| lock.strong_count() != 0);
    let legacy = match locks.get(&key).and_then(Weak::upgrade) {
        Some(file) => file,
        None => {
            let file = Arc::new(crate::durability::lock(&key, false).map_err(|_| busy())?);
            locks.insert(key, Arc::downgrade(&file));
            file
        }
    };
    let digest = hex::encode(Sha256::digest(name.to_lowercase().as_bytes()));
    let directory = crate::durability::lock(&parent.join(format!(".mjb-{digest}.lock")), false)
        .map_err(|_| busy())?;
    Ok(LibraryLock {
        _legacy: legacy,
        _directory: directory,
    })
}

type ProgressSink = Box<dyn Fn(u8, &str) + Send + Sync>;

static PROGRESS_SINK: std::sync::OnceLock<std::sync::Mutex<Option<ProgressSink>>> =
    std::sync::OnceLock::new();

/// GUI 导入前注入进度回调；测试与 CLI 不注入。
pub fn set_progress_sink(sink: Option<ProgressSink>) {
    let slot = PROGRESS_SINK.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = sink;
    }
}

fn report_progress(percent: u8, stage: &str) {
    let Some(slot) = PROGRESS_SINK.get() else {
        return;
    };
    if let Ok(guard) = slot.lock()
        && let Some(sink) = guard.as_ref()
    {
        sink(percent, stage);
    }
}

pub async fn import_legacy(request: ImportRequest) -> Result<ImportOutcome, AppError> {
    let _lock = library_lock(&request.library_dir)?;
    fs::create_dir_all(&request.library_dir)?;
    import_legacy_locked(request).await
}

pub(crate) async fn import_legacy_locked(
    request: ImportRequest,
) -> Result<ImportOutcome, AppError> {
    recover_imports(&request.library_dir)?;
    report_progress(2, "prepare");
    let started = Instant::now();
    if !request.source_path.is_file() {
        return Err(AppError::validation("旧资料库文件不存在或不可读。"));
    }
    let final_db = request.library_dir.join(DEFAULT_DATABASE_FILE);
    if request
        .source_path
        .canonicalize()
        .ok()
        .zip(final_db.canonicalize().ok())
        .map(|(source, target)| source == target)
        .unwrap_or(false)
    {
        return Err(AppError::validation(
            "来源资料库与目标资料库不能是同一个文件。",
        ));
    }
    let source_sha = sha256_file(&request.source_path)?;
    let source_wal_sha = optional_file_sha(&sqlite_sidecar(&request.source_path, "-wal"))?;
    let state = inspect_target(&final_db).await?;
    if state
        .imported_source
        .as_ref()
        .is_some_and(|(db, wal)| db == &source_sha && wal == &source_wal_sha)
    {
        return Err(AppError::new(
            "ALREADY_IMPORTED",
            "该旧资料库已导入，不会重复复制。",
        ));
    }
    if state.has_data {
        return Err(AppError::new(
            "ALREADY_INITIALIZED",
            "目标资料库已有业务数据。为避免覆盖，导入被拒绝；请使用新的资料库位置或先备份。",
        ));
    }

    let staging = request
        .library_dir
        .join(format!("{IMPORT_PREFIX}{}", uuid::Uuid::new_v4()));
    crate::durability::mkdir(&staging)?;
    crate::durability::create_synced(&staging.join("prepared"), source_sha.as_bytes())?;
    let staging_source = staging.join("source");
    let staging_reports = staging.join("reports");
    fs::create_dir(&staging_source)?;
    fs::create_dir(&staging_reports)?;
    crate::durability::create_synced(&staging.join("importing"), b"1")?;
    report_progress(8, "stage");
    let result = run_import(
        &request,
        &source_sha,
        &staging,
        &staging_source,
        &staging_reports,
        &final_db,
        started,
    )
    .await;
    // A failed compensation keeps the operation in place and prevents opening
    // a partially published library. A subsequent startup can retry recovery.
    recover_imports(&request.library_dir)?;
    result
}

const IMPORT_PREFIX: &str = ".import-recovery-";
const ORIGINAL_FILES: [&str; 3] = [
    DEFAULT_DATABASE_FILE,
    "mianjingbao-v3.db-wal",
    "mianjingbao-v3.db-shm",
];

#[derive(Serialize, Deserialize)]
struct CommitIntent {
    target_sha: String,
    pointer: Option<String>,
    had_reports: bool,
}

pub(crate) fn recover_imports(dir: &Path) -> Result<(), AppError> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_prefix(IMPORT_PREFIX)) else {
            continue;
        };
        if uuid::Uuid::parse_str(id).is_err() || !entry.file_type()?.is_dir() {
            continue;
        }
        let stage = entry.path();
        let raw = match fs::read(stage.join("committing.json")) {
            Ok(data) => data,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                crate::durability::retire(&stage)?;
                continue;
            }
            Err(err) => return Err(err.into()),
        };
        let intent: CommitIntent = serde_json::from_slice(&raw)
            .map_err(|_| AppError::database("导入恢复记录损坏，已保留现场。"))?;
        let db = dir.join(DEFAULT_DATABASE_FILE);
        let reports = dir.join("reports");
        let pointer = dir.join(crate::db::LIBRARY_POINTER_FILE);
        let staged_db = stage.join(DEFAULT_DATABASE_FILE);
        if !staged_db.try_exists()?
            && optional_file_sha(&db)?.as_deref() == Some(&intent.target_sha)
        {
            if !reports.is_dir() || stage.join("reports").try_exists()? {
                return Err(AppError::database("导入资料库已发布，但报告路径需要恢复。"));
            }
            if let Some(expected) = &intent.pointer
                && fs::read_to_string(&pointer)? != *expected
            {
                return Err(AppError::conflict("资料库指针在导入恢复期间发生变化。"));
            }
            if !stage.join("committed").try_exists()? {
                crate::durability::create_synced(&stage.join("committed"), b"1")?;
            }
        } else {
            if stage.join("committed").try_exists()? || !staged_db.try_exists()? {
                return Err(AppError::conflict("导入目标与恢复记录不匹配，已保留现场。"));
            }
            for name in ORIGINAL_FILES.iter().rev() {
                let previous = stage.join("previous").join(name);
                if previous.try_exists()? {
                    crate::durability::rename(&previous, &dir.join(name), false)?;
                }
            }
            let staged_reports = stage.join("reports");
            if !staged_reports.try_exists()? {
                crate::durability::rename(&reports, &staged_reports, false)?;
            }
            if intent.had_reports && !reports.try_exists()? {
                crate::durability::mkdir(&reports)?;
            }
            if let Some(expected) = &intent.pointer {
                match fs::read_to_string(&pointer) {
                    Ok(actual) if &actual == expected => {
                        crate::durability::rename(
                            &pointer,
                            &stage.join("rolled-back-pointer"),
                            false,
                        )?;
                    }
                    Ok(_) => return Err(AppError::conflict("资料库指针在导入恢复期间发生变化。")),
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    Err(err) => return Err(err.into()),
                }
            }
        }
        crate::durability::retire(&stage)?;
    }
    Ok(())
}

fn publish_import(stage: &Path, dir: &Path, target_sha: &str) -> Result<(), AppError> {
    let reports = dir.join("reports");
    let pointer = dir.join(crate::db::LIBRARY_POINTER_FILE);
    let had_reports = reports.try_exists()?;
    if had_reports && fs::read_dir(&reports)?.next().is_some() {
        return Err(AppError::conflict("目标报告目录已有内容，已避免覆盖。"));
    }

    let pointer_contents = if pointer.try_exists()? {
        let existing: crate::db::LibraryPointer =
            serde_json::from_str(&fs::read_to_string(&pointer)?)
                .map_err(|_| AppError::conflict("当前资料库指针无效。"))?;
        if existing.database != DEFAULT_DATABASE_FILE {
            return Err(AppError::conflict("目标资料库已切换到其他位置。"));
        }
        None
    } else {
        Some(
            serde_json::to_string(&crate::db::LibraryPointer {
                database: DEFAULT_DATABASE_FILE.into(),
                updated_at: now_iso(),
            })
            .map_err(|_| AppError::internal("无法记录资料库指针。"))?,
        )
    };
    let intent = CommitIntent {
        target_sha: target_sha.into(),
        pointer: pointer_contents,
        had_reports,
    };
    let previous = stage.join("previous");
    crate::durability::mkdir(&previous)?;
    if let Some(value) = &intent.pointer {
        crate::durability::create_synced(&stage.join("new-pointer"), value.as_bytes())?;
    }
    let payload =
        serde_json::to_vec(&intent).map_err(|_| AppError::internal("无法记录导入意图。"))?;
    crate::durability::atomic_write(&stage.join("committing.json"), &payload)?;
    #[cfg(test)]
    crate::test_checkpoint("import-intent");
    if had_reports {
        fs::remove_dir(&reports)?;
    }
    crate::durability::rename(&stage.join("reports"), &reports, false)?;
    if intent.pointer.is_some() {
        crate::durability::rename(&stage.join("new-pointer"), &pointer, false)?;
    }
    for name in ORIGINAL_FILES {
        let path = dir.join(name);
        if path.try_exists()? {
            crate::durability::rename(&path, &previous.join(name), false)?;
        }
    }
    #[cfg(test)]
    crate::test_checkpoint("import-before-publish");
    crate::durability::rename(
        &stage.join(DEFAULT_DATABASE_FILE),
        &dir.join(DEFAULT_DATABASE_FILE),
        false,
    )?;
    #[cfg(test)]
    crate::test_checkpoint("import-after-publish");
    crate::durability::create_synced(&stage.join("committed"), b"1")?;
    Ok(())
}

async fn run_import(
    request: &ImportRequest,
    source_sha: &str,
    staging: &Path,
    staging_source: &Path,
    staging_reports: &Path,
    final_db: &Path,
    started: Instant,
) -> Result<ImportOutcome, AppError> {
    // 1) 复制源（含 WAL）后再以只读方式打开副本。
    let source_copy = staging_source.join("legacy.db");
    std::fs::copy(&request.source_path, &source_copy)?;
    let source_wal = sqlite_sidecar(&request.source_path, "-wal");
    let source_wal_sha = optional_file_sha(&source_wal)?;
    if source_wal_sha.is_some() {
        std::fs::copy(&source_wal, sqlite_sidecar(&source_copy, "-wal"))?;
    }
    if sha256_file(&source_copy)? != source_sha
        || sha256_file(&request.source_path)? != source_sha
        || optional_file_sha(&sqlite_sidecar(&source_copy, "-wal"))? != source_wal_sha
        || optional_file_sha(&source_wal)? != source_wal_sha
    {
        return Err(AppError::conflict(
            "旧资料库在复制期间发生变化，请关闭旧版应用后重试。",
        ));
    }
    let source = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&source_copy)
                .read_only(true)
                .create_if_missing(false),
        )
        .await
        .map_err(|_| AppError::new("MIGRATION_FAILED", "无法以只读方式打开旧资料库副本。"))?;

    let mut target_for_cleanup = None;
    let result = import_staged(
        request,
        source_sha,
        &source,
        ImportStage {
            staging,
            staging_reports,
            final_db,
            source_wal,
            source_wal_sha,
        },
        started,
        &mut target_for_cleanup,
    )
    .await;
    source.close().await;
    if let Some(target) = target_for_cleanup {
        target.close().await;
    }
    result
}

struct ImportStage<'a> {
    staging: &'a Path,
    staging_reports: &'a Path,
    final_db: &'a Path,
    source_wal: PathBuf,
    source_wal_sha: Option<String>,
}

async fn import_staged(
    request: &ImportRequest,
    source_sha: &str,
    source: &SqlitePool,
    stage: ImportStage<'_>,
    started: Instant,
    target_for_cleanup: &mut Option<Database>,
) -> Result<ImportOutcome, AppError> {
    let ImportStage {
        staging,
        staging_reports,
        final_db,
        source_wal,
        source_wal_sha,
    } = stage;
    let tables: HashSet<String> = sqlx::query_scalar::<_, String>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .fetch_all(source)
    .await
    .map_err(map_sqlx)?
    .into_iter()
    .collect();
    for required in REQUIRED_SOURCE_TABLES {
        if !tables.contains(required) {
            return Err(AppError::new(
                "MIGRATION_FAILED",
                format!("旧资料库缺少必需表：{required}"),
            )
            .with_details(json!({ "table": required })));
        }
    }

    let owner = sqlx::query("SELECT * FROM \"User\" WHERE id = ?1")
        .bind(LEGACY_OWNER)
        .fetch_optional(source)
        .await
        .map_err(map_sqlx)?;
    let Some(owner) = owner else {
        return Err(AppError::new(
            "SOURCE_OWNER_MISSING",
            "旧资料库缺少 local_owner 用户，无法确定数据归属。",
        ));
    };

    let mut source_counts = BTreeMap::new();
    for table in &tables {
        let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM \"{}\"",
            quote_ident(table)
        )))
        .fetch_one(source)
        .await
        .map_err(map_sqlx)?;
        source_counts.insert(table.clone(), count);
    }
    let prisma_migrations: Vec<Value> = if tables.contains("_prisma_migrations") {
        let rows = sqlx::query(
            "SELECT migration_name, checksum FROM \"_prisma_migrations\" ORDER BY started_at",
        )
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
        rows.iter()
            .map(|row| {
                json!({
                    "name": opt_string(row, "migration_name"),
                    "checksum": opt_string(row, "checksum"),
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut max_updated = Map::new();
    for table in [
        "Resume",
        "JobDescription",
        "PreparationCase",
        "Analysis",
        "InterviewSession",
        "TrainingPlan",
        "EvidenceChain",
        "SkillProfile",
        "Mission",
        "ReportDocument",
        "HistoryRecord",
    ] {
        if !tables.contains(table) {
            continue;
        }
        let sql = format!(
            "SELECT MAX(\"updatedAt\") AS value FROM \"{}\"",
            quote_ident(table)
        );
        if let Ok(row) = sqlx::query(sqlx::AssertSqlSafe(sql))
            .fetch_one(source)
            .await
            && let Some(value) = opt_string(&row, "value")
        {
            max_updated.insert(table.to_string(), Value::String(value));
        }
    }

    // 2) 目标库：staging 空库 + SQLx migrations。
    let staging_db = staging.join(DEFAULT_DATABASE_FILE);
    let target = Database::open(&staging_db).await?;
    *target_for_cleanup = Some(target.clone());
    let now = now_iso();
    let owner_locale = opt_string(&owner, "locale").unwrap_or_else(|| "zh-CN".into());
    let owner_theme = match opt_string(&owner, "theme").as_deref() {
        Some("light") => "light",
        Some("dark") => "dark",
        _ => "system",
    };
    let owner_name = opt_string(&owner, "name");
    let owner_created = normalize_time(opt_string(&owner, "createdAt"), "User", LEGACY_OWNER)?
        .unwrap_or_else(|| now.clone());

    report_progress(18, "database");
    let mut imported_counts: BTreeMap<String, i64> = BTreeMap::new();
    let mut report_files = 0_i64;
    let mut imported_resumes: HashSet<String> = HashSet::new();
    let mut imported_jds: HashSet<String> = HashSet::new();
    let mut imported_cases: HashSet<String> = HashSet::new();
    let mut imported_analyses: HashSet<String> = HashSet::new();
    let mut skipped_other_owner = Map::new();

    let mut tx = target.pool().begin().await.map_err(map_sqlx)?;

    sqlx::query(
        "UPDATE local_owner SET legacy_user_id = ?1, display_name = ?2, locale = ?3, theme = ?4,
             created_at = ?5 WHERE id = 'local_owner'",
    )
    .bind(LEGACY_OWNER)
    .bind(owner_name.as_deref())
    .bind(&owner_locale)
    .bind(owner_theme)
    .bind(&owner_created)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    /* ------------------------------------------------------------- 简历 */
    let rows = sqlx::query("SELECT * FROM \"Resume\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "Resume")?;
        sqlx::query(
            "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6)",
        )
        .bind(&id)
        .bind(required_string(row, "title", "Resume")?)
        .bind(required_string(row, "content", "Resume")?)
        .bind(i64::from(read_bool(row, "isDefault")))
        .bind(required_time(row, "createdAt", "Resume", &id)?)
        .bind(required_time(row, "updatedAt", "Resume", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("Resume", &id))?;
        imported_resumes.insert(id);
    }
    imported_counts.insert("resume".into(), rows.len() as i64);
    skipped_other_owner.insert(
        "Resume".into(),
        json!(source_counts.get("Resume").copied().unwrap_or(0) - rows.len() as i64),
    );

    /* ---------------------------------------------------------------- JD */
    let rows = sqlx::query("SELECT * FROM \"JobDescription\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "JobDescription")?;
        sqlx::query(
            "INSERT INTO job_description(id, owner_id, company, position, location, category, content, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&id)
        .bind(required_string(row, "company", "JobDescription")?)
        .bind(required_string(row, "position", "JobDescription")?)
        .bind(opt_string(row, "location"))
        .bind(opt_string(row, "category").unwrap_or_else(|| "general".into()))
        .bind(required_string(row, "content", "JobDescription")?)
        .bind(required_time(row, "createdAt", "JobDescription", &id)?)
        .bind(required_time(row, "updatedAt", "JobDescription", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("JobDescription", &id))?;
        imported_jds.insert(id);
    }
    imported_counts.insert("job_description".into(), rows.len() as i64);
    skipped_other_owner.insert(
        "JobDescription".into(),
        json!(source_counts.get("JobDescription").copied().unwrap_or(0) - rows.len() as i64),
    );

    /* ------------------------------------------------------------ 岗位准备 */
    let rows = sqlx::query("SELECT * FROM \"PreparationCase\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "PreparationCase")?;
        let resume_id =
            opt_string(row, "resumeId").filter(|value| imported_resumes.contains(value));
        let jd_id = opt_string(row, "jdId").filter(|value| imported_jds.contains(value));
        sqlx::query(
            "INSERT INTO preparation_case(id, owner_id, resume_id, jd_id, company, role, status,
                 current_stage, latest_analysis_id, current_task_id, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        )
        .bind(&id)
        .bind(resume_id)
        .bind(jd_id)
        .bind(opt_string(row, "company").unwrap_or_default())
        .bind(opt_string(row, "role").unwrap_or_default())
        .bind(opt_string(row, "status").unwrap_or_else(|| "active".into()))
        .bind(opt_string(row, "currentStage").unwrap_or_else(|| "analysis".into()))
        .bind(opt_string(row, "latestAnalysisId").unwrap_or_default())
        .bind(opt_string(row, "currentTaskId").unwrap_or_default())
        .bind(required_time(row, "createdAt", "PreparationCase", &id)?)
        .bind(required_time(row, "updatedAt", "PreparationCase", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("PreparationCase", &id))?;
        imported_cases.insert(id);
    }
    imported_counts.insert("preparation_case".into(), rows.len() as i64);

    report_progress(30, "core");
    /* -------------------------------------------------------------- 分析 */
    let rows = sqlx::query("SELECT * FROM \"Analysis\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "Analysis")?;
        let strengths = required_json(row, "strengths", "Analysis", &id)?;
        let weaknesses = required_json(row, "weaknesses", "Analysis", &id)?;
        let suggestions = required_json(row, "suggestions", "Analysis", &id)?;
        let per_question = required_json(row, "perQuestion", "Analysis", &id)?;
        let drill_plan = required_json(row, "drillPlan", "Analysis", &id)?;
        let mut extra = Map::new();
        for column in [
            "mockInterviewTopics",
            "roleFitScore",
            "bestFitRoles",
            "gapAnalysis",
            "actionPlan",
            "resumeHighlights",
            "resumeWeaknesses",
            "jdMatchScore",
            "jdFitPoints",
            "riskPoints",
            "oneLineRoast",
            "interviewPersonality",
            "personalityType",
            "trendForecast",
            "topLossReasons",
            "shareCardCopy",
            "interviewerCritique",
        ] {
            if let Some(value) = raw_json_or_text(row, column, "Analysis", &id)? {
                extra.insert(column.to_string(), value);
            }
        }
        let overall = required_i64(row, "overallScore", "Analysis", &id)?;
        if !(0..=100).contains(&overall) {
            return Err(AppError::new(
                "LEGACY_RANGE_WARNING",
                format!("旧分析分数超出 0–100：Analysis.{id}"),
            ));
        }
        sqlx::query(
            "INSERT INTO analysis(id, owner_id, resume_id, jd_id, case_id, overall_score,
                 score_source, scoring_engine_version, rubric_key, rubric_version, summary, transcript,
                 next_best_action, strengths_json, weaknesses_json, suggestions_json, per_question_json,
                 drill_plan_json, model_provider_id, model_name, prompt_version, output_status,
                 legacy_extra_json, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, 'legacy_ai', 'legacy', 'analysis.match.v1', '1',
                 ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, '', '', '', 'complete', ?14, ?15, ?16)",
        )
        .bind(&id)
        .bind(opt_string(row, "resumeId").filter(|value| imported_resumes.contains(value)))
        .bind(opt_string(row, "jdId").filter(|value| imported_jds.contains(value)))
        .bind(opt_string(row, "caseId").filter(|value| imported_cases.contains(value)))
        .bind(overall)
        .bind(required_string(row, "summary", "Analysis")?)
        .bind(opt_string(row, "transcript").unwrap_or_default())
        .bind(opt_string(row, "nextBestAction").unwrap_or_default())
        .bind(&strengths)
        .bind(&weaknesses)
        .bind(&suggestions)
        .bind(&per_question)
        .bind(&drill_plan)
        .bind(serde_json::to_string(&Value::Object(extra)).unwrap_or_else(|_| "{}".into()))
        .bind(required_time(row, "createdAt", "Analysis", &id)?)
        .bind(required_time(row, "createdAt", "Analysis", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("Analysis", &id))?;
        for (dimension, weight) in [
            ("logic", 0.25),
            ("expression", 0.15),
            ("professionalism", 0.20),
            ("structure", 0.20),
            ("depth", 0.20),
        ] {
            let score = optional_i64(row, dimension).unwrap_or(50).clamp(0, 100);
            sqlx::query(
                "INSERT INTO analysis_dimension(analysis_id, dimension, score, weight, evidence)
                 VALUES (?1, ?2, ?3, ?4, '')",
            )
            .bind(&id)
            .bind(dimension)
            .bind(score)
            .bind(weight)
            .execute(&mut *tx)
            .await
            .map_err(migration_db_error("Analysis", &id))?;
        }
        imported_analyses.insert(id);
    }
    imported_counts.insert("analysis".into(), rows.len() as i64);

    report_progress(42, "interview");
    /* ---------------------------------------------------------- 模拟面试 */
    let rows = sqlx::query("SELECT * FROM \"InterviewSession\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    let mut session_ids = HashSet::new();
    for row in &rows {
        let id = required_string(row, "id", "InterviewSession")?;
        let status = match opt_string(row, "status").as_deref() {
            Some("completed") => "completed",
            Some("aborted") => "aborted",
            Some("paused") => "paused",
            _ => "active",
        };
        sqlx::query(
            "INSERT INTO interview_session(id, owner_id, case_id, target_role, jd_summary, mode, status,
                 current_round, total_rounds, overall_score, score_source, rubric_key, rubric_version,
                 evidence_group_id, operation_id, history_record_id, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'legacy_ai', 'interview.v1', '1',
                 ?10, ?11, '', ?12, ?13)",
        )
        .bind(&id)
        .bind(opt_string(row, "caseId").unwrap_or_default())
        .bind(opt_string(row, "targetRole").unwrap_or_default())
        .bind(opt_string(row, "jdSummary").unwrap_or_default())
        .bind(opt_string(row, "mode").unwrap_or_else(|| "technical".into()))
        .bind(status)
        .bind(optional_i64(row, "currentRound").unwrap_or(0).clamp(0, 19))
        .bind(optional_i64(row, "totalRounds").unwrap_or(6).clamp(1, 20))
        .bind(optional_i64(row, "overallScore").map(|score| score.clamp(0, 100)))
        .bind(format!("legacy-evidence-group-{id}"))
        .bind(format!("legacy-interview-{id}"))
        .bind(required_time(row, "createdAt", "InterviewSession", &id)?)
        .bind(required_time(row, "updatedAt", "InterviewSession", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("InterviewSession", &id))?;
        session_ids.insert(id);
    }
    imported_counts.insert("interview_session".into(), rows.len() as i64);

    let rows = sqlx::query(
        "SELECT r.* FROM \"InterviewRound\" r JOIN \"InterviewSession\" s ON s.\"id\" = r.\"sessionId\"
         WHERE s.\"userId\" = ?1",
    )
    .bind(LEGACY_OWNER)
    .fetch_all(source)
    .await
    .map_err(map_sqlx)?;
    let mut round_count = 0_i64;
    for row in &rows {
        let id = required_string(row, "id", "InterviewRound")?;
        let session_id = required_string(row, "sessionId", "InterviewRound")?;
        if !session_ids.contains(&session_id) {
            continue;
        }
        sqlx::query(
            "INSERT INTO interview_round(id, session_id, round_index, question, answer,
                 follow_up_question, follow_up_type, follow_up_reason, score, feedback, improvement_tip,
                 dimensions_json, output_status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'complete', ?13, ?13)",
        )
        .bind(&id)
        .bind(&session_id)
        .bind(required_i64(row, "roundIndex", "InterviewRound", &id)?.clamp(0, 1000))
        .bind(required_string(row, "question", "InterviewRound")?)
        .bind(opt_string(row, "answer").unwrap_or_default())
        .bind(opt_string(row, "followUpQuestion").unwrap_or_default())
        .bind(opt_string(row, "followUpType").unwrap_or_else(|| "none".into()))
        .bind(opt_string(row, "followUpReason").unwrap_or_default())
        .bind(optional_i64(row, "score").unwrap_or(0).clamp(0, 100))
        .bind(opt_string(row, "feedback").unwrap_or_default())
        .bind(opt_string(row, "improvementTip").unwrap_or_default())
        .bind(required_json(row, "dimensions", "InterviewRound", &id)?)
        .bind(required_time(row, "createdAt", "InterviewRound", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("InterviewRound", &id))?;
        round_count += 1;
    }
    imported_counts.insert("interview_round".into(), round_count);

    /* -------------------------------------------------------------- 训练 */
    let rows = sqlx::query("SELECT * FROM \"TrainingPlan\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "TrainingPlan")?;
        let tasks = required_json(row, "tasks", "TrainingPlan", &id)?;
        let status = match opt_string(row, "status").as_deref() {
            Some("active") => "active",
            Some("completed") | Some("done") => "completed",
            Some("skipped") => "skipped",
            Some("aborted") | Some("cancelled") => "aborted",
            _ => "pending",
        };
        sqlx::query(
            "INSERT INTO training_task(id, owner_id, title, type, status, target_weakness, pre_score,
                 post_score, skill_key, question_kind, question_text, rubric_key, rubric_version,
                 parent_task_id, case_id, analysis_id, difficulty, priority, feedback, next_action,
                 tasks_json, completed_at, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
        )
        .bind(&id)
        .bind(required_string(row, "title", "TrainingPlan")?)
        .bind(opt_string(row, "type").unwrap_or_else(|| "practice".into()))
        .bind(status)
        .bind(opt_string(row, "targetWeakness").unwrap_or_default())
        .bind(optional_i64(row, "preScore").unwrap_or(0).clamp(0, 100))
        .bind(optional_i64(row, "postScore").unwrap_or(0).clamp(0, 100))
        .bind(opt_string(row, "skillKey").unwrap_or_default())
        .bind(opt_string(row, "questionKind").unwrap_or_default())
        .bind(opt_string(row, "questionText").unwrap_or_default())
        .bind(opt_string(row, "rubricKey").unwrap_or_else(|| "training.core.v2".into()))
        .bind(opt_string(row, "rubricVersion").unwrap_or_else(|| "2".into()))
        .bind(opt_string(row, "parentTaskId").unwrap_or_default())
        .bind(opt_string(row, "caseId").filter(|value| imported_cases.contains(value)))
        .bind(opt_string(row, "analysisId"))
        .bind(opt_string(row, "difficulty").unwrap_or_else(|| "medium".into()))
        .bind(opt_string(row, "priority").unwrap_or_else(|| "medium".into()))
        .bind(opt_string(row, "feedback").unwrap_or_default())
        .bind(opt_string(row, "nextAction").unwrap_or_default())
        .bind(&tasks)
        .bind(normalize_time(
            opt_string(row, "completedAt"),
            "TrainingPlan",
            &id,
        )?)
        .bind(required_time(row, "createdAt", "TrainingPlan", &id)?)
        .bind(required_time(row, "updatedAt", "TrainingPlan", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("TrainingPlan", &id))?;
    }
    imported_counts.insert("training_task".into(), rows.len() as i64);

    /* -------------------------------------------------------------- 证据 */
    let rows = sqlx::query("SELECT * FROM \"EvidenceChain\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "EvidenceChain")?;
        let memory_status = match opt_string(row, "memoryStatus").as_deref() {
            Some("corrected") => "corrected",
            Some("excluded") => "excluded",
            Some("deleted") => "deleted",
            _ => "active",
        };
        let breakdown = nullable_json(row, "rubricBreakdownJson", "EvidenceChain", &id)?;
        sqlx::query(
            "INSERT INTO evidence_chain(id, owner_id, case_id, task_id, dimension, score, evidence,
                 feedback, improvement, question_fingerprint, attempt_fingerprint, attempt_kind,
                 source_kind, score_source, rubric_key, rubric_version, rubric_breakdown_json,
                 question_text, answer_excerpt, question_difficulty, scorer_provider_id, scorer_model,
                 memory_status, user_corrected_at, user_note, created_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                 ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
        )
        .bind(&id)
        .bind(opt_string(row, "caseId").unwrap_or_default())
        .bind(required_string(row, "taskId", "EvidenceChain")?)
        .bind(opt_string(row, "dimension").unwrap_or_default())
        .bind(required_i64(row, "score", "EvidenceChain", &id)?.clamp(0, 100))
        .bind(opt_string(row, "evidence").unwrap_or_default())
        .bind(opt_string(row, "feedback").unwrap_or_default())
        .bind(opt_string(row, "improvement").unwrap_or_default())
        .bind(opt_string(row, "questionFingerprint"))
        .bind(opt_string(row, "attemptFingerprint"))
        .bind(opt_string(row, "attemptKind"))
        .bind(opt_string(row, "sourceKind"))
        .bind(opt_string(row, "scoreSource"))
        .bind(opt_string(row, "rubricKey"))
        .bind(opt_string(row, "rubricVersion"))
        .bind(breakdown)
        .bind(opt_string(row, "questionText"))
        .bind(opt_string(row, "answerExcerpt"))
        .bind(opt_string(row, "questionDifficulty"))
        .bind(opt_string(row, "scorerProviderId"))
        .bind(opt_string(row, "scorerModel"))
        .bind(memory_status)
        .bind(normalize_time(
            opt_string(row, "userCorrectedAt"),
            "EvidenceChain",
            &id,
        )?)
        .bind(opt_string(row, "userNote").unwrap_or_default())
        .bind(required_time(row, "createdAt", "EvidenceChain", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("EvidenceChain", &id))?;
    }
    imported_counts.insert("evidence_chain".into(), rows.len() as i64);

    report_progress(58, "training");
    /* ---------------------------------------------------------- 技能画像 */
    let rows = sqlx::query("SELECT * FROM \"SkillProfile\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "SkillProfile")?;
        sqlx::query(
            "INSERT INTO skill_profile(id, owner_id, skill_key, score, level, evidence_count, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6)",
        )
        .bind(&id)
        .bind(required_string(row, "skillKey", "SkillProfile")?)
        .bind(optional_i64(row, "score").unwrap_or(0).clamp(0, 100))
        .bind(opt_string(row, "level").unwrap_or_else(|| "developing".into()))
        .bind(optional_i64(row, "evidenceCount").unwrap_or(0).max(0))
        .bind(required_time(row, "updatedAt", "SkillProfile", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("SkillProfile", &id))?;
    }
    imported_counts.insert("skill_profile".into(), rows.len() as i64);

    /* -------------------------------------------------------- 任务/Mission */
    let rows = sqlx::query("SELECT * FROM \"Mission\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    let mut mission_ids = HashSet::new();
    for row in &rows {
        let id = required_string(row, "id", "Mission")?;
        sqlx::query(
            "INSERT INTO mission(id, owner_id, date, title, summary, status, completion, meta_json,
                 created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )
        .bind(&id)
        .bind(required_string(row, "date", "Mission")?)
        .bind(required_string(row, "title", "Mission")?)
        .bind(opt_string(row, "summary").unwrap_or_default())
        .bind(opt_string(row, "status").unwrap_or_else(|| "active".into()))
        .bind(optional_i64(row, "completion").unwrap_or(0).clamp(0, 100))
        .bind(required_json_or_default(row, "meta", "Mission", &id, "{}")?)
        .bind(required_time(row, "createdAt", "Mission", &id)?)
        .bind(required_time(row, "updatedAt", "Mission", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("Mission", &id))?;
        mission_ids.insert(id);
    }
    imported_counts.insert("mission".into(), rows.len() as i64);

    let rows = sqlx::query(
        "SELECT s.* FROM \"MissionStep\" s JOIN \"Mission\" m ON m.\"id\" = s.\"missionId\"
         WHERE m.\"userId\" = ?1",
    )
    .bind(LEGACY_OWNER)
    .fetch_all(source)
    .await
    .map_err(map_sqlx)?;
    let mut step_count = 0_i64;
    for row in &rows {
        let id = required_string(row, "id", "MissionStep")?;
        let mission_id = required_string(row, "missionId", "MissionStep")?;
        if !mission_ids.contains(&mission_id) {
            continue;
        }
        sqlx::query(
            "INSERT INTO mission_step(id, mission_id, sort, title, description, kind, task_id,
                 status, meta_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(&id)
        .bind(&mission_id)
        .bind(optional_i64(row, "sort").unwrap_or(0))
        .bind(required_string(row, "title", "MissionStep")?)
        .bind(opt_string(row, "description").unwrap_or_default())
        .bind(opt_string(row, "kind").unwrap_or_else(|| "training".into()))
        .bind(opt_string(row, "taskId").unwrap_or_default())
        .bind(opt_string(row, "status").unwrap_or_else(|| "pending".into()))
        .bind(required_json_or_default(
            row,
            "meta",
            "MissionStep",
            &id,
            "{}",
        )?)
        .bind(required_time(row, "createdAt", "MissionStep", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("MissionStep", &id))?;
        step_count += 1;
    }
    imported_counts.insert("mission_step".into(), step_count);

    /* -------------------------------------------------------------- 报告 */
    let rows = sqlx::query("SELECT * FROM \"ReportDocument\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "ReportDocument")?;
        let status = match opt_string(row, "status").as_deref() {
            Some("deleted") => "deleted",
            _ => "active",
        };
        let file_name = required_string(row, "fileName", "ReportDocument")?;
        validate_report_file_name(&file_name)?;
        let markdown = required_string(row, "markdown", "ReportDocument")?;
        let related =
            required_json_or_default(row, "relatedLinksJson", "ReportDocument", &id, "[]")?;
        sqlx::query(
            "INSERT INTO report_document(id, owner_id, kind, source_id, title, file_name, markdown,
                 revision, generated_revision, source_route, related_links_json, status,
                 title_customized, user_edited_at, deleted_at, created_at, updated_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        )
        .bind(&id)
        .bind(required_string(row, "kind", "ReportDocument")?)
        .bind(required_string(row, "sourceId", "ReportDocument")?)
        .bind(required_string(row, "title", "ReportDocument")?)
        .bind(&file_name)
        .bind(&markdown)
        .bind(opt_string(row, "revision").unwrap_or_default())
        .bind(opt_string(row, "generatedRevision").unwrap_or_default())
        .bind(opt_string(row, "sourceRoute").unwrap_or_default())
        .bind(&related)
        .bind(status)
        .bind(i64::from(read_bool(row, "titleCustomized")))
        .bind(normalize_time(
            opt_string(row, "userEditedAt"),
            "ReportDocument",
            &id,
        )?)
        .bind(normalize_time(
            opt_string(row, "deletedAt"),
            "ReportDocument",
            &id,
        )?)
        .bind(required_time(row, "createdAt", "ReportDocument", &id)?)
        .bind(required_time(row, "updatedAt", "ReportDocument", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("ReportDocument", &id))?;

        if status == "active" {
            let source_file = request.reports_dir.join(&file_name);
            if !source_file.is_file() {
                return Err(AppError::new(
                    "REPORT_FILE_MISSING",
                    format!("报告文件缺失：{file_name}"),
                )
                .with_details(json!({ "documentId": id, "fileName": file_name })));
            }
            let bytes = std::fs::read(&source_file)?;
            let file_sha = sha256_bytes(&bytes);
            let db_sha = sha256_bytes(markdown.as_bytes());
            if file_sha != db_sha {
                return Err(AppError::new(
                    "REPORT_FILE_MISMATCH",
                    format!("报告文件与数据库正文不一致：{file_name}"),
                )
                .with_details(json!({ "documentId": id, "fileName": file_name })));
            }
            std::fs::write(staging_reports.join(&file_name), &bytes)?;
            sqlx::query(
                "INSERT INTO report_file(document_id, relative_path, sha256, bytes, file_mtime)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(&id)
            .bind(format!("reports/{file_name}"))
            .bind(&file_sha)
            .bind(bytes.len() as i64)
            .bind(now_iso())
            .execute(&mut *tx)
            .await
            .map_err(migration_db_error("ReportDocument", &id))?;
            report_files += 1;
        }
    }
    imported_counts.insert("report_document".into(), rows.len() as i64);

    /* ------------------------------------------------------------ 历史记录 */
    let rows = sqlx::query("SELECT * FROM \"HistoryRecord\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "HistoryRecord")?;
        let detail = required_json(row, "detail", "HistoryRecord", &id)?;
        sqlx::query(
            "INSERT INTO history_record(id, owner_id, type, title, summary, score, detail_json,
                 analysis_id, created_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&id)
        .bind(required_string(row, "type", "HistoryRecord")?)
        .bind(required_string(row, "title", "HistoryRecord")?)
        .bind(opt_string(row, "summary").unwrap_or_default())
        .bind(optional_i64(row, "score").unwrap_or(0).clamp(0, 100))
        .bind(&detail)
        .bind(opt_string(row, "analysisId").filter(|value| imported_analyses.contains(value)))
        .bind(required_time(row, "createdAt", "HistoryRecord", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("HistoryRecord", &id))?;
    }
    imported_counts.insert("history_record".into(), rows.len() as i64);

    /* ------------------------------------------------------------ AI 日志 */
    let rows = sqlx::query("SELECT * FROM \"AiCallLog\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "AiCallLog")?;
        let usage_status = match opt_string(row, "usageStatus").as_deref() {
            Some("complete") => "complete",
            Some("partial") => "partial",
            Some("unavailable") => "unavailable",
            _ => "legacy_unknown",
        };
        let cost_status = match opt_string(row, "costStatus").as_deref() {
            Some("estimated") => "estimated",
            _ => "unknown",
        };
        sqlx::query(
            "INSERT INTO ai_call_log(id, owner_id, request_id, endpoint, task_type, provider_id,
                 model, model_tier, is_fallback, prompt_tokens, completion_tokens, total_tokens,
                 estimated_cost_cny, usage_status, cost_status, request_count, latency_ms, success,
                 error_code, route_reason, created_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, ?16, ?17, ?18, ?19, ?20)",
        )
        .bind(&id)
        .bind(opt_string(row, "requestId").unwrap_or_default())
        .bind(opt_string(row, "endpoint").unwrap_or_default())
        .bind(required_string(row, "taskType", "AiCallLog")?)
        .bind(required_string(row, "providerId", "AiCallLog")?)
        .bind(required_string(row, "model", "AiCallLog")?)
        .bind(opt_string(row, "modelTier").unwrap_or_else(|| "flash".into()))
        .bind(i64::from(read_bool(row, "isFallback")))
        .bind(optional_i64(row, "promptTokens"))
        .bind(optional_i64(row, "completionTokens"))
        .bind(optional_i64(row, "totalTokens"))
        .bind(optional_f64(row, "estimatedCostCNY"))
        .bind(usage_status)
        .bind(cost_status)
        .bind(optional_i64(row, "requestCount"))
        .bind(optional_i64(row, "latencyMs").unwrap_or(0).max(0))
        .bind(i64::from(read_bool_or(row, "success", true)))
        .bind(opt_string(row, "errorCode").unwrap_or_default())
        .bind(opt_string(row, "routeReason").unwrap_or_default())
        .bind(required_time(row, "createdAt", "AiCallLog", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("AiCallLog", &id))?;
    }
    imported_counts.insert("ai_call_log".into(), rows.len() as i64);

    /* ------------------------------------------------------------ 事件日志 */
    let rows = sqlx::query("SELECT * FROM \"EventLog\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "EventLog")?;
        sqlx::query(
            "INSERT INTO event_log(id, owner_id, event, meta_json, created_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4)",
        )
        .bind(&id)
        .bind(required_string(row, "event", "EventLog")?)
        .bind(required_json_or_default(
            row, "meta", "EventLog", &id, "{}",
        )?)
        .bind(required_time(row, "createdAt", "EventLog", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("EventLog", &id))?;
    }
    imported_counts.insert("event_log".into(), rows.len() as i64);

    /* ---------------------------------------------------------------- 配置 */
    let rows = sqlx::query("SELECT * FROM \"AppConfig\"")
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let key = required_string(row, "key", "AppConfig")?;
        sqlx::query(
            "INSERT INTO app_config(key, value, category, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, category = excluded.category,
                 updated_at = excluded.updated_at",
        )
        .bind(&key)
        .bind(required_json(row, "value", "AppConfig", &key)?)
        .bind(opt_string(row, "category").unwrap_or_else(|| "general".into()))
        .bind(required_time(row, "updatedAt", "AppConfig", &key)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("AppConfig", &key))?;
    }
    imported_counts.insert("app_config".into(), rows.len() as i64);

    /* ---------------------------------------------------------------- 反馈 */
    let rows = sqlx::query("SELECT * FROM \"FeedbackRecord\" WHERE \"userId\" = ?1")
        .bind(LEGACY_OWNER)
        .fetch_all(source)
        .await
        .map_err(map_sqlx)?;
    for row in &rows {
        let id = required_string(row, "id", "FeedbackRecord")?;
        sqlx::query(
            "INSERT INTO feedback_record(id, owner_id, understood, useful, comment, status, severity,
                 source_page, created_at)
             VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(&id)
        .bind(i64::from(read_bool(row, "understood")))
        .bind(i64::from(read_bool(row, "useful")))
        .bind(opt_string(row, "comment").unwrap_or_default())
        .bind(opt_string(row, "status").unwrap_or_else(|| "open".into()))
        .bind(opt_string(row, "severity").unwrap_or_else(|| "medium".into()))
        .bind(opt_string(row, "sourcePage").unwrap_or_default())
        .bind(required_time(row, "createdAt", "FeedbackRecord", &id)?)
        .execute(&mut *tx)
        .await
        .map_err(migration_db_error("FeedbackRecord", &id))?;
    }
    imported_counts.insert("feedback_record".into(), rows.len() as i64);

    report_progress(74, "reports");
    /* ------------------------------------------------------- 退役表归档 */
    let mut archived_rows = 0_i64;
    for table in RETIRED_TABLES {
        if !tables.contains(table) {
            continue;
        }
        let has_user_id = column_exists(source, table, "userId").await?;
        let sql = if has_user_id {
            format!(
                "SELECT * FROM \"{}\" WHERE \"userId\" = ?1",
                quote_ident(table)
            )
        } else {
            format!("SELECT * FROM \"{}\"", quote_ident(table))
        };
        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
        if has_user_id {
            query = query.bind(LEGACY_OWNER);
        }
        let rows = query.fetch_all(source).await.map_err(map_sqlx)?;
        for row in &rows {
            let row_id = archive_row_id(row);
            let payload = row_to_json(row);
            sqlx::query(
                "INSERT INTO legacy_archive(id, table_name, row_id, payload_json, archived_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(table)
            .bind(&row_id)
            .bind(serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into()))
            .bind(&now)
            .execute(&mut *tx)
            .await
            .map_err(migration_db_error(table, &row_id))?;
            archived_rows += 1;
        }
    }
    imported_counts.insert("legacy_archive".into(), archived_rows);
    let projected = assets::project_legacy_assets(&mut tx).await?;

    report_progress(84, "archive");
    /* ------------------------------------------------------- 迁移元数据 */
    let manifest = json!({
        "sourcePath": request.source_path.to_string_lossy(),
        "sourceSha256": source_sha,
        "sourceWalSha256": &source_wal_sha,
        "schemaMigrations": prisma_migrations,
        "tableCounts": &source_counts,
        "maxUpdatedAt": max_updated,
        "importedAt": &now,
        "importedCounts": &imported_counts,
        "projectedLegacyAssets": projected,
        "skippedOtherOwner": skipped_other_owner,
        "omittedTables": RETIRED_TABLES,
        "reportFiles": report_files,
        "owner": LEGACY_OWNER,
        "policy": "COPY_IMPORT_ONE_TIME_SWITCH",
    });
    sqlx::query(
        "INSERT INTO migration_source_state(id, source_path, source_sha256, manifest_json, imported_at)
         VALUES (1, ?1, ?2, ?3, ?4)",
    )
    .bind(request.source_path.to_string_lossy().to_string())
    .bind(source_sha)
    .bind(serde_json::to_string(&manifest).unwrap_or_else(|_| "{}".into()))
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO operation(operation_id, kind, completed_at) VALUES (?1, 'legacy-import', ?2)
         ON CONFLICT(operation_id) DO NOTHING",
    )
    .bind(format!("import:{source_sha}"))
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    sqlx::query(
        "INSERT INTO library_meta(key, value) VALUES ('sourceDivergencePolicy', 'SOURCE_DIVERGED')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;

    #[cfg(test)]
    crate::test_checkpoint("import-before-sqlite-commit");
    tx.commit().await.map_err(map_sqlx)?;
    #[cfg(test)]
    crate::test_checkpoint("import-after-sqlite-commit");
    source.close().await;

    report_progress(92, "verify");
    /* ------------------------------------------------------------ 校验 */
    let fk_rows = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(target.pool())
        .await
        .map_err(map_sqlx)?;
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(target.pool())
        .await
        .map_err(map_sqlx)?;
    if !fk_rows.is_empty() {
        return Err(AppError::new(
            "FOREIGN_KEY_VIOLATIONS",
            format!("导入后存在 {} 条外键违规，已回滚。", fk_rows.len()),
        ));
    }
    if integrity != "ok" {
        return Err(AppError::new(
            "INTEGRITY_CHECK_FAILED",
            "导入后 SQLite 完整性检查失败，已回滚。",
        ));
    }
    let json_invalid: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM analysis WHERE json_valid(strengths_json) = 0)
              + (SELECT COUNT(*) FROM analysis WHERE json_valid(per_question_json) = 0)
              + (SELECT COUNT(*) FROM training_task WHERE json_valid(tasks_json) = 0)
              + (SELECT COUNT(*) FROM report_document WHERE json_valid(related_links_json) = 0)
              + (SELECT COUNT(*) FROM evidence_chain
                 WHERE rubric_breakdown_json IS NOT NULL AND json_valid(rubric_breakdown_json) = 0)",
    )
    .fetch_one(target.pool())
    .await
    .map_err(map_sqlx)?;
    if json_invalid != 0 {
        return Err(AppError::new(
            "MIGRATION_JSON_INVALID",
            "导入后存在非法 JSON 字段，已回滚。",
        ));
    }

    let mut target_counts = Map::new();
    for table in [
        "resume",
        "job_description",
        "preparation_case",
        "analysis",
        "interview_session",
        "interview_round",
        "training_task",
        "evidence_chain",
        "skill_profile",
        "mission",
        "mission_step",
        "report_document",
        "report_file",
        "history_record",
        "ai_call_log",
        "event_log",
        "app_config",
        "feedback_record",
        "legacy_archive",
    ] {
        let count: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
                .fetch_one(target.pool())
                .await
                .map_err(map_sqlx)?;
        target_counts.insert(table.to_string(), json!(count));
    }
    let fts_counts = json!({
        "resume": count_fts(target.pool(), "resume_fts").await?,
        "job_description": count_fts(target.pool(), "jd_fts").await?,
        "analysis": count_fts(target.pool(), "analysis_fts").await?,
        "report": count_fts(target.pool(), "report_fts").await?,
        "evidence": count_fts(target.pool(), "evidence_fts").await?,
        "history": count_fts(target.pool(), "history_fts").await?,
    });

    // 关闭目标并落盘；WAL checkpoint 后再替换文件。
    let (busy, log, checkpointed): (i64, i64, i64) =
        sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
            .fetch_one(target.pool())
            .await
            .map_err(map_sqlx)?;
    if busy != 0 || log != checkpointed {
        return Err(AppError::database("导入副本的 WAL 尚未完全落盘。"));
    }
    target.close().await;
    fs::OpenOptions::new()
        .write(true)
        .open(&staging_db)?
        .sync_all()?;
    for item in fs::read_dir(staging_reports)? {
        fs::OpenOptions::new()
            .write(true)
            .open(item?.path())?
            .sync_all()?;
    }
    let target_bytes = std::fs::metadata(&staging_db)?.len();
    let target_sha = sha256_file(&staging_db)?;

    if sha256_file(&request.source_path)? != source_sha
        || optional_file_sha(&source_wal)? != source_wal_sha
    {
        return Err(AppError::conflict(
            "旧资料库在导入期间发生变化，请关闭旧版应用后重试。",
        ));
    }
    if inspect_target(final_db).await?.has_data {
        return Err(AppError::conflict("目标资料库在导入期间已写入业务数据。"));
    }
    publish_import(staging, &request.library_dir, &target_sha)?;
    report_progress(100, "done");

    Ok(ImportOutcome {
        status: "PASS".into(),
        source_path: request.source_path.to_string_lossy().to_string(),
        source_sha256: source_sha.to_string(),
        target_path: final_db.to_string_lossy().to_string(),
        target_sha256: target_sha,
        target_bytes,
        elapsed_ms: started.elapsed().as_millis(),
        source_counts: serde_json::to_value(source_counts).unwrap_or_else(|_| json!({})),
        imported_counts: serde_json::to_value(imported_counts).unwrap_or_else(|_| json!({})),
        target_counts: Value::Object(target_counts),
        report_files,
        fts_counts,
        integrity_check: integrity,
        foreign_key_violations: 0,
    })
}

/// 来源变化检测：比较当前源文件 SHA-256 与导入记录。
pub async fn check_source_divergence(db: &Database) -> Result<bool, AppError> {
    let Some(summary) = db.migration_summary().await? else {
        return Ok(false);
    };
    let source = PathBuf::from(&summary.source_path);
    if !source.is_file() {
        return Ok(true);
    }
    let current = sha256_file(&source)?;
    if current != summary.source_sha256 {
        return Ok(true);
    }
    let active_wal = optional_file_sha(&sqlite_sidecar(&source, "-wal"))?;
    Ok(active_wal.as_deref() != summary.report["sourceWalSha256"].as_str())
}

fn sqlite_sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut sidecar = path.as_os_str().to_os_string();
    sidecar.push(suffix);
    sidecar.into()
}

fn optional_file_sha(path: &Path) -> Result<Option<String>, AppError> {
    match std::fs::File::open(path) {
        Ok(mut file) => {
            let mut digest = Sha256::new();
            std::io::copy(&mut file, &mut digest)?;
            Ok(Some(hex::encode(digest.finalize())))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

async fn inspect_target(path: &Path) -> Result<TargetState, AppError> {
    if !path.is_file() {
        return Ok(TargetState::default());
    }
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .read_only(true)
                .create_if_missing(false),
        )
        .await
        .map_err(map_sqlx)?;
    let tables: HashSet<String> =
        sqlx::query_scalar::<_, String>("SELECT name FROM sqlite_schema WHERE type = 'table'")
            .fetch_all(&pool)
            .await
            .map_err(map_sqlx)?
            .into_iter()
            .collect();
    if !tables.contains("local_owner") || !tables.contains("_sqlx_migrations") {
        return Err(AppError::conflict("目标文件不是可覆盖导入的面经宝资料库。"));
    }
    let imported_source = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT source_sha256, json_extract(manifest_json,'$.sourceWalSha256')
         FROM migration_source_state WHERE id=1",
    )
    .fetch_optional(&pool)
    .await
    .map_err(map_sqlx)?;
    let mut has_data = false;
    for table in [
        "resume",
        "job_description",
        "preparation_case",
        "analysis",
        "interview_session",
        "training_task",
        "evidence_chain",
        "history_record",
        "report_document",
        "memory_item",
        "draft",
        "app_config",
        "asset",
        "agent_run",
        "ai_call_log",
        "migration_source_state",
        "feedback_record",
        "mission",
        "event_log",
    ] {
        let exists: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT EXISTS(SELECT 1 FROM {table})"
        )))
        .fetch_one(&pool)
        .await
        .map_err(map_sqlx)?;
        has_data |= exists;
    }
    pool.close().await;
    Ok(TargetState {
        imported_source,
        has_data,
    })
}

async fn column_exists(pool: &SqlitePool, table: &str, column: &str) -> Result<bool, AppError> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA table_info(\"{}\")",
        quote_ident(table)
    )))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .any(|row| opt_string(row, "name").as_deref() == Some(column)))
}

async fn count_fts(pool: &SqlitePool, table: &str) -> Result<i64, AppError> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .map_err(map_sqlx)
}

/* --------------------------------------------------------------- 工具函数 */

fn quote_ident(name: &str) -> String {
    name.replace('"', "\"\"")
}

fn sha256_bytes(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn sha256_file(path: &Path) -> Result<String, AppError> {
    let bytes = std::fs::read(path)?;
    Ok(sha256_bytes(&bytes))
}

fn opt_string(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(column).ok().flatten()
}

fn required_string(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
) -> Result<String, AppError> {
    opt_string(row, column).ok_or_else(|| {
        AppError::new(
            "MIGRATION_NULL_REQUIRED",
            format!("旧数据缺少必需字段：{table}.{column}"),
        )
    })
}

fn optional_i64(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<i64> {
    row.try_get::<Option<i64>, _>(column).ok().flatten()
}

fn optional_f64(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<f64> {
    row.try_get::<Option<f64>, _>(column).ok().flatten()
}

fn required_i64(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
) -> Result<i64, AppError> {
    optional_i64(row, column).ok_or_else(|| {
        AppError::new(
            "MIGRATION_NULL_REQUIRED",
            format!("旧数据缺少必需数值：{table}.{column}（{id}）"),
        )
    })
}

fn read_bool(row: &sqlx::sqlite::SqliteRow, column: &str) -> bool {
    read_bool_or(row, column, false)
}

fn read_bool_or(row: &sqlx::sqlite::SqliteRow, column: &str, default: bool) -> bool {
    if let Some(value) = optional_i64(row, column) {
        return value != 0;
    }
    match opt_string(row, column).as_deref() {
        Some("true") | Some("1") => true,
        Some("false") | Some("0") => false,
        _ => default,
    }
}

fn required_time(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
) -> Result<String, AppError> {
    normalize_time(opt_string(row, column), table, id)?.ok_or_else(|| {
        AppError::new(
            "MIGRATION_NULL_REQUIRED",
            format!("旧数据缺少必需时间：{table}.{column}（{id}）"),
        )
    })
}

fn normalize_time(raw: Option<String>, table: &str, id: &str) -> Result<Option<String>, AppError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    if let Ok(epoch) = raw.parse::<i64>() {
        let (seconds, nanos) = if epoch.abs() > 100_000_000_000 {
            (epoch / 1000, ((epoch % 1000) * 1_000_000) as u32)
        } else {
            (epoch, 0)
        };
        if let Some(dt) = Utc.timestamp_opt(seconds, nanos).single() {
            return Ok(Some(dt.to_rfc3339_opts(SecondsFormat::Millis, false)));
        }
    }
    let normalized = raw.replace(' ', "T");
    let candidates = [normalized.clone(), format!("{normalized}Z")];
    for candidate in &candidates {
        if let Ok(dt) = DateTime::parse_from_rfc3339(candidate) {
            return Ok(Some(
                dt.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Millis, false),
            ));
        }
    }
    for format in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
    ] {
        if let Ok(dt) = NaiveDateTime::parse_from_str(&normalized, format) {
            return Ok(Some(
                dt.and_utc().to_rfc3339_opts(SecondsFormat::Millis, false),
            ));
        }
    }
    let preview: String = raw.chars().take(40).collect();
    Err(AppError::new(
        "MIGRATION_INVALID_TIME",
        format!("无法解析时间：{table}（{id}）"),
    )
    .with_details(json!({ "table": table, "id": id, "rawPreview": preview })))
}

fn required_json(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
) -> Result<String, AppError> {
    let raw = opt_string(row, column).ok_or_else(|| {
        AppError::new(
            "MIGRATION_NULL_REQUIRED",
            format!("旧数据缺少必需 JSON：{table}.{column}（{id}）"),
        )
    })?;
    validate_json(raw, table, column, id)
}

fn required_json_or_default(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
    default: &str,
) -> Result<String, AppError> {
    match opt_string(row, column) {
        Some(raw) if !raw.trim().is_empty() => validate_json(raw, table, column, id),
        _ => Ok(default.to_string()),
    }
}

fn nullable_json(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
) -> Result<Option<String>, AppError> {
    match opt_string(row, column) {
        Some(raw) if !raw.trim().is_empty() => validate_json(raw, table, column, id).map(Some),
        _ => Ok(None),
    }
}

fn validate_json(raw: String, table: &str, column: &str, id: &str) -> Result<String, AppError> {
    let value: Value = serde_json::from_str(&raw).map_err(|_| {
        AppError::new(
            "MIGRATION_INVALID_JSON",
            format!("旧数据包含非法 JSON：{table}.{column}（{id}）"),
        )
        .with_details(json!({ "table": table, "column": column, "id": id }))
    })?;
    serde_json::to_string(&value).map_err(|_| {
        AppError::new(
            "MIGRATION_INVALID_JSON",
            format!("旧数据 JSON 无法规范化：{table}.{column}（{id}）"),
        )
    })
}

fn raw_json_or_text(
    row: &sqlx::sqlite::SqliteRow,
    column: &str,
    table: &str,
    id: &str,
) -> Result<Option<Value>, AppError> {
    let Some(raw) = opt_string(row, column) else {
        return Ok(None);
    };
    if raw.trim().is_empty() {
        return Ok(None);
    }
    match serde_json::from_str::<Value>(&raw) {
        Ok(value) => Ok(Some(value)),
        Err(_)
            if matches!(
                column,
                "gapAnalysis" | "oneLineRoast" | "interviewPersonality" | "personalityType"
            ) =>
        {
            Ok(Some(Value::String(raw)))
        }
        Err(_) => Err(AppError::new(
            "MIGRATION_INVALID_JSON",
            format!("旧数据包含非法 JSON：{table}.{column}（{id}）"),
        )),
    }
}

fn validate_report_file_name(name: &str) -> Result<(), AppError> {
    let path = Path::new(name);
    let safe = !name.is_empty()
        && path.file_name().and_then(|value| value.to_str()) == Some(name)
        && !name.contains("..")
        && !name.contains('/')
        && !name.contains('\\');
    if safe {
        Ok(())
    } else {
        Err(AppError::new(
            "REPORT_PATH_UNSAFE",
            "报告文件名包含不安全路径，已拒绝导入。",
        ))
    }
}

fn migration_db_error(table: &'static str, id: &str) -> impl Fn(sqlx::Error) -> AppError {
    let id = id.to_string();
    move |err| {
        let mapped = map_sqlx(err);
        mapped.with_details(json!({ "table": table, "id": id }))
    }
}

fn archive_row_id(row: &sqlx::sqlite::SqliteRow) -> String {
    opt_string(row, "id")
        .or_else(|| {
            row.columns()
                .iter()
                .find(|column| column.name().eq_ignore_ascii_case("key"))
                .and_then(|column| opt_string(row, column.name()))
        })
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
}

fn row_to_json(row: &sqlx::sqlite::SqliteRow) -> Value {
    let mut map = Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        let value = match row.try_get_raw(index) {
            Ok(raw) if raw.is_null() => Value::Null,
            Ok(_) => {
                if let Some(value) = optional_i64(row, column.name()) {
                    json!(value)
                } else if let Some(value) = optional_f64(row, column.name()) {
                    json!(value)
                } else {
                    opt_string(row, column.name())
                        .map(Value::String)
                        .unwrap_or(Value::Null)
                }
            }
            Err(_) => Value::Null,
        };
        map.insert(column.name().to_string(), value);
    }
    Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repo;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "mjb-migration-{label}-{}",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fixture_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../testdata/g2-fixture-01-021")
            .canonicalize()
            .expect("G2 fixture directory must exist")
    }

    fn copy_dir(source: &Path, target: &Path) {
        std::fs::create_dir_all(target).unwrap();
        for entry in std::fs::read_dir(source).unwrap() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_file() {
                std::fs::copy(entry.path(), target.join(entry.file_name())).unwrap();
            }
        }
    }

    async fn import_large(library: &Path) -> ImportOutcome {
        import_legacy(ImportRequest {
            library_dir: library.to_path_buf(),
            source_path: fixture_dir().join("legacy-large.db"),
            reports_dir: fixture_dir().join("reports"),
        })
        .await
        .expect("large fixture imports")
    }

    #[tokio::test]
    async fn imports_large_fixture_with_counts_integrity_and_reports() {
        let temp = TempDir::new("large");
        let outcome = import_large(temp.path()).await;
        assert_eq!(outcome.status, "PASS");
        assert_eq!(outcome.integrity_check, "ok");
        assert_eq!(outcome.foreign_key_violations, 0);
        assert!(
            outcome.elapsed_ms < 120_000,
            "import took {}ms",
            outcome.elapsed_ms
        );
        let counts = outcome.target_counts.as_object().unwrap();
        let count = |name: &str| counts.get(name).and_then(Value::as_i64).unwrap_or(-1);
        assert_eq!(count("resume"), 12);
        assert_eq!(count("job_description"), 12);
        assert_eq!(count("analysis"), 40);
        assert_eq!(count("interview_session"), 12);
        assert_eq!(count("interview_round"), 72);
        assert_eq!(count("training_task"), 2000);
        assert_eq!(count("evidence_chain"), 10000);
        assert_eq!(count("skill_profile"), 20);
        assert_eq!(count("mission"), 30);
        assert_eq!(count("mission_step"), 90);
        assert_eq!(count("report_document"), 500);
        assert_eq!(count("history_record"), 40);
        assert_eq!(count("ai_call_log"), 3000);
        assert_eq!(count("event_log"), 1000);
        assert_eq!(count("app_config"), 10);
        assert_eq!(count("feedback_record"), 50);
        assert!(count("legacy_archive") > 0);
        assert!(outcome.report_files > 0);
        assert!(temp.path().join(DEFAULT_DATABASE_FILE).is_file());
        assert!(temp.path().join("library.json").is_file());
        assert!(temp.path().join("reports").is_dir());
        assert_eq!(
            std::fs::read_dir(temp.path().join("reports"))
                .unwrap()
                .count() as i64,
            outcome.report_files
        );

        let db = Database::open(&temp.path().join(DEFAULT_DATABASE_FILE))
            .await
            .unwrap();
        let analysis = repo::analysis::get(
            db.pool(),
            &sqlx::query_scalar::<_, String>("SELECT id FROM analysis LIMIT 1")
                .fetch_one(db.pool())
                .await
                .unwrap(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(analysis.score_source, "legacy_ai");
        assert_eq!(analysis.dimensions.len(), 5);
        let hits = repo::search::search(db.pool(), "Redis", None, 20)
            .await
            .unwrap();
        assert!(!hits.is_empty(), "imported data must be searchable");
    }

    #[tokio::test]
    async fn corrupt_fixture_rolls_back_without_installing_target() {
        let temp = TempDir::new("corrupt");
        let corrupt = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../testdata/g2-fixture-corrupt-large.db")
            .canonicalize()
            .expect("corrupt fixture must exist");
        let err = import_legacy(ImportRequest {
            library_dir: temp.path().to_path_buf(),
            source_path: corrupt.clone(),
            reports_dir: fixture_dir().join("reports"),
        })
        .await
        .unwrap_err();
        assert!(
            matches!(
                err.code.as_str(),
                "MIGRATION_INVALID_JSON" | "MIGRATION_INVALID_TIME" | "FOREIGN_KEY_VIOLATIONS"
            ),
            "unexpected error code: {} {}",
            err.code,
            err.message
        );
        assert!(!temp.path().join(DEFAULT_DATABASE_FILE).exists());
        assert!(!temp.path().join("library.json").exists());
        // 旧库副本仍可打开（来源未被修改）。
        let source = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&corrupt)
                    .read_only(true),
            )
            .await
            .unwrap();
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&source)
            .await
            .unwrap();
        assert_eq!(integrity, "ok");
        source.close().await;
    }

    #[tokio::test]
    async fn duplicate_import_is_rejected() {
        let temp = TempDir::new("duplicate");
        import_large(temp.path()).await;
        let err = import_legacy(ImportRequest {
            library_dir: temp.path().to_path_buf(),
            source_path: fixture_dir().join("legacy-large.db"),
            reports_dir: fixture_dir().join("reports"),
        })
        .await
        .unwrap_err();
        assert_eq!(err.code, "ALREADY_IMPORTED");
    }

    #[tokio::test]
    async fn missing_report_file_aborts_import() {
        let temp = TempDir::new("missing-report");
        let reports = temp.path().join("source-reports");
        copy_dir(&fixture_dir().join("reports"), &reports);
        let active: String = sqlx::query_scalar(
            "SELECT fileName FROM \"ReportDocument\" WHERE status = 'active' LIMIT 1",
        )
        .fetch_one(
            &SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(
                    SqliteConnectOptions::new()
                        .filename(fixture_dir().join("legacy-large.db"))
                        .read_only(true),
                )
                .await
                .unwrap(),
        )
        .await
        .unwrap();
        std::fs::remove_file(reports.join(&active)).unwrap();
        let library = temp.path().join("library");
        let err = import_legacy(ImportRequest {
            library_dir: library.clone(),
            source_path: fixture_dir().join("legacy-large.db"),
            reports_dir: reports,
        })
        .await
        .unwrap_err();
        assert_eq!(err.code, "REPORT_FILE_MISSING");
        assert!(!library.join(DEFAULT_DATABASE_FILE).exists());
    }

    #[tokio::test]
    async fn source_divergence_is_detected_after_source_changes() {
        let temp = TempDir::new("diverged");
        let source_copy = temp.path().join("legacy-copy.db");
        std::fs::copy(fixture_dir().join("legacy-large.db"), &source_copy).unwrap();
        let library = temp.path().join("library");
        import_legacy(ImportRequest {
            library_dir: library.clone(),
            source_path: source_copy.clone(),
            reports_dir: fixture_dir().join("reports"),
        })
        .await
        .unwrap();
        let db = Database::open(&library.join(DEFAULT_DATABASE_FILE))
            .await
            .unwrap();
        assert!(!check_source_divergence(&db).await.unwrap());

        let source = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(SqliteConnectOptions::new().filename(&source_copy))
            .await
            .unwrap();
        sqlx::query("UPDATE \"User\" SET name = 'changed' WHERE id = 'local_owner'")
            .execute(&source)
            .await
            .unwrap();
        source.close().await;
        assert!(check_source_divergence(&db).await.unwrap());
    }

    #[test]
    fn time_and_path_normalization_are_strict() {
        assert_eq!(
            normalize_time(Some("2026-11-23 07:21:03".into()), "T", "1").unwrap(),
            Some("2026-11-23T07:21:03.000+00:00".into())
        );
        assert_eq!(
            normalize_time(Some("2026-11-23T07:22:27.198+00:00".into()), "T", "1").unwrap(),
            Some("2026-11-23T07:22:27.198+00:00".into())
        );
        assert_eq!(
            normalize_time(Some("2026-11-23T07:22:27.198Z".into()), "T", "1").unwrap(),
            Some("2026-11-23T07:22:27.198+00:00".into())
        );
        assert!(normalize_time(Some("not-a-time".into()), "T", "1").is_err());
        assert_eq!(normalize_time(None, "T", "1").unwrap(), None);
        assert!(validate_report_file_name("report.md").is_ok());
        assert!(validate_report_file_name("../evil.md").is_err());
        assert!(validate_report_file_name("a/b.md").is_err());
    }
}
