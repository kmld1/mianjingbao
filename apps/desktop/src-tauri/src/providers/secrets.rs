//! API Key 安全存储。
//!
//! - 生产实现使用系统凭证存储（Windows Credential Manager / macOS Keychain）；
//!   不以明文写入配置文件或 SQLite。
//! - 密钥按 `providerId + origin` 绑定；更换 Base URL 后旧密钥不可用。
//! - 系统凭证存储不可用时返回 `SECURE_STORAGE_UNAVAILABLE`，不静默降级为明文。
//! - 测试使用内存实现，不触碰真实系统凭证。

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use reqwest::Url;
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::error::AppError;

mod restore;
pub use restore::{CredentialRestore, RestoreIdentity};

const SERVICE: &str = "com.mianjingbao.desktop";
const INDEX_ACCOUNT: &str = "__index__";

#[async_trait]
pub trait SecretStore: Send + Sync {
    async fn set(&self, provider_id: &str, origin: &str, secret: &str) -> Result<(), AppError>;
    async fn get(&self, provider_id: &str, origin: &str) -> Result<Option<String>, AppError>;
    async fn has(&self, provider_id: &str, origin: &str) -> Result<bool, AppError>;
    async fn clear_provider(&self, provider_id: &str) -> Result<(), AppError>;
    async fn clear_origin(&self, provider_id: &str, origin: &str) -> Result<(), AppError>;

    fn begin_restore(
        &self,
        _target: &Path,
        _identity: RestoreIdentity,
        _entries: &[crate::backup::KeyEntry],
    ) -> Result<CredentialRestore, AppError> {
        Err(keyring_error())
    }
}

pub fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

fn account(provider_id: &str, origin: &str) -> String {
    let digest = hex::encode(Sha256::digest(origin.as_bytes()));
    format!("provider:{provider_id}:{}", &digest[..16])
}

/// The lock lives beside application state. Keys and the index remain in the
/// operating system vault. Every index reader participates in the same lock.
#[derive(Clone)]
pub struct KeyringSecretStore {
    service: String,
    lock_path: PathBuf,
    per_library: bool,
    legacy_library_id: Option<String>,
    #[cfg(test)]
    synthetic_vault: Option<(PathBuf, String)>,
}

impl KeyringSecretStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            service: SERVICE.into(),
            lock_path: data_dir.join(".credential-index.lock"),
            per_library: false,
            legacy_library_id: None,
            #[cfg(test)]
            synthetic_vault: None,
        }
    }

    pub(crate) fn with_library_namespaces(mut self, legacy_library_id: Option<String>) -> Self {
        self.per_library = true;
        self.legacy_library_id = legacy_library_id;
        self
    }

    pub(crate) fn for_library(&self, library_id: &str) -> Self {
        let mut result = self.clone();
        if self.per_library && self.legacy_library_id.as_deref() != Some(library_id) {
            let digest = hex::encode(Sha256::digest(library_id.as_bytes()));
            result.service = format!("{}.library.{digest}", self.service);
            #[cfg(test)]
            if let Some((root, _)) = &mut result.synthetic_vault {
                *root = root.with_file_name(format!("synthetic-vault-{digest}"));
                std::fs::create_dir_all(root).unwrap();
            }
        }
        result.per_library = false;
        result
    }

    fn vault(&self) -> Box<dyn Vault + Send + Sync> {
        #[cfg(test)]
        if let Some((root, fault)) = &self.synthetic_vault {
            return Box::new(restore::SyntheticVault(root.clone(), fault.clone()));
        }
        Box::new(SystemVault(self.service.clone()))
    }

    pub(crate) fn recover_pending_restore(&self) -> Result<(), AppError> {
        if !restore::marker_path(&self.lock_path).try_exists()? {
            return Ok(());
        }
        let mut lease =
            CredentialRestore::acquire(&self.lock_path, self.vault(), self.service.clone())?;
        lease.recover_pending(|id| {
            let scoped = self.for_library(id);
            (scoped.vault(), scoped.service)
        })
    }

    #[cfg(test)]
    pub(crate) fn restore_test_store(root: &Path, fault: &str) -> Self {
        let mut store = Self::new(root);
        let native = root.join("test-vault-namespace");
        if native.is_file() {
            let namespace = std::fs::read_to_string(native).unwrap();
            let namespace = uuid::Uuid::parse_str(&namespace).unwrap();
            store.service = format!("com.mianjingbao.critical028.test.{namespace}");
        } else {
            let directory = root.join("synthetic-vault");
            std::fs::create_dir_all(&directory).unwrap();
            store.synthetic_vault = Some((directory, fault.to_owned()));
        }
        store
    }

    #[cfg(test)]
    pub(crate) fn remove_test_index(&self) -> Result<(), AppError> {
        self.vault().remove(INDEX_ACCOUNT)
    }

    async fn access<T: Send + 'static>(
        &self,
        work: impl FnOnce(&dyn Vault) -> Result<T, AppError> + Send + 'static,
    ) -> Result<T, AppError> {
        let vault = self.vault();
        let path = self.lock_path.clone();
        tokio::task::spawn_blocking(move || {
            crate::backup::ordinary_path(&path)?;
            let _lease = crate::durability::lock(&path, true).map_err(|_| keyring_error())?;
            restore::require_idle(&restore::marker_path(&path))?;
            work(vault.as_ref())
        })
        .await
        .map_err(|_| keyring_error())?
    }
}

