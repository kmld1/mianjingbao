//! ReportDocument / report_file Repository。
//!
//! - DB 行是事实来源；Markdown 文件是同步资产（逐文件 SHA-256）。
//! - 外部修改通过文件哈希检测；旧页面不能覆盖外部修改。
//! - 编辑/删除使用 revision 版本校验。

use std::fs;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::models::{ReportDocument, ReportSummary, UpdateReportInput};
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub struct NewReport {
    pub kind: String,
    pub source_id: String,
    pub title: String,
    pub markdown: String,
    pub source_route: String,
    pub related_links: Value,
    pub generated_revision: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn revision_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..16].to_string()
}

fn file_name(id: &str) -> String {
    format!("{id}.md")
}

pub(crate) fn report_path(dir: &Path, name: &str) -> Result<std::path::PathBuf, AppError> {
    let mut parts = Path::new(name).components();
    if !matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(_)), None)
    ) || name.contains([':', '/', '\\'])
        || !name.ends_with(".md")
    {
        return Err(AppError::database("报告文件名无效。"));
    }
    Ok(dir.join(name))
}

fn file_bytes(path: &Path) -> Result<Option<Vec<u8>>, AppError> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_file() && !m.file_type().is_symlink() => Ok(Some(fs::read(path)?)),
        Ok(_) => Err(AppError::conflict("报告路径不是普通文件。")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn hash(bytes: &Option<Vec<u8>>) -> Option<String> {
    bytes.as_deref().map(sha256_hex)
}

#[derive(Serialize, Deserialize)]
struct FileIntent {
    document_id: String,
    name: String,
    previous_db_sha: Option<String>,
    previous_file_sha: Option<String>,
    new_sha: String,
}

const OP_PREFIX: &str = ".report-operation-";

fn stage_file(
    dir: &Path,
    id: &str,
    name: &str,
    previous_db_sha: Option<String>,
    markdown: &str,
) -> Result<(), AppError> {
    fs::create_dir_all(dir)?;
    let dest = report_path(dir, name)?;
    let old = file_bytes(&dest)?;
    let old_hash = hash(&old);
    if old_hash != previous_db_sha {
        return Err(AppError::new(
            "EXTERNAL_MODIFICATION",
            "报告文件已在外部被修改，请刷新后重试。",
        ));
    }
    let operation = dir.join(format!("{OP_PREFIX}{}", uuid::Uuid::new_v4()));
    crate::durability::mkdir(&operation)?;
    let new_sha = sha256_hex(markdown.as_bytes());
    if let Some(bytes) = old {
        crate::durability::create_synced(&operation.join("old"), &bytes)?;
    }
    crate::durability::create_synced(&operation.join("new"), markdown.as_bytes())?;
    let intent = FileIntent {
        document_id: id.into(),
        name: name.into(),
        previous_db_sha,
        previous_file_sha: old_hash,
        new_sha,
    };
    let json =
        serde_json::to_vec(&intent).map_err(|_| AppError::internal("无法记录报告写入意图。"))?;
    crate::durability::atomic_write(&operation.join("intent.json"), &json)?;
    if hash(&file_bytes(&dest)?) != intent.previous_file_sha {
        return Err(AppError::new(
            "EXTERNAL_MODIFICATION",
            "准备写入期间报告被外部修改。",
        ));
    }
    // The new/old source snapshots remain available until SQLite has decided the write.
    crate::durability::create_synced(&operation.join("publish"), markdown.as_bytes())?;
    crate::durability::rename(
        &operation.join("publish"),
        &dest,
        intent.previous_file_sha.is_some(),
    )?;
    #[cfg(test)]
    crate::test_checkpoint("report-file-published");
    Ok(())
}

async fn recover_locked(tx: &mut sqlx::SqliteConnection, dir: &Path) -> Result<(), AppError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if !name
            .to_str()
            .and_then(|x| x.strip_prefix(OP_PREFIX))
            .is_some_and(|x| uuid::Uuid::parse_str(x).is_ok())
            || !entry.file_type()?.is_dir()
        {
            continue;
        }
        let op = entry.path();
        let payload = match fs::read(op.join("intent.json")) {
            Ok(value) => value,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                crate::durability::retire(&op)?;
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        let intent: FileIntent = serde_json::from_slice(&payload)
            .map_err(|_| AppError::database("报告操作记录损坏，已保留现场。"))?;
        let state: Option<(String, String)> = sqlx::query_as(
            "SELECT d.file_name, f.sha256 FROM report_document d JOIN report_file f ON f.document_id=d.id
             WHERE d.owner_id=? AND d.id=?",
        ).bind(OWNER_ID).bind(&intent.document_id).fetch_optional(&mut *tx).await.map_err(map_sqlx)?;
        if state.as_ref().is_some_and(|(name, _)| name != &intent.name) {
            return Err(AppError::conflict("报告恢复路径发生变化，已保留现场。"));
        }
        let db_sha = state.as_ref().map(|(_, sha)| sha);
        let committed = db_sha == Some(&intent.new_sha);
        if !committed && db_sha != intent.previous_db_sha.as_ref() {
            return Err(AppError::conflict("有更新的报告版本，已保留恢复记录。"));
        }
        let target = report_path(dir, &intent.name)?;
        let actual = hash(&file_bytes(&target)?);
        let expected = if committed {
            Some(&intent.new_sha)
        } else {
            intent.previous_file_sha.as_ref()
        };
        if actual.as_ref() != expected {
            if actual.is_some()
                && actual.as_ref() != Some(&intent.new_sha)
                && actual != intent.previous_file_sha
            {
                return Err(AppError::new(
                    "EXTERNAL_MODIFICATION",
                    "恢复时发现外部报告修改，已保留现场。",
                ));
            }
            if let Some(expected) = expected {
                let source = op.join(if committed { "new" } else { "old" });
                let bytes = fs::read(source)?;
                if sha256_hex(&bytes) != *expected {
                    return Err(AppError::database("报告恢复副本哈希不匹配，已保留现场。"));
                }
                let temp = op.join(format!("recovery-{}", uuid::Uuid::new_v4()));
                crate::durability::create_synced(&temp, &bytes)?;
                crate::durability::rename(&temp, &target, actual.is_some())?;
            } else {
                let orphan = op.join("rolled-back-file");
                crate::durability::rename(&target, &orphan, false)?;
            }
            #[cfg(test)]
            crate::test_checkpoint("report-recovered-before-confirmation");
        }
        crate::durability::retire(&op)?;
    }
    Ok(())
}

