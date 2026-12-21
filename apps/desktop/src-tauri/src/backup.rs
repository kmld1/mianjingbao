//! G2/G8 完整资料库备份与恢复。
//!
//! 设计要点：
//! - 单文件容器 `*.mjbbackup`：魔数 + header JSON + 连续 payload；每个条目带 SHA-256。
//! - 数据库使用 `VACUUM INTO` 生成 WAL 一致快照，快照上执行 `integrity_check` 与外键检查。
//! - 报告与资产按实际文件字节归档（包含尚未在界面打开的外部修改）。
//! - 密钥默认**不进入**备份；显式授权时使用 PBKDF2-HMAC-SHA256 + AES-256-GCM 加密密钥包。
//! - 恢复先解压到临时目录并完整校验，再原子替换目标目录；失败回滚。
//! - 恢复中断通过目标目录旁的 intent 文件在下次启动时确定性恢复。

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit, consts::U12};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use zeroize::{Zeroize, Zeroizing};

use crate::db::models::LibraryCounts;
use crate::db::repo;
use crate::error::AppError;
use crate::providers::config::ProviderConfig;
use crate::providers::secrets::{SecretStore, origin_of};

pub const BACKUP_FORMAT: &str = "mianjingbao-backup";
pub const BACKUP_FORMAT_VERSION: u32 = 1;
const MAGIC: &[u8; 13] = b"MJB-BACKUP-1\n";
const HEADER_LIMIT: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const METADATA_ENTRY_LIMIT: u64 = 10 * 1024 * 1024;
const WORK_DIR_PREFIX: &str = ".mjb-restore-work-";
const INTENT_SUFFIX: &str = ".restore-intent.json";
pub const BACKUP_EXTENSION: &str = "mjbbackup";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    pub document_id: String,
    pub file: BackupFile,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupAsset {
    pub relative_path: String,
    pub file: BackupFile,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CredentialsManifest {
    pub included: bool,
    pub scheme: Option<String>,
    pub entries: i64,
    pub file: Option<String>,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupLibrary {
    pub database_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub path: String,
    pub offset: u64,
    pub length: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format: String,
    pub format_version: u32,
    pub app_version: String,
    pub created_at: String,
    pub schema_version: i64,
    pub library: BackupLibrary,
    pub database: BackupFile,
    pub reports: Vec<BackupReport>,
    pub assets: Vec<BackupAsset>,
    pub workspace: Option<BackupFile>,
    pub credentials: CredentialsManifest,
    pub counts: LibraryCounts,
    pub entries: Vec<BackupEntry>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub manifest_sha256: String,
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
    pub schema_version: i64,
    pub report_count: i64,
    pub asset_count: i64,
    pub credentials_included: bool,
    pub workspace_included: bool,
    pub counts: LibraryCounts,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub manifest_sha256: String,
    pub format_version: u32,
    pub app_version: String,
    pub created_at: String,
    pub schema_version: i64,
    pub database_bytes: u64,
    pub report_count: i64,
    pub asset_count: i64,
    pub credentials_included: bool,
    pub workspace_included: bool,
    pub counts: LibraryCounts,
    pub structure_valid: bool,
}

#[derive(Clone, Default)]
pub struct BackupOptions {
    pub include_credentials: bool,
    pub passphrase: Option<Zeroizing<String>>,
    pub preferences_path: Option<PathBuf>,
}

#[derive(Clone, Default)]
pub struct RestoreOptions {
    pub expected_manifest: Option<String>,
    pub passphrase: Option<Zeroizing<String>>,
    pub restore_credentials: bool,
    pub allow_replace: bool,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyEntry {
    pub provider_id: String,
    pub origin: String,
    pub secret: String,
}

impl Drop for KeyEntry {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

impl std::fmt::Debug for KeyEntry {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        fmt.debug_struct("KeyEntry")
            .field("provider_id", &self.provider_id)
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    pub target_dir: String,
    pub database_file: String,
    pub counts: LibraryCounts,
    pub report_count: i64,
    pub credentials_restored: bool,
    pub workspace_restored: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_restore_error: Option<String>,
    pub pre_restore_dir: Option<String>,
    pub switched_current_library: bool,
    #[serde(skip)]
    pub workspace_preferences: Option<Vec<u8>>,
}

#[derive(Debug)]
pub struct PreparedRestore {
    pub manifest: BackupManifest,
    pub work_dir: PathBuf,
    pub database_path: PathBuf,
    pub counts: LibraryCounts,
    pub credentials: Option<Vec<KeyEntry>>,
    pub workspace_preferences: Option<Vec<u8>>,
}

#[derive(Debug)]
pub struct AppliedRestore {
    pub target_dir: PathBuf,
    pub pre_restore_dir: Option<PathBuf>,
    pub database_file: String,
    pub schema_version: i64,
    pub counts: LibraryCounts,
    pub report_count: i64,
    pub workspace_preferences: Option<Vec<u8>>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn hash_file(path: &Path) -> Result<(u64, String), AppError> {
    ordinary_path(path)?;
    let mut file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(AppError::validation("备份源必须是普通文件。"));
    }
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        total += read as u64;
        hasher.update(&buffer[..read]);
    }
    Ok((total, hex::encode(hasher.finalize())))
}

/// 仅允许普通相对路径；拒绝绝对路径、盘符、`..`、反斜杠与 NUL。
pub fn safe_relative(path: &str) -> Result<PathBuf, AppError> {
    let valid_component = |part: &str| {
        let stem = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        let device = matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|suffix| {
                matches!(
                    suffix,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
        !part.is_empty()
            && part.len() <= 255
            && !part.ends_with([' ', '.'])
            && !part.chars().any(|ch| {
                ch.is_control() || matches!(ch, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            })
            && !device
    };
    let candidate = Path::new(path);
    if path.len() > 1024
        || !path.split('/').all(valid_component)
        || candidate
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(AppError::validation("备份条目路径无效。"));
    }
    Ok(candidate.to_path_buf())
}

fn safe_file_name(name: &str, extension: &str) -> Result<(), AppError> {
    safe_relative(name)?;
    if name.is_empty()
        || name.len() > 255
        || name.contains("..")
        || name.contains('/')
        || name.contains('\\')
        || name.contains(':')
        || name.contains('\0')
        || !name.to_ascii_lowercase().ends_with(extension)
    {
        return Err(AppError::validation("备份文件名无效。"));
    }
    Ok(())
}

/* ------------------------------------------------------------------ 计数 */

async fn query_counts(pool: &SqlitePool) -> Result<LibraryCounts, AppError> {
    let count = |sql: &'static str| async move {
        sqlx::query_scalar::<_, i64>(sql)
            .fetch_one(pool)
            .await
            .map_err(crate::db::map_sqlx)
    };
    Ok(LibraryCounts {
        resumes: count("SELECT COUNT(*) FROM resume WHERE deleted_at IS NULL").await?,
        job_descriptions: count("SELECT COUNT(*) FROM job_description WHERE deleted_at IS NULL")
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

/* --------------------------------------------------------------- 快照校验 */

pub(crate) async fn open_readonly(path: &Path) -> Result<SqlitePool, AppError> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(|_| AppError::new("BACKUP_DATABASE_INVALID", "备份中的数据库无法打开。"))
}

pub async fn verify_database_file(
    path: &Path,
    expected_schema: Option<i64>,
    expected_counts: Option<&LibraryCounts>,
) -> Result<LibraryCounts, AppError> {
    let pool = open_readonly(path).await?;
    let result = verify_database_pool(&pool, expected_schema, expected_counts).await;
    pool.close().await;
    result
}

async fn verify_database_pool(
    pool: &SqlitePool,
    expected_schema: Option<i64>,
    expected_counts: Option<&LibraryCounts>,
) -> Result<LibraryCounts, AppError> {
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(pool)
        .await
        .map_err(crate::db::map_sqlx)?;
    if integrity != "ok" {
        return Err(AppError::new(
            "BACKUP_INTEGRITY_FAILED",
            "数据库完整性检查未通过，备份或目标库可能已损坏。",
        ));
    }
    let violations = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(pool)
        .await
        .map_err(crate::db::map_sqlx)?;
    if !violations.is_empty() {
        return Err(
            AppError::new("BACKUP_INTEGRITY_FAILED", "数据库外键检查未通过。")
                .with_details(json!({"violations": violations.len()})),
        );
    }
    let version: Option<i64> = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
        .fetch_one(pool)
        .await
        .map_err(crate::db::map_sqlx)?;
    let version =
        version.ok_or_else(|| AppError::new("BACKUP_DATABASE_INVALID", "数据库迁移版本缺失。"))?;
    if version > crate::db::APP_SCHEMA_VERSION {
        return Err(AppError::new(
            "DB_NEWER_THAN_APP",
            "备份由更高版本的面经宝创建，请升级应用后再恢复。",
        )
        .with_details(json!({
            "databaseVersion": version,
            "appVersion": crate::db::APP_SCHEMA_VERSION
        })));
    }
    if let Some(expected) = expected_schema
        && version != expected
    {
        return Err(AppError::new(
            "BACKUP_MANIFEST_MISMATCH",
            "备份清单的 Schema 版本与数据库不一致。",
        ));
    }
    for table in [
        "resume_fts",
        "jd_fts",
        "analysis_fts",
        "report_fts",
        "evidence_fts",
        "memory_fts",
        "history_fts",
    ] {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        )
        .bind(table)
        .fetch_one(pool)
        .await
        .map_err(crate::db::map_sqlx)?;
        if exists != 1 {
            return Err(AppError::new(
                "BACKUP_INTEGRITY_FAILED",
                "数据库缺少全文索引表，恢复被拒绝。",
            )
            .with_details(json!({"table": table})));
        }
    }
    let counts = query_counts(pool).await?;
    if let Some(expected) = expected_counts
        && &counts != expected
    {
        return Err(AppError::new(
            "BACKUP_MANIFEST_MISMATCH",
            "备份清单中的数据量与数据库不一致。",
        )
        .with_details(json!({"expected": expected, "actual": counts})));
    }
    Ok(counts)
}

/* ------------------------------------------------------------ 密钥包加密 */

const KDF_NAME: &str = "pbkdf2-hmac-sha256";
const CIPHER_NAME: &str = "aes-256-gcm";
const LEGACY_KDF_ITERATIONS: u32 = 120_000;
const KDF_ITERATIONS: u32 = 600_000;

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        key_block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    let mut outer = Sha256::new();
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for index in 0..BLOCK {
        ipad[index] ^= key_block[index];
        opad[index] ^= key_block[index];
    }
    inner.update(ipad);
    inner.update(data);
    outer.update(opad);
    outer.update(inner.finalize());
    outer.finalize().into()
}

fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32, output: &mut [u8]) {
    let mut counter: u32 = 1;
    let mut filled = 0;
    while filled < output.len() {
        let mut block = Vec::with_capacity(salt.len() + 4);
        block.extend_from_slice(salt);
        block.extend_from_slice(&counter.to_be_bytes());
        let mut u = hmac_sha256(password, &block);
        let mut t = u;
        for _ in 1..iterations {
            u = hmac_sha256(password, &u);
            for index in 0..32 {
                t[index] ^= u[index];
            }
        }
        let take = (output.len() - filled).min(32);
        output[filled..filled + take].copy_from_slice(&t[..take]);
        filled += take;
        counter += 1;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyPackage {
    version: u32,
    entries: Vec<KeyEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedPackage {
    version: u32,
    kdf: String,
    iterations: u32,
    salt: String,
    cipher: String,
    nonce: String,
    ciphertext: String,
}

fn validate_passphrase(passphrase: &str) -> Result<(), AppError> {
    if passphrase.chars().count() < 8 {
        return Err(AppError::validation("密钥包口令至少需要 8 个字符。"));
    }
    Ok(())
}

pub fn encrypt_key_package(entries: &[KeyEntry], passphrase: &str) -> Result<Vec<u8>, AppError> {
    validate_passphrase(passphrase)?;
    let package = KeyPackage {
        version: 1,
        entries: entries.to_vec(),
    };
    let plaintext = Zeroizing::new(
        serde_json::to_vec(&package).map_err(|_| AppError::internal("密钥包序列化失败。"))?,
    );
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut salt);
    rand::rng().fill_bytes(&mut nonce_bytes);
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2_sha256(
        passphrase.as_bytes(),
        &salt,
        KDF_ITERATIONS,
        key.as_mut_slice(),
    );
    let cipher = Aes256Gcm::new_from_slice(key.as_slice())
        .map_err(|_| AppError::internal("密钥包加密初始化失败。"))?;
    let nonce = Nonce::<U12>::try_from(nonce_bytes.as_slice())
        .map_err(|_| AppError::internal("密钥包 nonce 生成失败。"))?;
    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_ref())
        .map_err(|_| AppError::internal("密钥包加密失败。"))?;
    let encrypted = EncryptedPackage {
        version: 1,
        kdf: KDF_NAME.into(),
        iterations: KDF_ITERATIONS,
        salt: BASE64.encode(salt),
        cipher: CIPHER_NAME.into(),
        nonce: BASE64.encode(nonce_bytes),
        ciphertext: BASE64.encode(ciphertext),
    };
    serde_json::to_vec(&encrypted).map_err(|_| AppError::internal("密钥包序列化失败。"))
}

pub fn decrypt_key_package(bytes: &[u8], passphrase: &str) -> Result<Vec<KeyEntry>, AppError> {
    let invalid = || {
        AppError::new(
            "BACKUP_PASSPHRASE_INVALID",
            "密钥包口令不正确或密钥包已损坏。",
        )
    };
    let encrypted: EncryptedPackage = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if encrypted.version != 1
        || encrypted.kdf != KDF_NAME
        || encrypted.cipher != CIPHER_NAME
        || !matches!(encrypted.iterations, LEGACY_KDF_ITERATIONS | KDF_ITERATIONS)
    {
        return Err(invalid());
    }
    let salt = BASE64.decode(encrypted.salt).map_err(|_| invalid())?;
    let nonce_bytes = BASE64.decode(encrypted.nonce).map_err(|_| invalid())?;
    let ciphertext = BASE64.decode(encrypted.ciphertext).map_err(|_| invalid())?;
    if salt.len() != 16 || nonce_bytes.len() != 12 {
        return Err(invalid());
    }
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2_sha256(
        passphrase.as_bytes(),
        &salt,
        encrypted.iterations,
        key.as_mut_slice(),
    );
    let cipher = Aes256Gcm::new_from_slice(key.as_slice()).map_err(|_| invalid())?;
    let nonce = Nonce::<U12>::try_from(nonce_bytes.as_slice()).map_err(|_| invalid())?;
    let plaintext = Zeroizing::new(
        cipher
            .decrypt(&nonce, ciphertext.as_ref())
            .map_err(|_| invalid())?,
    );
    let package: KeyPackage = serde_json::from_slice(&plaintext).map_err(|_| invalid())?;
    if package.version != 1 {
        return Err(invalid());
    }
    Ok(package.entries)
}

/* --------------------------------------------------------------- 凭据收集 */

async fn collect_credentials(
    pool: &SqlitePool,
    store: &dyn SecretStore,
) -> Result<Vec<KeyEntry>, AppError> {
    let mut entries = Vec::new();
    for (key, value) in repo::config::list_by_category(pool, "ai").await? {
        if !key.starts_with("ai.provider.") {
            continue;
        }
        let config: ProviderConfig = serde_json::from_value(value)
            .map_err(|_| AppError::new("DATABASE_ERROR", "Provider 配置损坏。"))?;
        let url = reqwest::Url::parse(&config.base_url)
            .map_err(|_| AppError::validation("Provider Base URL 无效，无法绑定密钥。"))?;
        let origin = origin_of(&url);
        if let Some(secret) = store.get(&config.provider_id, &origin).await? {
            entries.push(KeyEntry {
                provider_id: config.provider_id,
                origin,
                secret,
            });
        }
    }
    Ok(entries)
}

/// 恢复密钥：先读取现有值以便失败回滚；任何写入失败都会尝试恢复原值。
#[cfg(test)]
async fn restore_credentials(
    store: &dyn SecretStore,
    entries: &[KeyEntry],
) -> Result<usize, AppError> {
    let mut previous = BTreeMap::new();
    for entry in entries {
        if let std::collections::btree_map::Entry::Vacant(slot) =
            previous.entry((entry.provider_id.clone(), entry.origin.clone()))
        {
            slot.insert(
                store
                    .get(&entry.provider_id, &entry.origin)
                    .await?
                    .map(Zeroizing::new),
            );
        }
    }
    let mut written = 0usize;
    for entry in entries {
        if let Err(error) = store
            .set(&entry.provider_id, &entry.origin, &entry.secret)
            .await
        {
            let mut rollback_failed = false;
            for touched in entries[..=written].iter().rev() {
                let provider = &touched.provider_id;
                let origin = &touched.origin;
                let value = &previous[&(provider.clone(), origin.clone())];
                let result = match value {
                    Some(secret) => store.set(provider, origin, secret).await,
                    None => store.clear_origin(provider, origin).await,
                };
                if result.is_err() {
                    rollback_failed = true;
                }
            }
            if rollback_failed {
                return Err(AppError::new(
                    "CREDENTIAL_ROLLBACK_FAILED",
                    "密钥恢复失败且旧密钥回滚未完成，请重新授权模型来源。",
                ));
            }
            return Err(error);
        }
        written += 1;
    }
    Ok(written)
}

/* --------------------------------------------------------------- 创建备份 */

struct EntryPlan {
    entry_path: String,
    source: Option<PathBuf>,
    bytes: u64,
    sha256: String,
}

fn plan_from_bytes(path: &str, bytes: u64, sha256: String) -> EntryPlan {
    EntryPlan {
        entry_path: path.to_string(),
        source: None,
        bytes,
        sha256,
    }
}

fn plan_from_file(path: &str, source: PathBuf) -> Result<EntryPlan, AppError> {
    let (bytes, sha256) = hash_file(&source)?;
    Ok(EntryPlan {
        entry_path: path.to_string(),
        source: Some(source),
        bytes,
        sha256,
    })
}

pub(crate) async fn snapshot_database(
    pool: &SqlitePool,
    destination: &Path,
) -> Result<(), AppError> {
    let destination = destination
        .to_str()
        .ok_or_else(|| AppError::validation("备份暂存路径无效。"))?;
    sqlx::query("VACUUM INTO ?1")
        .bind(destination)
        .execute(pool)
        .await
        .map_err(crate::db::map_sqlx)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn create_backup(
    pool: &SqlitePool,
    database_path: &Path,
    library_dir: &Path,
    reports_dir: &Path,
    dest: &Path,
    options: &BackupOptions,
    store: Option<&dyn SecretStore>,
) -> Result<BackupSummary, AppError> {
    if !dest.is_absolute() {
        return Err(AppError::validation("备份目标必须是绝对路径。"));
    }
    ordinary_path(dest)?;
    if dest.exists() {
        return Err(AppError::new(
            "BACKUP_TARGET_EXISTS",
            "备份目标已存在，请选择新的文件名。",
        ));
    }
    let parent = dest
        .parent()
        .ok_or_else(|| AppError::validation("备份目标路径无效。"))?;
    fs::create_dir_all(parent)?;
    let work = parent.join(format!(".mjb-backup-work-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&work)?;
    let result = create_backup_inner(
        pool,
        database_path,
        library_dir,
        reports_dir,
        dest,
        options,
        store,
        &work,
    )
    .await;
    let _ = fs::remove_dir_all(&work);
    result
}

#[allow(clippy::too_many_arguments)]
async fn create_backup_inner(
    pool: &SqlitePool,
    database_path: &Path,
    library_dir: &Path,
    reports_dir: &Path,
    dest: &Path,
    options: &BackupOptions,
    store: Option<&dyn SecretStore>,
    work: &Path,
) -> Result<BackupSummary, AppError> {
    let database_file = database_path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| crate::db::DEFAULT_DATABASE_FILE.to_string());
    safe_file_name(&database_file, ".db")?;

    let snapshot = work.join("snapshot.db");
    ordinary_path(reports_dir)?;
    repo::report::recover(pool, reports_dir).await?;
    snapshot_database(pool, &snapshot).await?;
    let snapshot_pool = open_readonly(&snapshot).await?;
    let snapshot_data = async {
        let counts = verify_database_pool(&snapshot_pool, None, None).await?;
        let version = sqlx::query_scalar::<_, i64>("SELECT MAX(version) FROM _sqlx_migrations")
            .fetch_one(&snapshot_pool)
            .await
            .map_err(crate::db::map_sqlx)?;
        let report_rows = report_references(&snapshot_pool).await?;
        let asset_rows = asset_references(&snapshot_pool).await?;
        let key_entries = if options.include_credentials {
            let store = store.ok_or_else(|| {
                AppError::new("SECURE_STORAGE_UNAVAILABLE", "系统凭证存储不可用。")
            })?;
            collect_credentials(&snapshot_pool, store).await?
        } else {
            Vec::new()
        };
        Ok::<_, AppError>((counts, version, report_rows, asset_rows, key_entries))
    }
    .await;
    snapshot_pool.close().await;
    let (counts, schema_version, report_rows, asset_rows, key_entries) = snapshot_data?;

    // Report writers also reserve the SQLite write lock before publishing Markdown.
    let mut source_lease = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(crate::db::map_sqlx)?;
    if report_references(&mut *source_lease).await? != report_rows {
        return Err(AppError::new(
            "BACKUP_SOURCE_CHANGED",
            "备份期间报告已变化，请重试。",
        ));
    }
    let mut plans: Vec<EntryPlan> = Vec::new();
    plans.push(plan_from_file(
        &format!("database/{database_file}"),
        snapshot.clone(),
    )?);

    let mut reports = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for (id, name, _) in report_rows {
        safe_file_name(&name, ".md")?;
        let entry_path = format!("reports/{name}");
        if !seen.insert(entry_path.clone()) {
            return Err(AppError::database("报告文件名重复，无法生成可恢复备份。"));
        }
        let source = reports_dir.join(&name);
        let file = plan_from_file(&entry_path, source)?;
        reports.push(BackupReport {
            document_id: id,
            file: BackupFile {
                path: entry_path,
                sha256: file.sha256.clone(),
                bytes: file.bytes,
            },
        });
        plans.push(file);
    }

    let mut assets = Vec::new();
    for (relative, expected_sha, expected_bytes) in asset_rows {
        let clean = safe_relative(&relative)?;
        let source = library_dir.join(&clean);
        let entry_path = format!("library/{}", clean.to_string_lossy().replace('\\', "/"));
        let file = plan_from_file(&entry_path, source)?;
        if file.sha256 != expected_sha || i64::try_from(file.bytes).ok() != Some(expected_bytes) {
            return Err(AppError::new(
                "BACKUP_ASSET_MISMATCH",
                "资料库资产与数据库记录不一致。",
            ));
        }
        assets.push(BackupAsset {
            relative_path: relative,
            file: BackupFile {
                path: entry_path,
                sha256: file.sha256.clone(),
                bytes: file.bytes,
            },
        });
        plans.push(file);
    }

    let mut workspace = None;
    if let Some(preferences) = &options.preferences_path
        && preferences.is_file()
    {
        let entry_path = "workspace/preferences.json".to_string();
        let file = plan_from_file(&entry_path, preferences.clone())?;
        if file.bytes > 10 * 1024 * 1024 {
            return Err(AppError::validation("偏好文件过大，未纳入备份。"));
        }
        workspace = Some(BackupFile {
            path: entry_path,
            sha256: file.sha256.clone(),
            bytes: file.bytes,
        });
        plans.push(file);
    }

    let mut credentials = CredentialsManifest {
        included: false,
        scheme: None,
        entries: 0,
        file: None,
        sha256: None,
    };
    if options.include_credentials {
        let passphrase = options
            .passphrase
            .as_deref()
            .ok_or_else(|| AppError::validation("包含密钥的备份必须设置口令。"))?;
        if !key_entries.is_empty() {
            let encrypted = encrypt_key_package(&key_entries, passphrase)?;
            let entry_path = "credentials/key-package.json".to_string();
            let sha = sha256_hex(&encrypted);
            credentials = CredentialsManifest {
                included: true,
                scheme: Some(format!("{KDF_NAME}+{CIPHER_NAME}")),
                entries: key_entries.len() as i64,
                file: Some(entry_path.clone()),
                sha256: Some(sha.clone()),
            };
            plans.push(plan_from_bytes(&entry_path, encrypted.len() as u64, sha));
            // 只有密钥包写入临时文件后才能进入统一流式写入。
            let package_path = work.join("key-package.json");
            crate::durability::create_synced(&package_path, &encrypted)?;
            if let Some(last) = plans.last_mut() {
                last.source = Some(package_path);
            }
        }
    }

    let mut entries = Vec::with_capacity(plans.len());
    let mut offset: u64 = 0;
    for plan in &plans {
        entries.push(BackupEntry {
            path: plan.entry_path.clone(),
            offset,
            length: plan.bytes,
            sha256: plan.sha256.clone(),
        });
        offset = offset
            .checked_add(plan.bytes)
            .ok_or_else(|| AppError::internal("备份尺寸溢出。"))?;
    }
    let manifest = BackupManifest {
        format: BACKUP_FORMAT.into(),
        format_version: BACKUP_FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").into(),
        created_at: crate::db::now_iso(),
        schema_version,
        library: BackupLibrary {
            database_file: database_file.clone(),
        },
        database: BackupFile {
            path: format!("database/{database_file}"),
            sha256: entries[0].sha256.clone(),
            bytes: entries[0].length,
        },
        reports,
        assets,
        workspace,
        credentials,
        counts: counts.clone(),
        entries,
    };
    validate_manifest(&manifest, offset)?;
    let header =
        serde_json::to_vec(&manifest).map_err(|_| AppError::internal("备份清单序列化失败。"))?;
    if header.len() as u64 > HEADER_LIMIT {
        return Err(AppError::internal("备份清单过大。"));
    }

    let temp = work.join("backup.tmp");
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(MAGIC)?;
        file.write_all(&(header.len() as u32).to_le_bytes())?;
        file.write_all(&header)?;
        for plan in &plans {
            let source = plan
                .source
                .as_ref()
                .ok_or_else(|| AppError::internal("备份文件源缺失。"))?;
            ordinary_path(source)?;
            let mut input = File::open(source)?;
            transfer_entry(&mut input, &mut file, plan.bytes, &plan.sha256)?;
            if input.read(&mut [0u8; 1])? != 0 {
                return Err(AppError::new(
                    "BACKUP_SOURCE_CHANGED",
                    "备份期间源文件已变化，请重试。",
                ));
            }
        }
        file.sync_all()?;
    }
    source_lease.commit().await.map_err(crate::db::map_sqlx)?;
    crate::durability::rename(&temp, dest, false)?;
    let (bytes, sha256) = hash_file(dest)?;
    Ok(BackupSummary {
        manifest_sha256: sha256_hex(&header),
        path: dest.to_string_lossy().to_string(),
        bytes,
        sha256,
        schema_version,
        report_count: manifest.reports.len() as i64,
        asset_count: manifest.assets.len() as i64,
        credentials_included: manifest.credentials.included,
        workspace_included: manifest.workspace.is_some(),
        counts,
    })
}

async fn report_references<'a>(
    executor: impl sqlx::Executor<'a, Database = sqlx::Sqlite>,
) -> Result<Vec<(String, String, String)>, AppError> {
    sqlx::query_as(
        "SELECT id, file_name, revision FROM report_document WHERE owner_id = 'local_owner' ORDER BY id",
    )
    .fetch_all(executor)
    .await
    .map_err(crate::db::map_sqlx)
}

async fn asset_references(pool: &SqlitePool) -> Result<Vec<(String, String, i64)>, AppError> {
    sqlx::query_as("SELECT relative_path, sha256, bytes FROM asset WHERE owner_id = 'local_owner' ORDER BY relative_path, sha256, bytes")
        .fetch_all(pool).await.map_err(crate::db::map_sqlx)
}

/* --------------------------------------------------------------- 读取容器 */

fn read_header(file: &mut File) -> Result<(BackupManifest, u64, String), AppError> {
    let size = file.metadata()?.len();
    let mut magic = [0u8; 13];
    file.read_exact(&mut magic)
        .map_err(|_| AppError::new("BACKUP_INVALID", "备份文件格式无效。"))?;
    if &magic != MAGIC {
        return Err(AppError::new("BACKUP_INVALID", "备份文件格式无效。"));
    }
    let mut length = [0u8; 4];
    file.read_exact(&mut length)
        .map_err(|_| AppError::new("BACKUP_INVALID", "备份文件格式无效。"))?;
    let length = u32::from_le_bytes(length) as u64;
    if length == 0 || length > HEADER_LIMIT {
        return Err(AppError::new("BACKUP_INVALID", "备份清单长度无效。"));
    }
    let mut header = vec![0u8; length as usize];
    file.read_exact(&mut header)
        .map_err(|_| AppError::new("BACKUP_INVALID", "备份清单不完整。"))?;
    let manifest: BackupManifest = serde_json::from_slice(&header)
        .map_err(|_| AppError::new("BACKUP_INVALID", "备份清单无法解析。"))?;
    let payload_start = 13 + 4 + length;
    if size < payload_start {
        return Err(AppError::new("BACKUP_INVALID", "备份文件不完整。"));
    }
    Ok((manifest, payload_start, sha256_hex(&header)))
}

fn validate_manifest(manifest: &BackupManifest, payload_len: u64) -> Result<(), AppError> {
    if manifest.format != BACKUP_FORMAT || manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(AppError::new(
            "BACKUP_UNSUPPORTED_VERSION",
            "备份格式版本不受支持。",
        ));
    }
    if manifest.schema_version < 1 || manifest.schema_version > crate::db::APP_SCHEMA_VERSION {
        return Err(AppError::new(
            "DB_NEWER_THAN_APP",
            "备份由更高版本的面经宝创建，请升级应用后再恢复。",
        )
        .with_details(json!({
            "databaseVersion": manifest.schema_version,
            "appVersion": crate::db::APP_SCHEMA_VERSION
        })));
    }
    safe_file_name(&manifest.library.database_file, ".db")?;
    if manifest.database.path != format!("database/{}", manifest.library.database_file) {
        return Err(AppError::new(
            "BACKUP_MANIFEST_MISMATCH",
            "备份数据库路径不一致。",
        ));
    }
    if manifest.entries.is_empty() || manifest.entries.len() > MAX_ENTRIES {
        return Err(AppError::new("BACKUP_INVALID", "备份条目数量无效。"));
    }
    let mut paths = std::collections::BTreeSet::new();
    let mut offset = 0u64;
    for entry in &manifest.entries {
        safe_relative(&entry.path)?;
        if !paths.insert(entry.path.clone()) {
            return Err(AppError::new("BACKUP_INVALID", "备份条目路径重复。"));
        }
        if entry.offset != offset {
            return Err(AppError::new("BACKUP_INVALID", "备份条目偏移不一致。"));
        }
        if entry.sha256.len() != 64 || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(AppError::new("BACKUP_INVALID", "备份条目哈希无效。"));
        }
        offset = offset
            .checked_add(entry.length)
            .ok_or_else(|| AppError::new("BACKUP_INVALID", "备份尺寸溢出。"))?;
    }
    if offset != payload_len {
        return Err(AppError::new(
            "BACKUP_INVALID",
            "备份数据长度与清单不一致。",
        ));
    }
    if manifest.database.sha256 != manifest.entries[0].sha256
        || manifest.database.bytes != manifest.entries[0].length
        || manifest.entries[0].path != manifest.database.path
    {
        return Err(AppError::new(
            "BACKUP_MANIFEST_MISMATCH",
            "备份数据库条目不一致。",
        ));
    }
    let by_path: BTreeMap<_, _> = manifest
        .entries
        .iter()
        .map(|entry| (entry.path.as_str(), entry))
        .collect();
    let mut used = std::collections::BTreeSet::new();
    let invalid = || AppError::new("BACKUP_MANIFEST_MISMATCH", "备份条目与清单不一致。");
    let mut claim = |path: &str, sha: &str, len: Option<u64>, output: &str| {
        let entry = by_path.get(path).ok_or_else(invalid)?;
        if entry.sha256 != sha
            || len.is_some_and(|len| len != entry.length)
            || !used.insert(output.to_lowercase())
        {
            return Err(invalid());
        }
        Ok(entry.length)
    };
    claim(
        &manifest.database.path,
        &manifest.database.sha256,
        Some(manifest.database.bytes),
        &manifest.library.database_file,
    )?;
    let mut report_ids = std::collections::BTreeSet::new();
    for report in &manifest.reports {
        let name = report
            .file
            .path
            .strip_prefix("reports/")
            .ok_or_else(invalid)?;
        safe_file_name(name, ".md")?;
        if !report_ids.insert(&report.document_id) {
            return Err(invalid());
        }
        claim(
            &report.file.path,
            &report.file.sha256,
            Some(report.file.bytes),
            &report.file.path,
        )?;
    }
    for asset in &manifest.assets {
        let relative = &asset.relative_path;
        safe_relative(relative)?;
        let root = relative
            .split('/')
            .next()
            .unwrap_or_default()
            .to_lowercase();
        if matches!(
            root.as_str(),
            "reports" | "library.json" | "workspace" | "credentials"
        ) || root == manifest.library.database_file.to_lowercase()
            || root.starts_with(&format!(
                "{}-",
                manifest.library.database_file.to_lowercase()
            ))
            || root.starts_with('.')
            || asset.file.path != format!("library/{relative}")
        {
            return Err(invalid());
        }
        claim(
            &asset.file.path,
            &asset.file.sha256,
            Some(asset.file.bytes),
            relative,
        )?;
    }
    if let Some(workspace) = &manifest.workspace {
        if workspace.path != "workspace/preferences.json" || workspace.bytes > METADATA_ENTRY_LIMIT
        {
            return Err(invalid());
        }
        claim(
            &workspace.path,
            &workspace.sha256,
            Some(workspace.bytes),
            &workspace.path,
        )?;
    }
    let credentials = &manifest.credentials;
    if credentials.included {
        let path = "credentials/key-package.json";
        if credentials.file.as_deref() != Some(path)
            || credentials.entries <= 0
            || credentials.scheme.as_deref() != Some(&format!("{KDF_NAME}+{CIPHER_NAME}"))
            || claim(
                path,
                credentials.sha256.as_deref().ok_or_else(invalid)?,
                None,
                path,
            )? > METADATA_ENTRY_LIMIT
        {
            return Err(invalid());
        }
    } else if credentials.file.is_some()
        || credentials.sha256.is_some()
        || credentials.scheme.is_some()
        || credentials.entries != 0
    {
        return Err(invalid());
    }
    if used.len() != manifest.entries.len() {
        return Err(invalid());
    }
    Ok(())
}

fn transfer_entry(
    reader: &mut impl Read,
    writer: &mut impl Write,
    mut remaining: u64,
    expected_digest: &str,
) -> Result<(), AppError> {
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    while remaining > 0 {
        let chunk = remaining.min(buffer.len() as u64) as usize;
        reader.read_exact(&mut buffer[..chunk])?;
        hasher.update(&buffer[..chunk]);
        writer.write_all(&buffer[..chunk])?;
        remaining -= chunk as u64;
    }
    if hex::encode(hasher.finalize()) != expected_digest {
        return Err(AppError::new(
            "BACKUP_HASH_MISMATCH",
            "备份条目校验失败，文件可能已损坏。",
        ));
    }
    Ok(())
}

fn extract_entry(
    backup: &mut File,
    payload_start: u64,
    entry: &BackupEntry,
    work_dir: &Path,
) -> Result<(), AppError> {
    let relative = entry
        .path
        .strip_prefix("database/")
        .or_else(|| entry.path.strip_prefix("library/"))
        .unwrap_or(&entry.path);
    let destination = work_dir.join(safe_relative(relative)?);
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)?;
    }
    backup.seek(SeekFrom::Start(payload_start + entry.offset))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    transfer_entry(backup, &mut file, entry.length, &entry.sha256)?;
    file.sync_all()?;
    Ok(())
}