fn keyring_error() -> AppError {
    AppError::new(
        "SECURE_STORAGE_UNAVAILABLE",
        "系统凭证存储不可用，无法安全保存或读取 API Key。",
    )
}

trait Vault {
    fn read(&self, account: &str) -> Result<Option<String>, AppError>;
    fn write(&self, account: &str, value: &str) -> Result<(), AppError>;
    fn remove(&self, account: &str) -> Result<(), AppError>;
}

struct SystemVault(String);

impl SystemVault {
    fn entry(&self, account: &str) -> Result<keyring::Entry, AppError> {
        keyring::Entry::new(&self.0, account).map_err(|_| keyring_error())
    }
}

impl Vault for SystemVault {
    fn read(&self, account: &str) -> Result<Option<String>, AppError> {
        match self.entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(keyring_error()),
        }
    }
    fn write(&self, account: &str, value: &str) -> Result<(), AppError> {
        self.entry(account)?
            .set_password(value)
            .map_err(|_| keyring_error())
    }
    fn remove(&self, account: &str) -> Result<(), AppError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(keyring_error()),
        }
    }
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Index {
    active: BTreeSet<String>,
    pending_delete: BTreeSet<String>,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum StoredIndex {
    Current(Index),
    Legacy(Vec<String>),
}

fn validate_provider(value: &str) -> Result<(), AppError> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(AppError::validation("凭据 Provider 标识无效。"));
    }
    Ok(())
}