pub(crate) async fn recover(pool: &SqlitePool, dir: &Path) -> Result<(), AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, dir).await?;
    tx.commit().await.map_err(map_sqlx)
}

pub(crate) async fn finish(
    pool: &SqlitePool,
    dir: &Path,
    tx: sqlx::Transaction<'_, sqlx::Sqlite>,
) -> Result<(), AppError> {
    let result = tx.commit().await.map_err(map_sqlx);
    #[cfg(test)]
    if result.is_ok() {
        crate::test_checkpoint("report-sqlite-committed");
    }
    recover(pool, dir).await?;
    result
}

fn map_report(row: &sqlx::sqlite::SqliteRow) -> Result<ReportDocument, AppError> {
    let related_raw: String = row
        .try_get("related_links_json")
        .map_err(|_| AppError::database("报告数据读取失败。"))?;
    Ok(ReportDocument {
        id: row
            .try_get("id")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        kind: row
            .try_get("kind")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        source_id: row
            .try_get("source_id")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        title: row
            .try_get("title")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        file_name: row
            .try_get("file_name")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        markdown: row
            .try_get("markdown")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        revision: row
            .try_get("revision")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        generated_revision: row
            .try_get("generated_revision")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        source_route: row
            .try_get("source_route")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        related_links: serde_json::from_str(&related_raw)
            .map_err(|_| AppError::new("DATABASE_ERROR", "报告关联链接数据损坏。"))?,
        status: row
            .try_get("status")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        title_customized: super::to_bool(row.try_get("title_customized").unwrap_or(0)),
        user_edited_at: super::opt_string(row, "user_edited_at"),
        deleted_at: super::opt_string(row, "deleted_at"),
        created_at: row
            .try_get("created_at")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|_| AppError::database("报告数据读取失败。"))?,
        file_sha256: None,
        file_bytes: None,
        external_modified: false,
    })
}