pub fn preview_backup(path: &Path) -> Result<BackupPreview, AppError> {
    ordinary_path(path)?;
    let mut file = File::open(path)?;
    let (manifest, payload_start, manifest_sha256) = read_header(&mut file)?;
    validate_manifest(
        &manifest,
        file.metadata()?.len().saturating_sub(payload_start),
    )?;
    Ok(BackupPreview {
        manifest_sha256,
        format_version: manifest.format_version,
        app_version: manifest.app_version,
        created_at: manifest.created_at,
        schema_version: manifest.schema_version,
        database_bytes: manifest.database.bytes,
        report_count: manifest.reports.len() as i64,
        asset_count: manifest.assets.len() as i64,
        credentials_included: manifest.credentials.included,
        workspace_included: manifest.workspace.is_some(),
        counts: manifest.counts,
        structure_valid: true,
    })
}

pub async fn prepare_restore(
    backup: &Path,
    work_parent: &Path,
    options: &RestoreOptions,
) -> Result<PreparedRestore, AppError> {
    ordinary_path(backup)?;
    ordinary_path(work_parent)?;
    let mut file = File::open(backup)?;
    let (manifest, payload_start, manifest_sha256) = read_header(&mut file)?;
    validate_manifest(
        &manifest,
        file.metadata()?.len().saturating_sub(payload_start),
    )?;
    // Each entry's content is verified against this same manifest during extraction.
    if options
        .expected_manifest
        .as_ref()
        .is_some_and(|expected| expected != &manifest_sha256)
    {
        return Err(AppError::conflict(
            "备份在预览后发生变化，请重新预览并确认。",
        ));
    }
    fs::create_dir_all(work_parent)?;
    let work_dir = work_parent.join(format!("{WORK_DIR_PREFIX}{}", uuid::Uuid::new_v4()));
    fs::create_dir(&work_dir)?;
    let result =
        prepare_restore_inner(&mut file, payload_start, manifest, options, &work_dir).await;
    if result.is_err() {
        let _ = fs::remove_dir_all(&work_dir);
    }
    result
}