fn valid_account(value: &str) -> bool {
    let Some((provider, digest)) = value
        .strip_prefix("provider:")
        .and_then(|s| s.split_once(':'))
    else {
        return false;
    };
    validate_provider(provider).is_ok()
        && digest.len() == 16
        && digest.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read_index(vault: &dyn Vault) -> Result<Index, AppError> {
    let Some(raw) = vault.read(INDEX_ACCOUNT)? else {
        return Ok(Index::default());
    };
    let index = match serde_json::from_str(&raw).map_err(|_| keyring_error())? {
        StoredIndex::Current(index) => index,
        StoredIndex::Legacy(active) => Index {
            active: active.into_iter().collect(),
            ..Index::default()
        },
    };
    if !index.active.is_disjoint(&index.pending_delete)
        || !index
            .active
            .iter()
            .chain(&index.pending_delete)
            .all(|name| valid_account(name))
    {
        return Err(keyring_error());
    }
    Ok(index)
}

fn write_index(vault: &dyn Vault, index: &Index) -> Result<(), AppError> {
    let data = serde_json::to_string(index).map_err(|_| keyring_error())?;
    vault.write(INDEX_ACCOUNT, &data)
}

fn finish_deletions(vault: &dyn Vault, index: &mut Index) -> Result<(), AppError> {
    if index.pending_delete.is_empty() {
        return Ok(());
    }
    for name in &index.pending_delete {
        vault.remove(name)?;
    }
    index.pending_delete.clear();
    write_index(vault, index)
}

fn set_indexed(vault: &dyn Vault, name: String, secret: &str) -> Result<(), AppError> {
    let mut index = read_index(vault)?;
    finish_deletions(vault, &mut index)?;
    if index.active.contains(&name) {
        return vault.write(&name, secret);
    }
    // Publish only after a successful write. A process that dies in between
    // leaves a tombstone, which makes that entry unreadable and retryable.
    index.pending_delete.insert(name.clone());
    write_index(vault, &index)?;
    #[cfg(test)]
    crate::test_checkpoint("credential-index-prepared");
    vault.write(&name, secret)?;
    #[cfg(test)]
    crate::test_checkpoint("credential-secret-written");
    index.pending_delete.remove(&name);
    index.active.insert(name);
    write_index(vault, &index)
}

fn get_indexed(vault: &dyn Vault, name: &str) -> Result<Option<String>, AppError> {
    if read_index(vault)?.active.contains(name) {
        vault.read(name)
    } else {
        Ok(None)
    }
}

fn clear_indexed(vault: &dyn Vault, provider: &str) -> Result<(), AppError> {
    let prefix = format!("provider:{provider}:");
    clear_matching(vault, |name| name.starts_with(&prefix))
}

fn clear_matching(vault: &dyn Vault, matches: impl Fn(&str) -> bool) -> Result<(), AppError> {
    let mut index = read_index(vault)?;
    let removed: Vec<_> = index
        .active
        .iter()
        .filter(|name| matches(name))
        .cloned()
        .collect();
    for name in removed {
        index.active.remove(&name);
        index.pending_delete.insert(name);
    }
    write_index(vault, &index)?;
    #[cfg(test)]
    crate::test_checkpoint("credential-tombstoned");
    finish_deletions(vault, &mut index)
}

#[async_trait]
impl SecretStore for KeyringSecretStore {
    fn begin_restore(
        &self,
        target: &Path,
        identity: RestoreIdentity,
        entries: &[crate::backup::KeyEntry],
    ) -> Result<CredentialRestore, AppError> {
        let scoped = self.for_library(&identity.restored_library_id);
        let mut lease =
            CredentialRestore::acquire(&self.lock_path, scoped.vault(), scoped.service)?;
        lease.prepare(target, identity, entries)?;
        Ok(lease)
    }

    async fn set(&self, provider_id: &str, origin: &str, secret: &str) -> Result<(), AppError> {
        validate_provider(provider_id)?;
        if secret.is_empty() {
            return Err(AppError::validation("API Key 不能为空。"));
        }
        let name = account(provider_id, origin);
        let secret = secret.to_string();
        self.access(move |vault| set_indexed(vault, name, &secret))
            .await
    }

    async fn get(&self, provider_id: &str, origin: &str) -> Result<Option<String>, AppError> {
        validate_provider(provider_id)?;
        let name = account(provider_id, origin);
        self.access(move |vault| get_indexed(vault, &name)).await
    }

    async fn has(&self, provider_id: &str, origin: &str) -> Result<bool, AppError> {
        Ok(self.get(provider_id, origin).await?.is_some())
    }

    async fn clear_provider(&self, provider_id: &str) -> Result<(), AppError> {
        validate_provider(provider_id)?;
        let provider = provider_id.to_string();
        self.access(move |vault| clear_indexed(vault, &provider))
            .await
    }
    async fn clear_origin(&self, provider_id: &str, origin: &str) -> Result<(), AppError> {
        validate_provider(provider_id)?;
        let name = account(provider_id, origin);
        self.access(move |vault| clear_matching(vault, |key| key == name))
            .await
    }
}

/// 测试/离线评估用内存实现。
#[derive(Default)]
pub struct MemorySecretStore {
    entries: std::sync::Arc<tokio::sync::Mutex<HashMap<String, String>>>,
    prefix: String,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(feature = "qa-native")]
    pub(crate) fn for_library(&self, library_id: &str) -> Self {
        Self {
            entries: self.entries.clone(),
            prefix: format!("{}:", hex::encode(Sha256::digest(library_id.as_bytes()))),
        }
    }

    fn account(&self, provider_id: &str, origin: &str) -> String {
        format!("{}{}", self.prefix, account(provider_id, origin))
    }
}

#[async_trait]
impl SecretStore for MemorySecretStore {
    async fn set(&self, provider_id: &str, origin: &str, secret: &str) -> Result<(), AppError> {
        if secret.is_empty() {
            return Err(AppError::validation("API Key 不能为空。"));
        }
        self.entries
            .lock()
            .await
            .insert(self.account(provider_id, origin), secret.to_string());
        Ok(())
    }

    async fn get(&self, provider_id: &str, origin: &str) -> Result<Option<String>, AppError> {
        Ok(self
            .entries
            .lock()
            .await
            .get(&self.account(provider_id, origin))
            .cloned())
    }

    async fn has(&self, provider_id: &str, origin: &str) -> Result<bool, AppError> {
        Ok(self
            .entries
            .lock()
            .await
            .contains_key(&self.account(provider_id, origin)))
    }

    async fn clear_provider(&self, provider_id: &str) -> Result<(), AppError> {
        let prefix = format!("{}provider:{provider_id}:", self.prefix);
        self.entries
            .lock()
            .await
            .retain(|key, _| !key.starts_with(&prefix));
        Ok(())
    }
    async fn clear_origin(&self, provider_id: &str, origin: &str) -> Result<(), AppError> {
        self.entries
            .lock()
            .await
            .remove(&self.account(provider_id, origin));
        Ok(())
    }
}

/// 密钥是否只存在于安全层：日志/错误不得输出明文。
pub fn redact(secret: &str) -> String {
    let chars: Vec<_> = secret.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let first: String = chars[..4].iter().collect();
    let last: String = chars[chars.len() - 2..].iter().collect();
    format!("{first}…{last}")
}