const SELECT: &str = "SELECT d.id, d.kind, d.source_id, d.title, d.file_name, d.markdown,
    d.revision, d.generated_revision, d.source_route, d.related_links_json, d.status,
    d.title_customized, d.user_edited_at, d.deleted_at, d.created_at, d.updated_at,
    f.sha256 AS file_sha256, f.bytes AS file_bytes
    FROM report_document d LEFT JOIN report_file f ON f.document_id = d.id";

pub async fn get(
    pool: &SqlitePool,
    reports_dir: &Path,
    id: &str,
) -> Result<Option<ReportDocument>, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, reports_dir).await?;
    let row = get_locked(&mut tx, reports_dir, id).await?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(row)
}

async fn get_locked(
    tx: &mut sqlx::SqliteConnection,
    reports_dir: &Path,
    id: &str,
) -> Result<Option<ReportDocument>, AppError> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{SELECT} WHERE d.owner_id = ?1 AND d.id = ?2"
    )))
    .bind(OWNER_ID)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let Some(row) = row else {
        return Ok(None);
    };
    let mut report = map_report(&row)?;
    report.file_sha256 = super::opt_string(&row, "file_sha256");
    report.file_bytes = super::opt_i64(&row, "file_bytes");
    report.external_modified = match (
        &report.file_sha256,
        hash(&file_bytes(&report_path(reports_dir, &report.file_name)?)?),
    ) {
        (Some(stored), Some(actual)) => stored != &actual,
        (Some(_), None) => true,
        _ => false,
    };
    Ok(Some(report))
}

/// 按 `(kind, source_id)` 查找报告；用于面试/训练报告的懒恢复。
pub async fn find_by_source(
    pool: &SqlitePool,
    reports_dir: &Path,
    kind: &str,
    source_id: &str,
    include_deleted: bool,
) -> Result<Option<ReportDocument>, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, reports_dir).await?;
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM report_document WHERE owner_id = ?1 AND kind = ?2 AND source_id = ?3
           AND (?4 = 1 OR (deleted_at IS NULL AND status = 'active'))",
    )
    .bind(OWNER_ID)
    .bind(kind)
    .bind(source_id)
    .bind(i64::from(include_deleted))
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let report = match id {
        Some(id) => get_locked(&mut tx, reports_dir, &id).await?,
        None => None,
    };
    tx.commit().await.map_err(map_sqlx)?;
    Ok(report)
}

pub async fn list(
    pool: &SqlitePool,
    include_deleted: bool,
    limit: i64,
) -> Result<Vec<ReportSummary>, AppError> {
    let sql = if include_deleted {
        "SELECT id, kind, source_id, title, status, updated_at, deleted_at
         FROM report_document WHERE owner_id = ?1 ORDER BY updated_at DESC LIMIT ?2"
    } else {
        "SELECT id, kind, source_id, title, status, updated_at, deleted_at
         FROM report_document WHERE owner_id = ?1 AND deleted_at IS NULL
           AND status = 'active' ORDER BY updated_at DESC LIMIT ?2"
    };
    let rows = sqlx::query(sql)
        .bind(OWNER_ID)
        .bind(limit.clamp(1, 1000))
        .fetch_all(pool)
        .await
        .map_err(map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| ReportSummary {
            id: row.get("id"),
            kind: row.get("kind"),
            source_id: row.get("source_id"),
            title: row.get("title"),
            status: row.get("status"),
            updated_at: row.get("updated_at"),
            deleted_at: row.get("deleted_at"),
        })
        .collect())
}

/// Recreate a missing Markdown file from the saved revision without changing the database.
pub async fn ensure_saved_generated(
    pool: &SqlitePool,
    reports_dir: &Path,
    kind: &str,
    source_id: &str,
) -> Result<Option<ReportDocument>, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, reports_dir).await?;
    let id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM report_document WHERE owner_id=? AND kind=? AND source_id=?",
    )
    .bind(OWNER_ID)
    .bind(kind)
    .bind(source_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let Some(id) = id else {
        return Ok(None);
    };
    let mut report = get_locked(&mut tx, reports_dir, &id)
        .await?
        .ok_or_else(|| AppError::internal("报告不存在。"))?;
    if report.deleted_at.is_some() {
        return Err(AppError::new(
            "REPORT_DELETED",
            "报告已删除，可从回收站恢复。",
        ));
    }
    let path = report_path(reports_dir, &report.file_name)?;
    crate::backup::ordinary_path(&path)?;
    if !path.try_exists()? {
        let sha = sha256_hex(report.markdown.as_bytes());
        if report.file_sha256.as_deref() != Some(sha.as_str()) {
            return Err(AppError::conflict("报告缺失且保存内容与文件记录不一致。"));
        }
        fs::create_dir_all(reports_dir)?;
        let temp = reports_dir.join(format!(".report-repair-{}", uuid::Uuid::new_v4()));
        let written = (|| -> std::io::Result<()> {
            crate::durability::create_synced(&temp, report.markdown.as_bytes())?;
            crate::durability::rename(&temp, &path, false)
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temp);
        }
        written?;
        report.external_modified = false;
    }
    tx.commit().await.map_err(map_sqlx)?;
    Ok(Some(report))
}

