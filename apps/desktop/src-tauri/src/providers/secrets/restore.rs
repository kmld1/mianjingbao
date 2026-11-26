use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

use super::{INDEX_ACCOUNT, Vault, account, finish_deletions, read_index, set_indexed};
use crate::backup::{KeyEntry, ordinary_path, resolve_credential_restore};
use crate::durability;
use crate::error::AppError;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RestoreIdentity {
    pub original_library_id: Option<String>,
    pub original_schema: Option<i64>,
    pub restored_library_id: String,
    pub backup_schema: i64,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    Snapshot,
    Armed,
    Committed,
    RolledBack,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    version: u32,
    id: Uuid,
    target: PathBuf,
    vault_scope: String,
    identity: RestoreIdentity,
    accounts: Vec<String>,
    original_entries: Vec<bool>,
    original_index: bool,
    stage: Stage,
    written: usize,
}

impl Journal {
    fn snapshot_account(&self, slot: usize) -> String {
        format!("restore:{}:{slot}", self.id)
    }
}

pub struct CredentialRestore {
    _lock: File,
    marker: PathBuf,
    vault: Box<dyn Vault + Send + Sync>,
    vault_scope: String,
}

pub(super) fn marker_path(lock: &Path) -> PathBuf {
    lock.with_file_name(".credential-restore.json")
}

fn pending() -> AppError {
    AppError::new(
        "CREDENTIAL_RESTORE_PENDING",
        "含凭据的恢复尚未完成。请重启面经宝以继续恢复。",
    )
}

pub(super) fn require_idle(path: &Path) -> Result<(), AppError> {
    ordinary_path(path)?;
    if path.try_exists()? {
        return Err(pending());
    }
    Ok(())
}

impl CredentialRestore {
    pub(super) fn acquire(
        path: &Path,
        vault: Box<dyn Vault + Send + Sync>,
        vault_scope: String,
    ) -> Result<Self, AppError> {
        ordinary_path(path)?;
        let lock = durability::lock(path, false).map_err(|_| pending())?;
        Ok(Self {
            _lock: lock,
            marker: marker_path(path),
            vault,
            vault_scope,
        })
    }