async fn prepare_restore_inner(
    backup: &mut File,
    payload_start: u64,
    manifest: BackupManifest,
    options: &RestoreOptions,
    work_dir: &Path,
) -> Result<PreparedRestore, AppError> {
    for entry in &manifest.entries {
        extract_entry(backup, payload_start, entry, work_dir)?;
    }
    let database_path = work_dir.join(&manifest.library.database_file);
    let pool = open_readonly(&database_path).await?;
    let checked = async {
        let counts =
            verify_database_pool(&pool, Some(manifest.schema_version), Some(&manifest.counts))
                .await?;
        let expected_reports: BTreeMap<_, _> = report_references(&pool)
            .await?
            .into_iter()
            .map(|(id, name, _)| (id, format!("reports/{name}")))
            .collect();
        let actual_reports = manifest
            .reports
            .iter()
            .map(|r| (r.document_id.clone(), r.file.path.clone()))
            .collect();
        let expected_assets = asset_references(&pool).await?;
        let mut actual_assets: Vec<_> = manifest
            .assets
            .iter()
            .map(|a| {
                (
                    a.relative_path.clone(),
                    a.file.sha256.clone(),
                    i64::try_from(a.file.bytes).unwrap_or(-1),
                )
            })
            .collect();
        actual_assets.sort();
        if expected_reports != actual_reports || expected_assets != actual_assets {
            return Err(AppError::new(
                "BACKUP_MANIFEST_MISMATCH",
                "报告或资产清单与数据库引用不一致。",
            ));
        }
        Ok(counts)
    }
    .await;
    pool.close().await;
    let counts = checked?;
    let workspace_preferences = if manifest.workspace.is_some() {
        let bytes = fs::read(work_dir.join("workspace/preferences.json"))?;
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AppError::new("BACKUP_INVALID", "备份中的偏好文件无法解析。"))?;
        if !value.is_object() {
            return Err(AppError::new("BACKUP_INVALID", "备份中的偏好文件无效。"));
        }
        Some(bytes)
    } else {
        None
    };
    let credentials = if manifest.credentials.included && options.restore_credentials {
        let passphrase = options
            .passphrase
            .as_deref()
            .ok_or_else(|| AppError::validation("恢复密钥包需要提供口令。"))?;
        let bytes = fs::read(work_dir.join("credentials/key-package.json"))?;
        let entries = decrypt_key_package(&bytes, passphrase)?;
        if entries.len() as i64 != manifest.credentials.entries {
            return Err(AppError::new(
                "BACKUP_MANIFEST_MISMATCH",
                "密钥包条目数与清单不一致。",
            ));
        }
        validate_credential_entries(&database_path, &entries).await?;
        Some(entries)
    } else {
        None
    };
    if manifest.credentials.included {
        fs::remove_dir_all(work_dir.join("credentials"))?;
    }
    if manifest.workspace.is_some() {
        fs::remove_dir_all(work_dir.join("workspace"))?;
    }
    crate::db::write_library_pointer(work_dir, &manifest.library.database_file)?;
    Ok(PreparedRestore {
        manifest,
        work_dir: work_dir.to_path_buf(),
        database_path,
        counts,
        credentials,
        workspace_preferences,
    })
}