/// 生成（或重新生成）报告。相同 `(kind, source_id)` 的活跃报告会更新并保留 revision 历史链。
pub async fn upsert_generated(
    pool: &SqlitePool,
    reports_dir: &Path,
    input: NewReport,
) -> Result<ReportDocument, AppError> {
    if input.title.trim().is_empty() || input.markdown.trim().is_empty() {
        return Err(AppError::validation("报告标题与正文不能为空。"));
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, reports_dir).await?;
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM report_document WHERE owner_id=? AND kind=? AND source_id=?",
    )
    .bind(OWNER_ID)
    .bind(&input.kind)
    .bind(&input.source_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    let id = if let Some(id) = existing {
        let current = get_locked(&mut tx, reports_dir, &id)
            .await?
            .ok_or_else(|| AppError::internal("报告不存在。"))?;
        let revision = revision_token();
        let related = serde_json::to_string(&input.related_links)
            .map_err(|_| AppError::internal("报告关联链接序列化失败。"))?;
        sqlx::query(
            "UPDATE report_document SET title=?, markdown=?, revision=?, generated_revision=?,
            source_route=?, related_links_json=?, status='active', deleted_at=NULL, updated_at=?
            WHERE id=? AND owner_id=?",
        )
        .bind(input.title.trim())
        .bind(&input.markdown)
        .bind(&revision)
        .bind(&revision)
        .bind(&input.source_route)
        .bind(related)
        .bind(now_iso())
        .bind(&id)
        .bind(OWNER_ID)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
        set_file_metadata(&mut tx, &id, &current.file_name, &input.markdown).await?;
        stage_file(
            reports_dir,
            &id,
            &current.file_name,
            current.file_sha256,
            &input.markdown,
        )?;
        id
    } else {
        insert_generated(&mut tx, reports_dir, input).await?
    };
    finish(pool, reports_dir, tx).await?;
    get(pool, reports_dir, &id)
        .await?
        .ok_or_else(|| AppError::internal("报告写入后无法读取。"))
}