/// 检查配置来源变化时是否需要清空旧密钥。
pub async fn clear_if_origin_changed(
    store: &dyn SecretStore,
    provider_id: &str,
    old_origin: Option<&str>,
    new_origin: &str,
) -> Result<(), AppError> {
    if matches!(old_origin, Some(origin) if origin != new_origin) {
        store.clear_provider(provider_id).await?;
    }
    Ok(())
}

/// 占位：数据库仅保存非密钥配置，不保存 API Key。
pub async fn assert_no_secret_in_config(
    _pool: &SqlitePool,
    _provider_id: &str,
) -> Result<(), AppError> {
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_worker(root: &Path, action: &str) {
    struct TestVault<'a>(&'a Path);
    impl Vault for TestVault<'_> {
        fn read(&self, account: &str) -> Result<Option<String>, AppError> {
            match std::fs::read_to_string(self.0.join(hex::encode(account))) {
                Ok(s) => Ok(Some(s)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(e) => Err(e.into()),
            }
        }
        fn write(&self, account: &str, content: &str) -> Result<(), AppError> {
            crate::durability::atomic_write(
                &self.0.join(hex::encode(account)),
                content.as_bytes(),
            )?;
            Ok(())
        }
        fn remove(&self, account: &str) -> Result<(), AppError> {
            match std::fs::remove_file(self.0.join(hex::encode(account))) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.into()),
            }
        }
    }
    let _lock = crate::durability::lock(&root.join(".credential-index.lock"), true).unwrap();
    let marker = root.join("test-vault-namespace");
    if marker.is_file() {
        let uuid = std::fs::read_to_string(&marker).unwrap();
        assert!(uuid::Uuid::parse_str(&uuid).is_ok());
        let vault = SystemVault(format!("com.mianjingbao.critical024.test.{uuid}"));
        exercise_test_vault(&vault, action);
    } else {
        exercise_test_vault(&TestVault(root), action);
    }
}

#[cfg(test)]
fn exercise_test_vault(vault: &impl Vault, action: &str) {
    let one = account("one", "https://fixture.invalid");
    let two = account("two", "https://fixture.invalid");
    match action {
        "set-one" => set_indexed(vault, one, "synthetic-one").unwrap(),
        "set-two" => set_indexed(vault, two, "synthetic-two").unwrap(),
        "clear-one" => clear_indexed(vault, "one").unwrap(),
        "verify-two" => {
            assert!(get_indexed(vault, &one).unwrap().is_some());
            assert!(get_indexed(vault, &two).unwrap().is_some());
            assert!(
                get_indexed(vault, &account("one", "https://different.invalid"))
                    .unwrap()
                    .is_none()
            );
        }
        "verify-one-hidden" => {
            assert!(get_indexed(vault, &one).unwrap().is_none());
            assert!(get_indexed(vault, &two).unwrap().is_some());
        }
        "cleanup" => {
            clear_indexed(vault, "one").unwrap();
            clear_indexed(vault, "two").unwrap();
            vault.remove(INDEX_ACCOUNT).unwrap();
        }
        _ => panic!("unknown worker action"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[tokio::test]
    async fn keys_are_bound_to_origin_and_clearable() {
        let store = MemorySecretStore::new();
        let origin = origin_of(&url("https://api.example.com/v1"));
        store.set("custom", &origin, "sk-secret-1").await.unwrap();
        assert!(store.has("custom", &origin).await.unwrap());
        assert_eq!(
            store.get("custom", &origin).await.unwrap().as_deref(),
            Some("sk-secret-1")
        );
        let other = origin_of(&url("https://other.example.com/v1"));
        assert!(store.get("custom", &other).await.unwrap().is_none());
        store.clear_provider("custom").await.unwrap();
        assert!(!store.has("custom", &origin).await.unwrap());
    }

    #[tokio::test]
    async fn empty_secret_is_rejected() {
        let store = MemorySecretStore::new();
        let origin = origin_of(&url("http://127.0.0.1:11434/v1"));
        assert_eq!(
            store.set("ollama", &origin, "").await.unwrap_err().code,
            "VALIDATION_ERROR"
        );
    }

    #[test]
    fn origin_changes_with_scheme_host_and_port() {
        assert_ne!(
            origin_of(&url("https://api.example.com/v1")),
            origin_of(&url("https://api.example.com:8443/v1"))
        );
        assert_ne!(
            origin_of(&url("https://api.example.com/v1")),
            origin_of(&url("http://api.example.com/v1"))
        );
    }

    #[test]
    fn redaction_never_returns_full_secret() {
        assert_eq!(redact("short"), "****");
        let redacted = redact("sk-1234567890abcdef");
        assert!(!redacted.contains("1234567890"));
        assert!(redacted.starts_with("sk-1"));
    }
}