async fn validate_credential_entries(
    database_path: &Path,
    entries: &[KeyEntry],
) -> Result<(), AppError> {
    let pool = open_readonly(database_path).await?;
    let result = async {
        let mut seen = std::collections::BTreeSet::new();
        for entry in entries {
            let allowed = entry
                .provider_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
            let key = format!("ai.provider.{}", entry.provider_id);
            let raw: Option<String> =
                sqlx::query_scalar("SELECT value FROM app_config WHERE key = ?1")
                    .bind(&key)
                    .fetch_optional(&pool)
                    .await
                    .map_err(crate::db::map_sqlx)?;
            let Some(raw) = raw else {
                return Err(AppError::new(
                    "BACKUP_MANIFEST_MISMATCH",
                    "密钥包中的 Provider 不在备份资料库中。",
                ));
            };
            let config: ProviderConfig = serde_json::from_str(&raw)
                .map_err(|_| AppError::new("DATABASE_ERROR", "Provider 配置损坏。"))?;
            let url = reqwest::Url::parse(&config.base_url)
                .map_err(|_| AppError::validation("Provider Base URL 无效。"))?;
            if !allowed
                || config.provider_id != entry.provider_id
                || origin_of(&url) != entry.origin
                || entry.secret.is_empty()
                || !seen.insert(&entry.provider_id)
            {
                return Err(AppError::new(
                    "BACKUP_MANIFEST_MISMATCH",
                    "密钥包与备份中的 Provider 配置不匹配。",
                ));
            }
        }
        Ok(())
    }
    .await;
    pool.close().await;
    result
}