async fn set_file_metadata(
    tx: &mut sqlx::SqliteConnection,
    id: &str,
    name: &str,
    markdown: &str,
) -> Result<(), AppError> {
    sqlx::query("INSERT INTO report_file(document_id, relative_path, sha256, bytes, file_mtime)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(document_id) DO UPDATE SET relative_path=excluded.relative_path,
       sha256=excluded.sha256, bytes=excluded.bytes, file_mtime=excluded.file_mtime")
        .bind(id).bind(format!("reports/{name}")).bind(sha256_hex(markdown.as_bytes()))
        .bind(markdown.len() as i64).bind(now_iso()).execute(tx).await.map_err(map_sqlx)?;
    Ok(())
}

pub(crate) async fn insert_generated(
    tx: &mut sqlx::SqliteConnection,
    reports_dir: &Path,
    input: NewReport,
) -> Result<String, AppError> {
    recover_locked(tx, reports_dir).await?;
    if input.title.trim().is_empty() || input.markdown.trim().is_empty() {
        return Err(AppError::validation("报告标题与正文不能为空。"));
    }
    let now = now_iso();
    let revision = revision_token();
    let related = serde_json::to_string(&input.related_links)
        .map_err(|_| AppError::internal("报告关联链接序列化失败。"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let name = file_name(&id);
    sqlx::query(
        "INSERT INTO report_document(id, owner_id, kind, source_id, title, file_name, markdown,
             revision, generated_revision, source_route, related_links_json, status,
             title_customized, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, 'active', 0, ?11, ?11)",
    )
    .bind(&id)
    .bind(OWNER_ID)
    .bind(&input.kind)
    .bind(&input.source_id)
    .bind(input.title.trim())
    .bind(&name)
    .bind(&input.markdown)
    .bind(&revision)
    .bind(&input.source_route)
    .bind(&related)
    .bind(&now)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?;
    set_file_metadata(tx, &id, &name, &input.markdown).await?;
    stage_file(reports_dir, &id, &name, None, &input.markdown)?;
    Ok(id)
}

pub async fn update(
    pool: &SqlitePool,
    reports_dir: &Path,
    input: &UpdateReportInput,
) -> Result<ReportDocument, AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    recover_locked(&mut tx, reports_dir).await?;
    let current = get_locked(&mut tx, reports_dir, &input.id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "报告不存在。"))?;
    if current.deleted_at.is_some() {
        return Err(AppError::new("NOT_FOUND", "报告已被删除。"));
    }
    if current.revision != input.expected_revision {
        return Err(AppError::conflict("报告已被其他窗口修改，请刷新后重试。")
            .with_details(serde_json::json!({ "currentRevision": current.revision })));
    }
    if current.external_modified && !input.adopt_external && input.markdown.is_some() {
        return Err(AppError::new(
            "EXTERNAL_MODIFICATION",
            "报告文件已在外部被修改。请先查看并确认采用外部内容，或保留当前版本。",
        ));
    }

    let markdown = if input.adopt_external {
        std::fs::read_to_string(report_path(reports_dir, &current.file_name)?)
            .map_err(|_| AppError::new("EXTERNAL_MODIFICATION", "外部报告文件不存在或无法读取。"))?
    } else if let Some(markdown) = &input.markdown {
        markdown.clone()
    } else {
        current.markdown.clone()
    };
    if markdown.trim().is_empty() {
        return Err(AppError::validation("报告正文不能为空。"));
    }

    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&current.title)
        .to_string();
    let title_changed = title != current.title;
    let revision = revision_token();
    let now = now_iso();
    let write_body = input.adopt_external || input.markdown.is_some();
    let affected = sqlx::query(
        "UPDATE report_document SET title = ?1, markdown = ?2, revision = ?3,
             title_customized = ?4, user_edited_at = ?5, updated_at = ?5
         WHERE id = ?6 AND owner_id = ?7 AND revision = ?8 AND deleted_at IS NULL",
    )
    .bind(&title)
    .bind(&markdown)
    .bind(&revision)
    .bind(i64::from(current.title_customized || title_changed))
    .bind(&now)
    .bind(&current.id)
    .bind(OWNER_ID)
    .bind(&input.expected_revision)
    .execute(&mut *tx)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("报告已被其他窗口修改，请刷新后重试。"));
    }
    if write_body {
        if input.adopt_external {
            let path = report_path(reports_dir, &current.file_name)?;
            if hash(&file_bytes(&path)?).as_deref() != Some(&sha256_hex(markdown.as_bytes())) {
                return Err(AppError::new(
                    "EXTERNAL_MODIFICATION",
                    "报告文件再次被修改，请刷新后重试。",
                ));
            }
            set_file_metadata(&mut tx, &current.id, &current.file_name, &markdown).await?;
        } else {
            set_file_metadata(&mut tx, &current.id, &current.file_name, &markdown).await?;
            stage_file(
                reports_dir,
                &current.id,
                &current.file_name,
                current.file_sha256,
                &markdown,
            )?;
        }
    }
    finish(pool, reports_dir, tx).await?;
    get(pool, reports_dir, &current.id)
        .await?
        .ok_or_else(|| AppError::internal("报告更新后无法读取。"))
}

pub async fn soft_delete(
    pool: &SqlitePool,
    id: &str,
    expected_revision: &str,
) -> Result<(), AppError> {
    let now = now_iso();
    let revision = revision_token();
    let affected = sqlx::query(
        "UPDATE report_document SET status = 'deleted', deleted_at = ?1, revision = ?2, updated_at = ?1
         WHERE id = ?3 AND owner_id = ?4 AND revision = ?5 AND deleted_at IS NULL",
    )
    .bind(&now)
    .bind(&revision)
    .bind(id)
    .bind(OWNER_ID)
    .bind(expected_revision)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::conflict("报告已变更或已删除，请刷新后重试。"));
    }
    Ok(())
}