    fn read(&self) -> Result<Option<Journal>, AppError> {
        ordinary_path(&self.marker)?;
        let raw = match fs::read(&self.marker) {
            Ok(raw) => raw,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        let record: Journal = serde_json::from_slice(&raw).map_err(|_| pending())?;
        if record.version != 1
            || record.id.is_nil()
            || crate::db::canonical_library_location(&record.target)? != record.target
            || record.accounts.is_empty()
            || !record
                .accounts
                .iter()
                .all(|name| super::valid_account(name))
            || !record.accounts.windows(2).all(|pair| pair[0] < pair[1])
            || (record.stage != Stage::Snapshot
                && record.stage != Stage::RolledBack
                && record.original_entries.len() != record.accounts.len())
            || record.written > record.accounts.len()
            || (record.stage == Stage::Committed && record.written != record.accounts.len())
        {
            return Err(pending());
        }
        Ok(Some(record))
    }

    fn save(&self, record: &Journal) -> Result<(), AppError> {
        let raw = serde_json::to_vec(record).map_err(|_| pending())?;
        durability::atomic_write(&self.marker, &raw)?;
        Ok(())
    }

    pub(super) fn prepare(
        &mut self,
        target: &Path,
        identity: RestoreIdentity,
        entries: &[KeyEntry],
    ) -> Result<(), AppError> {
        require_idle(&self.marker)?;
        let mut accounts: Vec<_> = entries
            .iter()
            .map(|entry| account(&entry.provider_id, &entry.origin))
            .collect();
        accounts.sort_unstable();
        if accounts.is_empty()
            || accounts.windows(2).any(|pair| pair[0] == pair[1])
            || !accounts.iter().all(|name| super::valid_account(name))
        {
            return Err(AppError::validation("恢复凭据包含无效或重复的账号。"));
        }
        let vault = self.vault.as_ref();
        let mut index = read_index(vault)?;
        finish_deletions(vault, &mut index)?;
        let mut record = Journal {
            version: 1,
            id: Uuid::new_v4(),
            target: target.to_owned(),
            vault_scope: self.vault_scope.clone(),
            identity,
            accounts,
            original_entries: Vec::new(),
            original_index: false,
            stage: Stage::Snapshot,
            written: 0,
        };
        self.save(&record)?;
        #[cfg(test)]
        crate::test_checkpoint("credential-restore-intent-created");
        let snapshot = (|| {
            let index_slot = record.accounts.len();
            vault.write(&record.snapshot_account(index_slot + 1), "ready")?;
            record.original_index = self.snapshot(&record, index_slot, INDEX_ACCOUNT)?;
            for (slot, name) in record.accounts.iter().enumerate() {
                let present = self.snapshot(&record, slot, name)?;
                if index.active.contains(name) && !present {
                    return Err(pending());
                }
                record.original_entries.push(present);
            }
            record.stage = Stage::Armed;
            self.save(&record)
        })();
        if let Err(error) = snapshot {
            self.finish()?;
            return Err(error);
        }
        Ok(())
    }

    fn snapshot(&self, record: &Journal, slot: usize, name: &str) -> Result<bool, AppError> {
        if let Some(value) = self.vault.read(name)?.map(Zeroizing::new) {
            let saved = record.snapshot_account(slot);
            self.vault.write(&saved, &value)?;
            let verified = self.vault.read(&saved)?.map(Zeroizing::new);
            if verified.as_deref() != Some(&*value) {
                return Err(pending());
            }
            return Ok(true);
        }
        Ok(false)
    }

    pub(crate) fn operation(&self) -> Result<Uuid, AppError> {
        Ok(self.read()?.ok_or_else(pending)?.id)
    }

    pub(crate) fn write_credentials(&self, entries: &[KeyEntry]) -> Result<(), AppError> {
        let mut record = self.read()?.ok_or_else(pending)?;
        if record.stage != Stage::Armed
            || record.written != 0
            || record.accounts.len() != entries.len()
        {
            return Err(pending());
        }
        for entry in entries {
            let name = account(&entry.provider_id, &entry.origin);
            if record.accounts.binary_search(&name).is_err() {
                return Err(pending());
            }
            set_indexed(self.vault.as_ref(), name, &entry.secret)?;
            record.written += 1;
            self.save(&record)?;
            #[cfg(test)]
            crate::test_checkpoint(&format!("credential-restore-written-{}", record.written));
        }
        Ok(())
    }

    pub(crate) fn commit(&self) -> Result<(), AppError> {
        let mut record = self.read()?.ok_or_else(pending)?;
        if record.stage != Stage::Armed
            || record.written != record.accounts.len()
            || !crate::backup::has_restore_intent(&record.target)?
        {
            return Err(pending());
        }
        #[cfg(test)]
        crate::test_checkpoint("credential-restore-before-commit");
        record.stage = Stage::Committed;
        self.save(&record)?;
        #[cfg(test)]
        crate::test_checkpoint("credential-restore-committed");
        self.finish()
    }

    pub(super) fn recover_pending(
        &mut self,
        select_vault: impl FnOnce(&str) -> (Box<dyn Vault + Send + Sync>, String),
    ) -> Result<(), AppError> {
        if let Some(record) = self.read()? {
            let _target_lock = crate::migration::library_lock(&record.target)?;
            let (vault, scope) = select_vault(&record.identity.restored_library_id);
            if scope != record.vault_scope {
                return Err(pending());
            }
            self.vault = vault;
            self.vault_scope = scope;
            self.finish()?;
        }
        Ok(())
    }

    // The caller already holds the target library lock. Only the durable
    // journal can decide whether to keep or undo the installed directory.
    pub(crate) fn finish(&self) -> Result<(), AppError> {
        let Some(mut record) = self.read()? else {
            return Ok(());
        };
        if record.vault_scope != self.vault_scope {
            return Err(pending());
        }
        match record.stage {
            Stage::Committed => {
                resolve_credential_restore(&record.target, record.id, true)?;
            }
            Stage::Armed => {
                for (slot, name) in record.accounts.iter().enumerate() {
                    self.reinstate(&record, slot, name, record.original_entries[slot])?;
                    #[cfg(test)]
                    crate::test_checkpoint(&format!("credential-restore-compensated-{}", slot + 1));
                }
                self.reinstate(
                    &record,
                    record.accounts.len(),
                    INDEX_ACCOUNT,
                    record.original_index,
                )?;
                resolve_credential_restore(&record.target, record.id, false)?;
                record.stage = Stage::RolledBack;
                self.save(&record)?;
            }
            Stage::Snapshot | Stage::RolledBack => {}
        }
        // Snapshot entries remain available until both resources reach their
        // durable terminal state. Removal can be retried after interruption.
        for slot in 0..record.accounts.len() + 2 {
            self.vault.remove(&record.snapshot_account(slot))?;
        }
        durability::retire_file(&self.marker)?;
        Ok(())
    }

    fn reinstate(
        &self,
        record: &Journal,
        slot: usize,
        name: &str,
        existed: bool,
    ) -> Result<(), AppError> {
        if existed {
            let old = self
                .vault
                .read(&record.snapshot_account(slot))?
                .map(Zeroizing::new)
                .ok_or_else(pending)?;
            self.vault.write(name, &old)?;
        } else {
            self.vault.remove(name)?;
        }
        Ok(())
    }
}

#[cfg(test)]
pub(super) struct SyntheticVault(pub(super) PathBuf, pub(super) String);

#[cfg(test)]
impl Vault for SyntheticVault {
    fn read(&self, name: &str) -> Result<Option<String>, AppError> {
        if self.1 == "read" && name == INDEX_ACCOUNT {
            return Err(super::keyring_error());
        }
        let path = self.0.join(hex::encode(name));
        match fs::read_to_string(path) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn write(&self, name: &str, value: &str) -> Result<(), AppError> {
        if (self.1 == "write" && name.starts_with("provider:gamma:") && value == "synthetic-gamma")
            || (self.1 == "storage" && name.starts_with("restore:"))
        {
            return Err(super::keyring_error());
        }
        durability::atomic_write(&self.0.join(hex::encode(name)), value.as_bytes())?;
        Ok(())
    }

    fn remove(&self, name: &str) -> Result<(), AppError> {
        if self.1 == "delete" && name.starts_with("provider:beta:") {
            return Err(super::keyring_error());
        }
        match fs::remove_file(self.0.join(hex::encode(name))) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}