/// 恢复备份中的工作区偏好：只在新环境（目标偏好不存在）写入；更高版本会话不覆盖。
pub fn restore_workspace_preferences(bytes: &[u8], path: &Path) -> Result<bool, AppError> {
    ordinary_path(path)?;
    if path.try_exists()? {
        return Ok(false);
    }
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| AppError::new("BACKUP_INVALID", "备份中的偏好文件无法解析。"))?;
    if value
        .get("workspaceSession")
        .and_then(|session| session.get("version"))
        .and_then(Value::as_i64)
        .is_some_and(|version| version > 1)
    {
        return Ok(false);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temporary = path.with_file_name(format!(".workspace-restore-{}", uuid::Uuid::new_v4()));
    let publish = crate::durability::create_synced(&temporary, bytes)
        .and_then(|()| crate::durability::rename(&temporary, path, false));
    if publish.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    publish?;
    Ok(true)
}

/* --------------------------------------------------------------- 应用恢复 */

fn intent_path(target: &Path) -> Result<PathBuf, AppError> {
    let parent = target
        .parent()
        .ok_or_else(|| AppError::validation("恢复目标路径无效。"))?;
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::validation("恢复目标目录名无效。"))?;
    Ok(parent.join(format!(".{name}{INTENT_SUFFIX}")))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreIntent {
    version: u32,
    target: String,
    work: String,
    pre: Option<String>,
    stage: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_operation: Option<uuid::Uuid>,
}