pub async fn restore(
    pool: &SqlitePool,
    reports_dir: &Path,
    id: &str,
) -> Result<ReportDocument, AppError> {
    let now = now_iso();
    let revision = revision_token();
    let affected = sqlx::query(
        "UPDATE report_document SET status = 'active', deleted_at = NULL, revision = ?1, updated_at = ?2
         WHERE id = ?3 AND owner_id = ?4 AND deleted_at IS NOT NULL",
    )
    .bind(&revision)
    .bind(&now)
    .bind(id)
    .bind(OWNER_ID)
    .execute(pool)
    .await
    .map_err(map_sqlx)?
    .rows_affected();
    if affected == 0 {
        return Err(AppError::new("NOT_FOUND", "没有可恢复的已删除报告。"));
    }
    get(pool, reports_dir, id)
        .await?
        .ok_or_else(|| AppError::internal("报告恢复后无法读取。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mjb-report-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample(title: &str, markdown: &str) -> NewReport {
        NewReport {
            kind: "analysis".into(),
            source_id: "analysis-1".into(),
            title: title.into(),
            markdown: markdown.into(),
            source_route: "/analysis/analysis-1".into(),
            related_links: serde_json::json!([]),
            generated_revision: "gen-1".into(),
        }
    }

    #[tokio::test]
    async fn generates_file_hash_and_detects_external_edit() {
        let db = Database::open_in_memory().await.unwrap();
        let dir = temp_dir("ext");
        let report = upsert_generated(db.pool(), &dir, sample("报告", "# 标题\n\n正文"))
            .await
            .unwrap();
        assert_eq!(report.markdown, "# 标题\n\n正文");
        assert!(dir.join(&report.file_name).exists());
        assert!(!report.external_modified);

        std::fs::write(dir.join(&report.file_name), "# 外部修改").unwrap();
        let reloaded = get(db.pool(), &dir, &report.id).await.unwrap().unwrap();
        assert!(reloaded.external_modified);
    }

    #[tokio::test]
    async fn external_edit_blocks_stale_page_overwrite() {
        let db = Database::open_in_memory().await.unwrap();
        let dir = temp_dir("conflict");
        let report = upsert_generated(db.pool(), &dir, sample("报告", "原文"))
            .await
            .unwrap();
        std::fs::write(dir.join(&report.file_name), "外部内容").unwrap();
        let err = update(
            db.pool(),
            &dir,
            &UpdateReportInput {
                id: report.id.clone(),
                title: None,
                markdown: Some("旧页面内容".into()),
                expected_revision: report.revision.clone(),
                adopt_external: false,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "EXTERNAL_MODIFICATION");

        let adopted = update(
            db.pool(),
            &dir,
            &UpdateReportInput {
                id: report.id.clone(),
                title: None,
                markdown: None,
                expected_revision: report.revision.clone(),
                adopt_external: true,
            },
        )
        .await
        .unwrap();
        assert_eq!(adopted.markdown, "外部内容");
        assert!(!adopted.external_modified);
    }

    #[tokio::test]
    async fn revision_guard_and_soft_delete_restore() {
        let db = Database::open_in_memory().await.unwrap();
        let dir = temp_dir("revision");
        let report = upsert_generated(db.pool(), &dir, sample("报告", "原文"))
            .await
            .unwrap();
        let edited = update(
            db.pool(),
            &dir,
            &UpdateReportInput {
                id: report.id.clone(),
                title: Some("新标题".into()),
                markdown: Some("新正文".into()),
                expected_revision: report.revision.clone(),
                adopt_external: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(edited.title, "新标题");
        assert_ne!(edited.revision, report.revision);

        let stale = update(
            db.pool(),
            &dir,
            &UpdateReportInput {
                id: report.id.clone(),
                title: None,
                markdown: Some("旧页面".into()),
                expected_revision: report.revision.clone(),
                adopt_external: false,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(stale.code, "CONFLICT");

        soft_delete(db.pool(), &report.id, &edited.revision)
            .await
            .unwrap();
        let deleted = get(db.pool(), &dir, &report.id).await.unwrap().unwrap();
        assert_eq!(deleted.status, "deleted");
        assert!(list(db.pool(), false, 10).await.unwrap().is_empty());
    }
}