fn write_intent(path: &Path, intent: &RestoreIntent) -> Result<(), AppError> {
    let raw = serde_json::to_vec(intent).map_err(|_| AppError::internal("恢复意图序列化失败。"))?;
    crate::durability::atomic_write(path, &raw)
        .map_err(|error| restore_step("write_intent", error))?;
    Ok(())
}

fn restore_step(step: &str, error: std::io::Error) -> AppError {
    AppError::platform(format!("本地文件操作失败：{} [{step}]", error.kind()))
        .with_details(json!({"step": step}))
}

/// Windows 上目录/文件句柄可能被索引、杀毒或浏览器短暂持有；有限重试避免误报失败。
fn rename_with_retry(from: &Path, to: &Path, replace: bool, attempts: u32) -> std::io::Result<()> {
    let mut last = None;
    for attempt in 0..attempts {
        match crate::durability::rename(from, to, replace) {
            Ok(()) => return Ok(()),
            Err(error) => {
                last = Some(error);
                if attempt + 1 < attempts {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("rename failed")))
}

pub(crate) fn ordinary_path(path: &Path) -> Result<(), AppError> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => {
                #[cfg(windows)]
                let redirected = {
                    use std::os::windows::fs::MetadataExt;
                    metadata.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let redirected = metadata.file_type().is_symlink();
                #[cfg(target_os = "macos")]
                if redirected
                    && matches!(ancestor.to_str(), Some("/tmp" | "/var"))
                    && ancestor.canonicalize()?
                        == Path::new("/private").join(ancestor.file_name().unwrap_or_default())
                {
                    // Standard macOS temporary roots only, never descendant aliases.
                    continue;
                }
                if redirected {
                    return Err(AppError::validation(
                        "备份与恢复路径不得经过链接或重解析点。",
                    ));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn apply_prepared(
    prepared: PreparedRestore,
    target: &Path,
    allow_replace: bool,
) -> Result<AppliedRestore, AppError> {
    apply_prepared_with_credentials(&prepared, target, allow_replace, None)
}

pub(crate) fn apply_prepared_with_credentials(
    prepared: &PreparedRestore,
    target: &Path,
    allow_replace: bool,
    credential_operation: Option<uuid::Uuid>,
) -> Result<AppliedRestore, AppError> {
    if prepared.credentials.is_some() != credential_operation.is_some() {
        let _ = fs::remove_dir_all(&prepared.work_dir);
        return Err(AppError::conflict("恢复凭据需要同一笔持久化恢复事务。"));
    }
    let result = apply_prepared_inner(prepared, target, allow_replace, credential_operation);
    if result.is_err() && intent_path(target).is_ok_and(|intent| !intent.exists()) {
        let _ = fs::remove_dir_all(&prepared.work_dir);
    }
    result
}

fn apply_prepared_inner(
    prepared: &PreparedRestore,
    target: &Path,
    allow_replace: bool,
    credential_operation: Option<uuid::Uuid>,
) -> Result<AppliedRestore, AppError> {
    if !target.is_absolute() {
        return Err(AppError::validation("恢复目标必须是绝对路径。"));
    }
    ordinary_path(target)?;
    let intent = intent_path(target)?;
    if intent.try_exists()? {
        return Err(AppError::conflict("上一次恢复尚未收口。"));
    }
    let mut pre = None;
    if target.try_exists()? {
        if !target.is_dir() {
            return Err(AppError::validation("恢复目标必须是普通目录。"));
        }
        if fs::read_dir(target)?.next().transpose()?.is_some() && !allow_replace {
            return Err(AppError::new(
                "BACKUP_TARGET_NOT_EMPTY",
                "恢复目标目录已存在数据，确认替换后才能继续。",
            ));
        }
        pre = Some(target.with_file_name(format!(
            ".{}.pre-restore-{}",
            target.file_name().and_then(|name| name.to_str()).ok_or_else(|| {
                AppError::validation("恢复目标目录名无效。")
            })?,
            uuid::Uuid::new_v4()
        )));
    }

    let record = RestoreIntent {
        version: if credential_operation.is_some() { 2 } else { 1 },
        target: target.to_string_lossy().into_owned(),
        work: prepared.work_dir.to_string_lossy().into_owned(),
        pre: pre.as_ref().map(|path| path.to_string_lossy().into_owned()),
        stage: "prepared".into(),
        credential_operation,
    };
    write_intent(&intent, &record)?;
    #[cfg(test)]
    crate::test_checkpoint("backup-restore-intent-created");
    let publish = (|| -> Result<(), AppError> {
        #[cfg(test)]
        crate::test_checkpoint("backup-restore-before-old-move");
        if let Some(pre) = &pre {
            rename_with_retry(target, pre, false, 10)
                .map_err(|error| restore_step("rename_target", error))?;
        }
        #[cfg(test)]
        crate::test_checkpoint("backup-restore-old-moved");
        #[cfg(test)]
        crate::test_checkpoint("backup-restore-before-new-move");
        rename_with_retry(&prepared.work_dir, target, false, 10)
            .map_err(|error| restore_step("rename_work", error))?;
        #[cfg(test)]
        crate::test_checkpoint("backup-restore-new-moved");
        Ok(())
    })();
    if let Err(error) = publish {
        if credential_operation.is_none() {
            recover_interrupted_restore(target)?;
        }
        return Err(error);
    }
    Ok(AppliedRestore {
        target_dir: target.to_path_buf(),
        pre_restore_dir: pre,
        database_file: prepared.manifest.library.database_file.clone(),
        schema_version: prepared.manifest.schema_version,
        counts: prepared.counts.clone(),
        report_count: prepared.manifest.reports.len() as i64,
        workspace_preferences: prepared.workspace_preferences.clone(),
    })
}

pub(crate) fn commit_restore(applied: &AppliedRestore) -> Result<(), AppError> {
    let path = intent_path(&applied.target_dir)?;
    let mut record: RestoreIntent = serde_json::from_slice(&fs::read(&path)?)
        .map_err(|_| AppError::internal("无法读取恢复提交记录。"))?;
    if record.credential_operation.is_some() {
        return Err(AppError::conflict("凭据恢复尚未提交。"));
    }
    record.stage = "swapped".into();
    write_intent(&path, &record)?;
    let _ = fs::remove_file(path);
    Ok(())
}

pub fn rollback_restore(applied: &AppliedRestore) -> Result<(), AppError> {
    recover_interrupted_restore(&applied.target_dir).map(|_| ())
}

/// Recover only the target whose process lock is held by the caller.
pub(crate) fn recover_interrupted_restore(target: &Path) -> Result<bool, AppError> {
    recover_restore(target, None)
}

pub(crate) fn has_restore_intent(target: &Path) -> Result<bool, AppError> {
    let path = intent_path(target)?;
    ordinary_path(&path)?;
    Ok(path.try_exists()?)
}

pub(crate) fn resolve_credential_restore(
    target: &Path,
    operation: uuid::Uuid,
    committed: bool,
) -> Result<bool, AppError> {
    recover_restore(target, Some((operation, committed)))
}

fn recover_restore(
    target: &Path,
    credentials: Option<(uuid::Uuid, bool)>,
) -> Result<bool, AppError> {
    let intent_path = intent_path(target)?;
    ordinary_path(&intent_path)?;
    let raw = match fs::read(&intent_path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let invalid = || {
        AppError::new(
            "RESTORE_INTENT_INVALID",
            "恢复记录无效，已保留资料库和恢复现场。",
        )
    };
    let intent: RestoreIntent = serde_json::from_slice(&raw).map_err(|_| invalid())?;
    let parent = target.parent().ok_or_else(invalid)?;
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(invalid)?;
    let valid_sibling = |path: &Path, prefix: &str| {
        path.parent() == Some(parent)
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix(prefix))
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
    };
    let work = PathBuf::from(&intent.work);
    let pre = intent.pre.as_deref().map(Path::new);
    let committed = match (intent.version, intent.credential_operation, credentials) {
        (1, None, None) => intent.stage == "swapped",
        (2, Some(found), Some((expected, committed))) if found == expected => committed,
        (2, Some(_), None) => {
            return Err(AppError::new(
                "CREDENTIAL_RESTORE_PENDING",
                "请通过面经宝桌面程序完成上次含凭据的恢复。",
            ));
        }
        _ => return Err(invalid()),
    };
    if (intent.version == 2 && intent.stage != "prepared")
        || Path::new(&intent.target) != target
        || !matches!(intent.stage.as_str(), "prepared" | "backedUp" | "swapped")
        || !valid_sibling(&work, WORK_DIR_PREFIX)
        || pre.is_some_and(|path| !valid_sibling(path, &format!(".{name}.pre-restore-")))
    {
        return Err(invalid());
    }
    for path in [Some(target), Some(work.as_path()), pre]
        .into_iter()
        .flatten()
    {
        ordinary_path(path)?;
        if path.try_exists()? && !path.is_dir() {
            return Err(invalid());
        }
    }
    if committed {
        if !target.is_dir() {
            return Err(invalid());
        }
    } else if let Some(pre) = pre {
        if pre.is_dir() {
            if target.try_exists()? {
                let failed = target
                    .with_file_name(format!(".{name}.failed-restore-{}", uuid::Uuid::new_v4()));
                rename_with_retry(target, &failed, false, 10)
                    .map_err(|error| restore_step("quarantine_uncommitted", error))?;
            }
            rename_with_retry(pre, target, false, 10)
                .map_err(|error| restore_step("reinstate_original", error))?;
        } else if !target.is_dir() {
            return Err(invalid());
        }
    } else if target.is_dir() && !work.try_exists()? {
        let failed =
            target.with_file_name(format!(".{name}.failed-restore-{}", uuid::Uuid::new_v4()));
        rename_with_retry(target, &failed, false, 10)
            .map_err(|error| restore_step("quarantine_uncommitted", error))?;
    }
    if work.try_exists()? {
        fs::remove_dir_all(&work)?;
    }
    crate::durability::retire_file(&intent_path)?;
    Ok(true)
}

/* ------------------------------------------------------------------- 测试 */

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::db::repo::report::NewReport;
    use crate::providers::secrets::MemorySecretStore;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mjb-backup-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn seeded_library(root: &Path) -> Database {
        let db = Database::open(&root.join("mianjingbao-v3.db"))
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO resume(id, owner_id, title, content, is_default, created_at, updated_at)
             VALUES ('resume-1','local_owner','测试简历','内容',0,'2026-01-01T00:00:00.000+00:00','2026-01-01T00:00:00.000+00:00')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        repo::report::upsert_generated(
            db.pool(),
            &root.join("reports"),
            NewReport {
                kind: "analysis".into(),
                source_id: "analysis-1".into(),
                title: "分析报告".into(),
                markdown: "# 分析报告\n\n正文".into(),
                source_route: "/object/analysis/analysis-1".into(),
                related_links: json!([]),
                generated_revision: "test@1".into(),
            },
        )
        .await
        .unwrap();
        db
    }

    #[test]
    fn pbkdf2_matches_standard_sha256_vector() {
        let mut key = [0u8; 32];
        pbkdf2_sha256(b"password", b"salt", 2, &mut key);
        assert_eq!(
            hex::encode(key),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );
    }

    #[test]
    fn key_package_roundtrip_and_wrong_passphrase_rejected() {
        let entries = vec![KeyEntry {
            provider_id: "openai-compatible".into(),
            origin: "https://api.example.com".into(),
            secret: "sk-synthetic".into(),
        }];
        let encrypted = encrypt_key_package(&entries, "correct horse").unwrap();
        let decrypted = decrypt_key_package(&encrypted, "correct horse").unwrap();
        assert_eq!(decrypted, entries);
        assert_eq!(
            decrypt_key_package(&encrypted, "wrong horse")
                .unwrap_err()
                .code,
            "BACKUP_PASSPHRASE_INVALID"
        );
        let mut tampered = encrypted.clone();
        let index = tampered.len() - 10;
        tampered[index] ^= 0x01;
        assert!(decrypt_key_package(&tampered, "correct horse").is_err());
    }

    #[tokio::test]
    async fn backup_preview_and_restore_roundtrip() {
        let source = temp_dir("source");
        let reports = source.join("reports");
        let db = seeded_library(&source).await;
        let backup = temp_dir("dest").join("library.mjbbackup");
        let summary = create_backup(
            db.pool(),
            db.path(),
            &source,
            &reports,
            &backup,
            &BackupOptions::default(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(summary.counts.resumes, 1);
        assert_eq!(summary.report_count, 1);
        assert!(backup.is_file());
        let preview = preview_backup(&backup).unwrap();
        assert!(preview.structure_valid);
        assert_eq!(preview.counts.resumes, 1);

        let work_parent = temp_dir("work");
        let target = work_parent.join("library");
        let mut options = RestoreOptions {
            expected_manifest: Some("replaced".into()),
            ..Default::default()
        };
        let stale = prepare_restore(&backup, &work_parent, &options).await;
        assert!(matches!(stale, Err(e) if e.code=="CONFLICT"));
        assert!(!target.exists());
        options.expected_manifest = Some(preview.manifest_sha256);
        let prepared = prepare_restore(&backup, &work_parent, &options)
            .await
            .unwrap();
        assert_eq!(prepared.counts.resumes, 1);
        let applied = apply_prepared(prepared, &target, false).unwrap();
        assert!(target.join("mianjingbao-v3.db").is_file());
        assert!(target.join("reports").is_dir());
        assert!(target.join("library.json").is_file());
        assert!(applied.pre_restore_dir.is_none());
        let restored = Database::open(&target.join("mianjingbao-v3.db"))
            .await
            .unwrap();
        let counts = restored.counts().await.unwrap();
        assert_eq!(counts.resumes, 1);
        assert_eq!(counts.reports, 1);
        restored.close().await;
    }

    #[tokio::test]
    async fn restore_rejects_tampered_payload_and_nonempty_target() {
        let source = temp_dir("tamper-source");
        let reports = source.join("reports");
        let db = seeded_library(&source).await;
        let backup = temp_dir("tamper").join("library.mjbbackup");
        create_backup(
            db.pool(),
            db.path(),
            &source,
            &reports,
            &backup,
            &BackupOptions::default(),
            None,
        )
        .await
        .unwrap();
        let original = fs::read(&backup).unwrap();
        let mut tampered = original.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        fs::write(&backup, &tampered).unwrap();
        let work_parent = temp_dir("tamper-work");
        let error = prepare_restore(&backup, &work_parent, &RestoreOptions::default())
            .await
            .unwrap_err();
        assert_eq!(error.code, "BACKUP_HASH_MISMATCH");
        fs::write(&backup, &original).unwrap();

        let prepared = prepare_restore(&backup, &work_parent, &RestoreOptions::default())
            .await
            .unwrap();
        let target = temp_dir("occupied-target");
        fs::write(target.join("keep.txt"), b"keep").unwrap();
        let error = apply_prepared(prepared, &target, false).unwrap_err();
        assert_eq!(error.code, "BACKUP_TARGET_NOT_EMPTY");
        assert!(target.join("keep.txt").is_file());
    }

    #[tokio::test]
    async fn backup_with_credentials_restores_keys_with_explicit_authorization() {
        let source = temp_dir("cred-source");
        let reports = source.join("reports");
        let db = seeded_library(&source).await;
        let store = MemorySecretStore::new();
        store
            .set(
                "openai-compatible",
                "https://api.example.com",
                "sk-synthetic",
            )
            .await
            .unwrap();
        let config = serde_json::json!({
            "providerId": "openai-compatible",
            "baseUrl": "https://api.example.com/v1",
            "model": "test",
            "networkScope": "cloud",
            "enabled": true,
            "cloudConsent": true
        });
        repo::config::set(db.pool(), "ai.provider.openai-compatible", &config, "ai")
            .await
            .unwrap();
        let backup = temp_dir("cred").join("library.mjbbackup");
        let summary = create_backup(
            db.pool(),
            db.path(),
            &source,
            &reports,
            &backup,
            &BackupOptions {
                include_credentials: true,
                passphrase: Some(Zeroizing::new("correct horse".into())),
                preferences_path: None,
            },
            Some(&store),
        )
        .await
        .unwrap();
        assert!(summary.credentials_included);
        let work_parent = temp_dir("cred-target");
        let target = work_parent.join("library");
        let prepared = prepare_restore(
            &backup,
            &work_parent,
            &RestoreOptions {
                expected_manifest: None,
                passphrase: Some(Zeroizing::new("correct horse".into())),
                restore_credentials: true,
                allow_replace: false,
            },
        )
        .await
        .unwrap();
        let credentials = prepared.credentials.clone().unwrap();
        assert_eq!(
            apply_prepared(prepared, &target, false).unwrap_err().code,
            "CONFLICT"
        );
        assert!(!target.exists());
        let fresh = MemorySecretStore::new();
        assert_eq!(restore_credentials(&fresh, &credentials).await.unwrap(), 1);
        assert_eq!(
            fresh
                .get("openai-compatible", "https://api.example.com")
                .await
                .unwrap()
                .as_deref(),
            Some("sk-synthetic")
        );
    }

    #[tokio::test]
    async fn backup_round_trips_asset_and_refuses_changed_file() {
        let source = temp_dir("asset-source");
        let db = seeded_library(&source).await;
        let source_asset = source.join("assets/sample.txt");
        fs::create_dir(source.join("assets")).unwrap();
        fs::write(&source_asset, b"synthetic asset").unwrap();
        sqlx::query(
            "INSERT INTO asset(id,owner_id,kind,relative_path,sha256,bytes,created_at)
             VALUES ('fixture','local_owner','text','assets/sample.txt',?1,15,'2026-01-01')",
        )
        .bind(sha256_hex(b"synthetic asset"))
        .execute(db.pool())
        .await
        .unwrap();
        let parent = temp_dir("asset-roundtrip");
        let backup = parent.join("assets.mjbbackup");
        let options = BackupOptions::default();
        let reports = source.join("reports");
        let result = create_backup(
            db.pool(),
            db.path(),
            &source,
            &reports,
            &backup,
            &options,
            None,
        )
        .await
        .unwrap();
        assert_eq!(result.asset_count, 1);
        let target = parent.join("restored");
        let prepared = prepare_restore(&backup, &parent, &RestoreOptions::default())
            .await
            .unwrap();
        let applied = apply_prepared(prepared, &target, false).unwrap();
        commit_restore(&applied).unwrap();
        assert_eq!(
            fs::read(target.join("assets/sample.txt")).unwrap(),
            b"synthetic asset"
        );
        fs::write(&source_asset, b"changed asset").unwrap();
        let failed = parent.join("failure.mjbbackup");
        let error = create_backup(
            db.pool(),
            db.path(),
            &source,
            &reports,
            &failed,
            &options,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "BACKUP_ASSET_MISMATCH");
        assert!(!failed.exists());
        db.close().await;
    }

    #[tokio::test]
    async fn credential_restore_rollback_preserves_other_origins() {
        struct FailingStore(MemorySecretStore);
        #[async_trait::async_trait]
        impl SecretStore for FailingStore {
            async fn set(
                &self,
                provider: &str,
                origin: &str,
                secret: &str,
            ) -> Result<(), AppError> {
                if provider == "unavailable" {
                    return Err(AppError::platform("Synthetic vault failure"));
                }
                self.0.set(provider, origin, secret).await
            }
            async fn get(&self, provider: &str, origin: &str) -> Result<Option<String>, AppError> {
                self.0.get(provider, origin).await
            }
            async fn has(&self, provider: &str, origin: &str) -> Result<bool, AppError> {
                self.0.has(provider, origin).await
            }
            async fn clear_provider(&self, provider: &str) -> Result<(), AppError> {
                self.0.clear_provider(provider).await
            }
            async fn clear_origin(&self, provider: &str, origin: &str) -> Result<(), AppError> {
                self.0.clear_origin(provider, origin).await
            }
        }
        let store = FailingStore(MemorySecretStore::new());
        store
            .set("custom", "https://old.example", "synthetic older entry")
            .await
            .unwrap();
        let keys = [
            KeyEntry {
                provider_id: "custom".into(),
                origin: "https://new.example".into(),
                secret: "synthetic input".into(),
            },
            KeyEntry {
                provider_id: "unavailable".into(),
                origin: "https://other.example".into(),
                secret: "synthetic failure".into(),
            },
        ];
        assert!(restore_credentials(&store, &keys).await.is_err());
        assert!(store.has("custom", "https://old.example").await.unwrap());
        assert!(!store.has("custom", "https://new.example").await.unwrap());
    }

    #[test]
    fn manifest_validation_rejects_newer_schema_and_unknown_entries() {
        let mut manifest = BackupManifest {
            format: BACKUP_FORMAT.into(),
            format_version: BACKUP_FORMAT_VERSION,
            app_version: "0.1.0".into(),
            created_at: crate::db::now_iso(),
            schema_version: crate::db::APP_SCHEMA_VERSION,
            library: BackupLibrary {
                database_file: "mianjingbao-v3.db".into(),
            },
            database: BackupFile {
                path: "database/mianjingbao-v3.db".into(),
                sha256: "a".repeat(64),
                bytes: 10,
            },
            reports: Vec::new(),
            assets: Vec::new(),
            workspace: None,
            credentials: CredentialsManifest {
                included: false,
                scheme: None,
                entries: 0,
                file: None,
                sha256: None,
            },
            counts: LibraryCounts::default(),
            entries: vec![BackupEntry {
                path: "database/mianjingbao-v3.db".into(),
                offset: 0,
                length: 10,
                sha256: "a".repeat(64),
            }],
        };
        assert!(validate_manifest(&manifest, 10).is_ok());
        manifest.schema_version = crate::db::APP_SCHEMA_VERSION + 1;
        assert_eq!(
            validate_manifest(&manifest, 10).unwrap_err().code,
            "DB_NEWER_THAN_APP"
        );
        manifest.schema_version = crate::db::APP_SCHEMA_VERSION;
        manifest.entries.push(BackupEntry {
            path: "unknown/file".into(),
            offset: 10,
            length: 5,
            sha256: "b".repeat(64),
        });
        assert_eq!(
            validate_manifest(&manifest, 15).unwrap_err().code,
            "BACKUP_MANIFEST_MISMATCH"
        );
        manifest.entries[1].path = "../escape".into();
        assert_eq!(
            validate_manifest(&manifest, 15).unwrap_err().code,
            "VALIDATION_ERROR"
        );
    }

    #[tokio::test]
    async fn restore_accepts_existing_empty_directory_without_replace_permission() {
        let source = temp_dir("empty-target-source");
        let db = seeded_library(&source).await;
        let parent = temp_dir("existing-empty-target");
        let backup = parent.join("library.mjbbackup");
        create_backup(
            db.pool(),
            db.path(),
            &source,
            &source.join("reports"),
            &backup,
            &BackupOptions::default(),
            None,
        )
        .await
        .unwrap();
        let target = parent.join("empty-library");
        fs::create_dir(&target).unwrap();
        let prepared = prepare_restore(&backup, &parent, &RestoreOptions::default())
            .await
            .unwrap();
        apply_prepared(prepared, &target, false).unwrap();
        assert!(target.join("mianjingbao-v3.db").is_file());
    }

    #[test]
    fn interrupted_backed_up_restore_is_rolled_back() {
        let parent = temp_dir("intent");
        let target = parent.join("library");
        let pre = parent.join(format!(".library.pre-restore-{}", uuid::Uuid::new_v4()));
        let work = parent.join(format!("{WORK_DIR_PREFIX}{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(target.join("reports")).unwrap();
        fs::create_dir_all(&pre).unwrap();
        fs::create_dir_all(&work).unwrap();
        fs::write(pre.join("old.txt"), b"old").unwrap();
        let intent = RestoreIntent {
            version: 1,
            target: target.to_string_lossy().to_string(),
            work: work.to_string_lossy().to_string(),
            pre: Some(pre.to_string_lossy().to_string()),
            stage: "backedUp".into(),
            credential_operation: None,
        };
        fs::write(
            parent.join(".library.restore-intent.json"),
            serde_json::to_vec(&intent).unwrap(),
        )
        .unwrap();
        assert!(recover_interrupted_restore(&target).unwrap());
        assert!(target.join("old.txt").is_file());
        assert!(!work.exists());
        assert!(!pre.exists());
    }
}
