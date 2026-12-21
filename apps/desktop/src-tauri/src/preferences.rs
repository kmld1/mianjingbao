//! 本地偏好持久化（主题、语言、窗口布局、工作区会话）。
//!
//! 安全约束（SEC-01 / OAP-08）：
//! - `workspaceSession.version > 1` 时**拒绝一切写入**，绝不覆盖更高版本数据；
//! - 其他写入只覆盖已知字段，未知字段与 `workspaceSession` 原值按 JSON 结构无损保留；
//! - 整文件损坏或会话形态无法解释时，首次写入前先保留字节副本
//!   `preferences.json.corrupt-<timestamp>`，不静默丢弃；
//! - 同一目录写临时文件后原子重命名；锁串行化并发写入。
//!
//! 单个 JSON 文件承载 UI 偏好；业务数据在 M2 进入 SQLite。

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::contracts::{
    Accent, AccentPreference, Locale, LocalePreference, ThemeMode, ThemePreference, WindowLayout,
    WorkspaceSession, WorkspaceSessionLoad, WorkspaceSessionStatus,
};
use crate::error::AppError;
use crate::workspace::{self, SessionShape};

const FILE_NAME: &str = "preferences.json";
const BACKUP_PREFIX: &str = "preferences.json.corrupt-";
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub theme: ThemeMode,
    pub accent: Accent,
    pub locale: Locale,
    pub sidebar_collapsed: bool,
    pub window_width: u32,
    pub window_height: u32,
    /// 磁盘上的已验证会话；缺失/不兼容时是默认会话。写入由 `save_session` 负责。
    pub workspace_session: WorkspaceSession,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: ThemeMode::System,
            accent: Accent::Ink,
            locale: Locale::ZhCn,
            sidebar_collapsed: false,
            window_width: if cfg!(target_os = "macos") {
                1150
            } else {
                1280
            },
            window_height: if cfg!(target_os = "macos") { 760 } else { 860 },
            workspace_session: WorkspaceSession::default(),
        }
    }
}

impl Preferences {
    pub fn theme_preference(&self) -> ThemePreference {
        ThemePreference { mode: self.theme }
    }

    pub fn accent_preference(&self) -> AccentPreference {
        AccentPreference {
            accent: self.accent,
        }
    }

    pub fn locale_preference(&self) -> LocalePreference {
        LocalePreference {
            locale: self.locale,
        }
    }

    pub fn window_layout(&self) -> WindowLayout {
        WindowLayout {
            sidebar_collapsed: self.sidebar_collapsed,
            width: self.window_width,
            height: self.window_height,
        }
    }
}

/// 磁盘原始文档。保留原始 JSON 对象，以便无损保留未知字段。
struct Document {
    root: Map<String, Value>,
    existed: bool,
    corrupt: bool,
}

impl Document {
    fn session_value(&self) -> Option<&Value> {
        self.root.get("workspaceSession")
    }

    /// 写入前是否需要保留字节副本。
    fn needs_backup(&self) -> bool {
        if !self.existed {
            return false;
        }
        self.corrupt
            || match workspace::classify_session(self.session_value()) {
                SessionShape::Unknown => true,
                SessionShape::Version1 => self
                    .session_value()
                    .is_some_and(|value| workspace::parse_session(value).is_err()),
                _ => false,
            }
    }
}

pub struct PreferenceStore {
    path: PathBuf,
    observed_session: Mutex<Option<WorkspaceSession>>,
}

impl PreferenceStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(FILE_NAME),
            observed_session: Mutex::new(None),
        }
    }

    pub(crate) fn restore_missing(&self, bytes: &[u8]) -> Result<bool, AppError> {
        let _lease = self.lock()?;
        crate::backup::restore_workspace_preferences(bytes, &self.path)
    }

    // Lock a stable sidecar rather than the JSON inode, which changes on replace.
    // The OS releases the lock when this handle closes, including after process exit.
    fn lock(&self) -> Result<fs::File, AppError> {
        Ok(crate::durability::lock(
            &self.path.with_extension("lock"),
            true,
        )?)
    }

    fn read_document(&self) -> Result<Document, AppError> {
        match fs::read(&self.path) {
            Ok(raw) => match serde_json::from_slice::<Value>(&raw) {
                Ok(Value::Object(root)) => Ok(Document {
                    root,
                    existed: true,
                    corrupt: false,
                }),
                Ok(_) | Err(_) => Ok(Document {
                    root: Map::new(),
                    existed: true,
                    corrupt: true,
                }),
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Document {
                root: Map::new(),
                existed: false,
                corrupt: false,
            }),
            Err(err) => Err(err.into()),
        }
    }

    pub fn load(&self) -> Result<Preferences, AppError> {
        let document = self.read_document()?;
        Ok(preferences_from(&document.root))
    }

    fn observed_session(&self) -> Result<MutexGuard<'_, Option<WorkspaceSession>>, AppError> {
        self.observed_session
            .lock()
            .map_err(|_| AppError::internal("无法读取工作区保存基线。"))
    }

    /// Keep the read baseline for older v1 clients without an explicit expected snapshot.
    pub fn load_session(&self) -> Result<WorkspaceSessionLoad, AppError> {
        let mut observed = self.observed_session()?;
        let load = self.read_session()?;
        *observed = Some(load.session.clone());
        Ok(load)
    }

    fn read_session(&self) -> Result<WorkspaceSessionLoad, AppError> {
        let document = self.read_document()?;
        if document.corrupt {
            return Ok(recovered(WorkspaceSessionStatus::RecoveredCorrupt, false));
        }
        match workspace::classify_session(document.session_value()) {
            SessionShape::Absent => Ok(recovered(WorkspaceSessionStatus::RecoveredMissing, false)),
            SessionShape::Future => Ok(recovered(
                WorkspaceSessionStatus::RecoveredUnsupportedVersion,
                true,
            )),
            SessionShape::Unknown => Ok(recovered(WorkspaceSessionStatus::RecoveredCorrupt, false)),
            SessionShape::Version1 => {
                let value = document
                    .session_value()
                    .expect("version 1 session value exists");
                match workspace::parse_session(value) {
                    Ok(session) => Ok(WorkspaceSessionLoad {
                        session,
                        status: WorkspaceSessionStatus::Ok,
                        read_only: false,
                    }),
                    Err(_) => Ok(recovered(WorkspaceSessionStatus::RecoveredCorrupt, false)),
                }
            }
        }
    }

    /// 原样读取当前工作区会话 JSON，用于按资料库保存快照。
    /// 未来版本、损坏或缺失会话返回 `None`，调用方不得据此覆盖磁盘。
    pub fn session_snapshot(&self) -> Result<Option<Value>, AppError> {
        let document = self.read_document()?;
        if document.corrupt {
            return Ok(None);
        }
        match workspace::classify_session(document.session_value()) {
            SessionShape::Version1 => Ok(document.session_value().cloned()),
            _ => Ok(None),
        }
    }

    /// 以目标会话替换当前工作区会话。先用磁盘当前值作为并发基线，
    /// 其他窗口已改动时返回冲突而不是覆盖。
    pub fn replace_session(&self, raw: &Value) -> Result<WorkspaceSession, AppError> {
        let current = self.load_session()?;
        if current.read_only {
            return Err(AppError::conflict(
                "工作区会话由更高版本保存，本程序不会覆盖。",
            ));
        }
        let baseline = serde_json::to_value(&current.session)
            .map_err(|_| AppError::internal("工作区会话序列化失败。"))?;
        self.commit_session(raw, Some(&baseline))
    }

    /// 更新已知偏好字段。`workspaceSession` 原值在磁盘上保持不动。
    pub fn update(&self, edit: impl FnOnce(&mut Preferences)) -> Result<Preferences, AppError> {
        let _guard = self.lock()?;
        let document = self.read_document()?;
        guard_future_session(&document)?;

        let mut preferences = preferences_from(&document.root);
        edit(&mut preferences);

        let mut root = document.root.clone();
        root.insert("theme".into(), value_of(&preferences.theme));
        root.insert("accent".into(), value_of(&preferences.accent));
        root.insert("locale".into(), value_of(&preferences.locale));
        root.insert(
            "sidebarCollapsed".into(),
            Value::from(preferences.sidebar_collapsed),
        );
        root.insert("windowWidth".into(), Value::from(preferences.window_width));
        root.insert(
            "windowHeight".into(),
            Value::from(preferences.window_height),
        );
        self.save_document(&document, &root)?;
        Ok(preferences)
    }

    /// 校验并写入工作区会话（IPC-01 / SEC-01B–F）。
    pub fn commit_session(
        &self,
        raw: &Value,
        expected: Option<&Value>,
    ) -> Result<WorkspaceSession, AppError> {
        let mut observed = self.observed_session()?;
        let _guard = self.lock()?;
        let document = self.read_document()?;
        guard_future_session(&document)?;

        let session = workspace::parse_session(raw)?;
        let expected = expected.map(workspace::parse_session).transpose()?;
        let expected = expected
            .as_ref()
            .or(observed.as_ref())
            .ok_or_else(|| AppError::validation("请先读取工作区，再保存修改。"))?;
        let current = document
            .session_value()
            .and_then(|value| workspace::parse_session(value).ok());
        if current.as_ref() == Some(&session) {
            *observed = Some(session.clone());
            return Ok(session);
        }
        let current = current.unwrap_or_default();
        if &current != expected {
            return Err(
                AppError::conflict("另一个窗口已更新工作区。请重新打开应用。")
                    .with_details(serde_json::json!({"reason": "workspace_session_changed"})),
            );
        }
        let mut root = document.root.clone();
        root.insert(
            "workspaceSession".into(),
            workspace::merge_session_object(document.session_value(), &session),
        );
        self.save_document(&document, &root)?;
        *observed = Some(session.clone());
        Ok(session)
    }

    #[cfg(test)]
    fn save_session(&self, raw: &Value) -> Result<WorkspaceSession, AppError> {
        let base = serde_json::to_value(self.load_session()?.session)?;
        self.commit_session(raw, Some(&base))
    }

    fn save_document(
        &self,
        document: &Document,
        root: &Map<String, Value>,
    ) -> Result<(), AppError> {
        if document.needs_backup() {
            self.preserve_corrupt_copy()?;
        }
        let serialized = serde_json::to_vec_pretty(&Value::Object(root.clone()))?;
        let (temporary, mut file) = loop {
            let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
            let path = self
                .path
                .with_extension(format!("json.{}.{sequence}.tmp", std::process::id()));
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            match options.open(&path) {
                Ok(file) => break (path, file),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(err.into()),
            }
        };
        let result = file.write_all(&serialized).and_then(|()| file.sync_all());
        drop(file);
        let result = result.and_then(|()| replace_preferences(&temporary, &self.path));
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result.map_err(AppError::from)
    }

    /// 保留原文件字节副本；若已存在内容完全相同的副本则不重复创建。
    fn preserve_corrupt_copy(&self) -> Result<(), AppError> {
        let current = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err.into()),
        };
        let Some(parent) = self.path.parent() else {
            return Ok(());
        };
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                if !entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(BACKUP_PREFIX)
                {
                    continue;
                }
                if fs::read(entry.path()).is_ok_and(|bytes| bytes == current) {
                    return Ok(());
                }
            }
        }
        let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%S%.3fZ");
        loop {
            let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
            let copy = parent.join(format!(
                "{BACKUP_PREFIX}{stamp}-{}-{sequence}",
                std::process::id()
            ));
            match OpenOptions::new().write(true).create_new(true).open(&copy) {
                Ok(mut file) => {
                    let result = file.write_all(&current).and_then(|()| file.sync_all());
                    drop(file);
                    if result.is_err() {
                        let _ = fs::remove_file(copy);
                    }
                    return result.map_err(AppError::from);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            }
        }
    }
}

fn recovered(status: WorkspaceSessionStatus, read_only: bool) -> WorkspaceSessionLoad {
    WorkspaceSessionLoad {
        session: WorkspaceSession::default(),
        status,
        read_only,
    }
}

/// 高版本保护：任何写入都必须在版本可判定为不高于当前版本时进行。
fn guard_future_session(document: &Document) -> Result<(), AppError> {
    if workspace::classify_session(document.session_value()) == SessionShape::Future {
        return Err(AppError::conflict(
            "工作区数据来自更高版本，已拒绝写入以保护数据。请升级应用后再修改设置。",
        )
        .with_details(serde_json::json!({"reason": "future_session_version"})));
    }
    Ok(())
}

fn value_of<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn preferences_from(root: &Map<String, Value>) -> Preferences {
    let defaults = Preferences::default();
    Preferences {
        theme: root
            .get("theme")
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or(defaults.theme),
        accent: root
            .get("accent")
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or(defaults.accent),
        locale: root
            .get("locale")
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or(defaults.locale),
        sidebar_collapsed: root
            .get("sidebarCollapsed")
            .and_then(Value::as_bool)
            .unwrap_or(defaults.sidebar_collapsed),
        window_width: root
            .get("windowWidth")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .unwrap_or(defaults.window_width),
        window_height: root
            .get("windowHeight")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .unwrap_or(defaults.window_height),
        workspace_session: root
            .get("workspaceSession")
            .and_then(|value| workspace::parse_session(value).ok())
            .unwrap_or_default(),
    }
}

#[cfg(not(target_os = "windows"))]
fn replace_preferences(temporary: &Path, target: &Path) -> io::Result<()> {
    fs::rename(temporary, target)
}

#[cfg(target_os = "windows")]
fn replace_preferences(temporary: &Path, target: &Path) -> io::Result<()> {
    use std::mem::{offset_of, size_of};
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Wdk::Storage::FileSystem::{
        FILE_RENAME_INFORMATION, FILE_RENAME_INFORMATION_0, FileRenameInformation,
        NtSetInformationFile,
    };
    use windows_sys::Win32::Foundation::RtlNtStatusToDosError;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    match fs::rename(temporary, target) {
        Ok(()) => return Ok(()),
        Err(err) if err.kind() == io::ErrorKind::CrossesDevices => {}
        Err(err) => return Err(err),
    }

    // Some encrypted AppData directories reject an absolute rename. Pin the
    // destination to its parent handle to keep the replacement in that directory.
    let parent = target.parent().expect("preference directory");
    let directory = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(parent)?;
    let file = OpenOptions::new().access_mode(DELETE).open(temporary)?;
    let name: Vec<u16> = target
        .file_name()
        .expect("preference file name")
        .encode_wide()
        .collect();
    let length = std::mem::size_of_val(name.as_slice());
    let offset = offset_of!(FILE_RENAME_INFORMATION, FileName);
    let size = size_of::<FILE_RENAME_INFORMATION>().max(offset + length);
    let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    let mut io_status = IO_STATUS_BLOCK::default();

    // SAFETY: Both handles stay open for the synchronous call. The zeroed
    // buffer is aligned and has room for the fixed header and UTF-16 basename.
    let status = unsafe {
        (*info).Anonymous = FILE_RENAME_INFORMATION_0 {
            ReplaceIfExists: true,
        };
        (*info).RootDirectory = directory.as_raw_handle();
        (*info).FileNameLength = length as u32;
        let name_buffer = info.cast::<u8>().add(offset).cast::<u16>();
        std::ptr::copy_nonoverlapping(name.as_ptr(), name_buffer, name.len());
        NtSetInformationFile(
            file.as_raw_handle(),
            &mut io_status,
            info.cast(),
            size as u32,
            FileRenameInformation,
        )
    };
    if status != 0 {
        // SAFETY: Conversion accepts any NTSTATUS.
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mjb-test-{name}-{}-{}",
            std::process::id(),
            TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_tab(entity: &str) -> Value {
        json!({
            "id": format!("resume:{entity}"),
            "kind": "resume",
            "entityId": entity,
            "title": "简历",
            "route": format!("/resume/{entity}"),
            "pinned": false,
        })
    }

    fn sample_session(entity: &str) -> Value {
        json!({
            "version": 1,
            "tabs": [sample_tab(entity)],
            "activeView": { "type": "tab", "tabId": format!("resume:{entity}") },
            "closed": []
        })
    }

    #[test]
    fn defaults_when_missing() {
        let dir = temp_dir("prefs-missing");
        let store = PreferenceStore::new(&dir);
        let prefs = store.load().unwrap();
        assert_eq!(prefs.theme, ThemeMode::System);
        assert_eq!(prefs.locale, Locale::ZhCn);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn round_trip() {
        let dir = temp_dir("prefs-roundtrip");
        let store = PreferenceStore::new(&dir);
        let mut prefs = store.load().unwrap();
        prefs.theme = ThemeMode::Dark;
        prefs.locale = Locale::En;
        prefs.sidebar_collapsed = true;
        store
            .update(|prefs| {
                prefs.theme = ThemeMode::Dark;
                prefs.locale = Locale::En;
                prefs.sidebar_collapsed = true;
            })
            .unwrap();
        let loaded = store.load().unwrap();
        assert_eq!(loaded.theme, prefs.theme);
        assert_eq!(loaded.locale, prefs.locale);
        assert_eq!(loaded.sidebar_collapsed, prefs.sidebar_collapsed);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn update_reopens_existing_preferences_and_keeps_other_fields() {
        let dir = temp_dir("prefs-update");
        let store = PreferenceStore::new(&dir);
        store.update(|prefs| prefs.theme = ThemeMode::Dark).unwrap();
        PreferenceStore::new(&dir)
            .update(|prefs| prefs.locale = Locale::En)
            .unwrap();
        let prefs = store.load().unwrap();
        assert_eq!(prefs.theme, ThemeMode::Dark);
        assert_eq!(prefs.locale, Locale::En);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn locked_destination_preserves_existing_configuration_and_allows_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("prefs-locked");
        let store = PreferenceStore::new(&dir);
        store.update(|prefs| prefs.theme = ThemeMode::Dark).unwrap();
        let original = std::fs::read(&store.path).unwrap();
        let blocker = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&store.path)
            .unwrap();
        assert!(
            store
                .update(|prefs| prefs.theme = ThemeMode::Light)
                .is_err()
        );
        drop(blocker);
        assert_eq!(std::fs::read(&store.path).unwrap(), original);
        store
            .update(|prefs| prefs.theme = ThemeMode::Light)
            .unwrap();
        assert_eq!(store.load().unwrap().theme, ThemeMode::Light);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn corrupt_file_falls_back_to_default() {
        let dir = temp_dir("prefs-corrupt");
        let store = PreferenceStore::new(&dir);
        std::fs::write(&store.path, "{not json").unwrap();
        assert_eq!(store.load().unwrap(), Preferences::default());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_preferences_without_session_load_cleanly() {
        let dir = temp_dir("prefs-legacy");
        let store = PreferenceStore::new(&dir);
        std::fs::write(
            &store.path,
            r#"{"theme":"dark","locale":"en","sidebarCollapsed":true,"windowWidth":1024,"windowHeight":720}"#,
        )
        .unwrap();
        let prefs = store.load().unwrap();
        assert_eq!(prefs.theme, ThemeMode::Dark);
        assert_eq!(prefs.locale, Locale::En);
        assert_eq!(prefs.window_width, 1024);
        let load = store.load_session().unwrap();
        assert_eq!(load.status, WorkspaceSessionStatus::RecoveredMissing);
        assert!(!load.read_only);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn session_round_trip() {
        let dir = temp_dir("prefs-session");
        let store = PreferenceStore::new(&dir);
        let saved = store.save_session(&sample_session("abc")).unwrap();
        assert_eq!(saved.tabs.len(), 1);
        let load = store.load_session().unwrap();
        assert_eq!(load.status, WorkspaceSessionStatus::Ok);
        assert_eq!(load.session.tabs[0].entity_id, "abc");
        assert!(!load.read_only);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn replace_session_snapshots_and_restores_per_library_state() {
        let dir = temp_dir("prefs-replace-session");
        let store = PreferenceStore::new(&dir);
        store.save_session(&sample_session("lib-a-object")).unwrap();
        let snapshot = store.session_snapshot().unwrap().unwrap();
        assert_eq!(snapshot["tabs"][0]["entityId"], json!("lib-a-object"));

        let empty = serde_json::to_value(WorkspaceSession::default()).unwrap();
        store.replace_session(&empty).unwrap();
        assert_eq!(
            store.load_session().unwrap().status,
            WorkspaceSessionStatus::Ok
        );
        assert!(store.load_session().unwrap().session.tabs.is_empty());

        store.replace_session(&snapshot).unwrap();
        let restored = store.load_session().unwrap();
        assert_eq!(restored.session.tabs[0].entity_id, "lib-a-object");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn invalid_session_is_rejected_without_writing() {
        let dir = temp_dir("prefs-session-invalid");
        let store = PreferenceStore::new(&dir);
        let mut bad = sample_session("abc");
        bad["tabs"][0]["route"] = json!("/jd/abc");
        let err = store.save_session(&bad).unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
        assert!(!store.path.exists(), "非法会话不得写入文件");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn future_session_is_read_only_and_never_overwritten() {
        let dir = temp_dir("prefs-future");
        let store = PreferenceStore::new(&dir);
        let raw = r#"{"theme":"dark","workspaceSession":{"version":2,"tabs":[],"activeView":{"type":"home"},"closed":[],"futureField":{"keep":1}}}"#;
        std::fs::write(&store.path, raw).unwrap();
        let before = std::fs::read(&store.path).unwrap();

        let load = store.load_session().unwrap();
        assert_eq!(
            load.status,
            WorkspaceSessionStatus::RecoveredUnsupportedVersion
        );
        assert!(load.read_only);

        // SEC-01A：set 拒绝，文件字节不变。
        let err = store.save_session(&sample_session("abc")).unwrap_err();
        assert_eq!(err.code, "CONFLICT");
        assert_eq!(std::fs::read(&store.path).unwrap(), before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn future_session_blocks_theme_locale_sidebar_and_window_writes() {
        let dir = temp_dir("prefs-future-writes");
        let store = PreferenceStore::new(&dir);
        std::fs::write(
            &store.path,
            r#"{"theme":"dark","workspaceSession":{"version":2,"tabs":[],"activeView":{"type":"home"},"closed":[],"x":1}}"#,
        )
        .unwrap();
        let before = std::fs::read(&store.path).unwrap();

        // SEC-01B / SEC-01C / SEC-01D / SEC-01E
        assert_eq!(
            store
                .update(|p| p.theme = ThemeMode::Light)
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(
            store.update(|p| p.locale = Locale::En).unwrap_err().code,
            "CONFLICT"
        );
        assert_eq!(
            store
                .update(|p| p.sidebar_collapsed = true)
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(
            store
                .update(|p| {
                    p.window_width = 1024;
                    p.window_height = 700;
                })
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(
            std::fs::read(&store.path).unwrap(),
            before,
            "未来版本 Session 字节必须保持不变"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn unknown_fields_survive_ordinary_writes() {
        let dir = temp_dir("prefs-unknown-fields");
        let store = PreferenceStore::new(&dir);
        std::fs::write(
            &store.path,
            r#"{"theme":"dark","vendorExtra":{"a":1},"workspaceSession":{"version":1,"tabs":[],"activeView":{"type":"home"},"closed":[],"sessionExtra":42}}"#,
        )
        .unwrap();
        store.update(|p| p.locale = Locale::En).unwrap();
        let raw: Value = serde_json::from_slice(&std::fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(raw["vendorExtra"]["a"], json!(1));
        assert_eq!(raw["workspaceSession"]["sessionExtra"], json!(42));
        assert_eq!(raw["locale"], json!("en"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn session_write_preserves_unknown_session_fields() {
        let dir = temp_dir("prefs-session-extra");
        let store = PreferenceStore::new(&dir);
        std::fs::write(
            &store.path,
            r#"{"workspaceSession":{"version":1,"tabs":[],"activeView":{"type":"home"},"closed":[],"sessionExtra":7}}"#,
        )
        .unwrap();
        store.save_session(&sample_session("abc")).unwrap();
        let raw: Value = serde_json::from_slice(&std::fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(raw["workspaceSession"]["sessionExtra"], json!(7));
        assert_eq!(raw["workspaceSession"]["tabs"][0]["entityId"], json!("abc"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn corrupt_file_is_preserved_before_overwrite() {
        let dir = temp_dir("prefs-corrupt-backup");
        let store = PreferenceStore::new(&dir);
        std::fs::write(&store.path, "{not json").unwrap();
        store.update(|p| p.theme = ThemeMode::Dark).unwrap();
        let backups: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(BACKUP_PREFIX)
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read(backups[0].path()).unwrap(), b"{not json");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn nested_extensions_survive_session_mutation_and_reopen() {
        let dir = temp_dir("prefs-nested-extension");
        let first = PreferenceStore::new(&dir);
        let mut a = sample_tab("first");
        let mut b = sample_tab("other");
        let ext = serde_json::json!({"nested": {"array": [null, {"keep": true}]}});
        a["extension"] = ext.clone();
        b["extension"] = ext.clone();
        let initial = serde_json::json!({
            "unknownRoot": ext, "workspaceSession": {
                "version": 1, "activeView": {"type": "home", "extension": ext},
                "tabs": [a, b], "closed": [], "extension": ext
            }
        });
        std::fs::write(&first.path, serde_json::to_vec(&initial).unwrap()).unwrap();
        let mut session = first.load_session().unwrap().session;
        session.tabs[0].title = "renamed".into();
        first
            .save_session(&serde_json::to_value(&session).unwrap())
            .unwrap();
        let reopened = PreferenceStore::new(&dir);
        assert_eq!(reopened.load_session().unwrap().session, session);
        let disk: Value = serde_json::from_slice(&std::fs::read(&reopened.path).unwrap()).unwrap();
        assert_eq!(disk["workspaceSession"]["tabs"][0]["extension"], ext);
        assert_eq!(
            disk["workspaceSession"]["tabs"][1],
            initial["workspaceSession"]["tabs"][1]
        );
        assert_eq!(disk["workspaceSession"]["activeView"]["extension"], ext);
        assert_eq!(disk["workspaceSession"]["extension"], ext);
        assert_eq!(disk["unknownRoot"], ext);
    }

    #[test]
    fn independent_stores_commit_different_fields_and_session_without_lost_updates() {
        let dir = temp_dir("prefs-independent-stores");
        let store = PreferenceStore::new(&dir);
        let raw = r#"{"external":{"nested":[{"sticky":true}]}}"#;
        fs::write(&store.path, raw).unwrap();
        let base = serde_json::to_value(store.load_session().unwrap().session).unwrap();
        let target = sample_session("concurrent");
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let writer = PreferenceStore::new(&dir);
                barrier.wait();
                writer.update(|prefs| prefs.locale = Locale::En).unwrap();
            });
            scope.spawn(|| {
                let writer = PreferenceStore::new(&dir.join("."));
                barrier.wait();
                writer
                    .update(|prefs| prefs.theme = ThemeMode::Dark)
                    .unwrap();
            });
            scope.spawn(|| {
                let writer = PreferenceStore::new(&dir);
                barrier.wait();
                writer.commit_session(&target, Some(&base)).unwrap();
            });
            barrier.wait();
        });
        let preferences = store.load().unwrap();
        assert_eq!(preferences.locale, Locale::En);
        assert_eq!(preferences.theme, ThemeMode::Dark);
        assert_eq!(
            preferences.workspace_session,
            workspace::parse_session(&target).unwrap()
        );
        let disk: Value = serde_json::from_slice(&fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(
            disk["external"],
            serde_json::from_str::<Value>(raw).unwrap()["external"]
        );
    }

    #[test]
    fn stale_session_writers_receive_conflict_and_can_reload_and_retry() {
        let dir = temp_dir("prefs-independent-session");
        let first = PreferenceStore::new(&dir);
        let second = PreferenceStore::new(&dir);
        let base = serde_json::to_value(first.load_session().unwrap().session).unwrap();
        let a = sample_session("writer-a");
        let b = sample_session("writer-b");
        let barrier = std::sync::Barrier::new(2);
        let (first_result, second_result) = std::thread::scope(|scope| {
            let one = scope.spawn(|| {
                barrier.wait();
                first.commit_session(&a, Some(&base))
            });
            barrier.wait();
            let two = second.commit_session(&b, Some(&base));
            (one.join().unwrap(), two)
        });
        let confirmed = match (&first_result, &second_result) {
            (Ok(session), Err(error)) | (Err(error), Ok(session)) => {
                assert_eq!(error.code, "CONFLICT");
                session
            }
            _ => panic!("exactly one stale transaction may win"),
        };
        let current = first.load_session().unwrap().session;
        assert_eq!(&current, confirmed);
        let mut updated = current.clone();
        updated.tabs[0].pinned = true;
        second
            .commit_session(
                &serde_json::to_value(&updated).unwrap(),
                Some(&serde_json::to_value(&current).unwrap()),
            )
            .unwrap();
        assert_eq!(first.load_session().unwrap().session, updated);
    }

    #[test]
    fn v1_clients_can_write_after_read_without_losing_concurrent_updates() {
        let dir = temp_dir("prefs-v1-request");
        let current = PreferenceStore::new(&dir);
        let stale = PreferenceStore::new(&dir);
        current.load_session().unwrap();
        stale.load_session().unwrap();
        current
            .commit_session(&sample_session("first"), None)
            .unwrap();
        let error = stale
            .commit_session(&sample_session("stale"), None)
            .unwrap_err();
        assert_eq!(error.code, "CONFLICT");
        assert_eq!(
            current.load_session().unwrap().session.tabs[0].entity_id,
            "first"
        );
        stale.load_session().unwrap();
        stale.commit_session(&sample_session("next"), None).unwrap();
        assert_eq!(
            current.load_session().unwrap().session.tabs[0].entity_id,
            "next"
        );
    }

    #[test]
    fn moving_tabs_into_and_out_of_closed_keeps_unknown_fields() {
        let dir = temp_dir("prefs-closed-extension");
        let store = PreferenceStore::new(&dir);
        let mut before = sample_session("move");
        before["tabs"][0]["extension"] = json!({"nested": ["retained"]});
        before["activeView"]["extension"] = json!({"keptAcrossVariants": true});
        fs::write(
            &store.path,
            serde_json::to_vec(&json!({"workspaceSession": before})).unwrap(),
        )
        .unwrap();
        let mut target = store.load_session().unwrap().session;
        target.closed = std::mem::take(&mut target.tabs);
        target.active_view = crate::contracts::ActiveView::Home;
        store
            .save_session(&serde_json::to_value(&target).unwrap())
            .unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(
            disk["workspaceSession"]["closed"][0]["extension"],
            before["tabs"][0]["extension"]
        );
        assert_eq!(
            disk["workspaceSession"]["activeView"]["extension"],
            before["activeView"]["extension"]
        );
        assert!(
            disk["workspaceSession"]["activeView"]
                .get("tabId")
                .is_none()
        );
        target.tabs = std::mem::take(&mut target.closed);
        store
            .save_session(&serde_json::to_value(&target).unwrap())
            .unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(
            disk["workspaceSession"]["tabs"][0]["extension"],
            before["tabs"][0]["extension"]
        );
    }

    #[test]
    fn closing_a_reopened_object_keeps_its_current_and_archived_extensions() {
        let dir = temp_dir("prefs-overlapping-closed-entry");
        let store = PreferenceStore::new(&dir);
        let mut before = sample_session("reopened");
        before["tabs"][0]["activeExtension"] = json!({"nested":[null, true]});
        let mut closed = sample_tab("reopened");
        closed["archivedExtension"] = json!({"historical": true});
        before["closed"] = json!([closed]);
        fs::write(
            &store.path,
            serde_json::to_vec(&json!({"workspaceSession": before})).unwrap(),
        )
        .unwrap();
        let mut target = store.load_session().unwrap().session;
        target.closed = std::mem::take(&mut target.tabs);
        target.active_view = crate::contracts::ActiveView::Home;
        store
            .save_session(&serde_json::to_value(&target).unwrap())
            .unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(&store.path).unwrap()).unwrap();
        let entry = &disk["workspaceSession"]["closed"][0];
        assert_eq!(
            entry["activeExtension"],
            before["tabs"][0]["activeExtension"]
        );
        assert_eq!(
            entry["archivedExtension"],
            before["closed"][0]["archivedExtension"]
        );
    }

    #[test]
    fn decimal_future_version_must_remain_byte_identical() {
        let dir = temp_dir("prefs-decimal-future");
        let store = PreferenceStore::new(&dir);
        let raw = br#"{"workspaceSession":{"version":2.0,"extension":{"keep":true}}}"#;
        fs::write(&store.path, raw).unwrap();
        assert!(store.load_session().unwrap().read_only);
        assert_eq!(
            store
                .update(|prefs| prefs.locale = Locale::En)
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(fs::read(&store.path).unwrap(), raw);
    }

    #[test]
    fn future_versions_are_protected_even_when_outside_float_precision() {
        for version in ["1.00000000000000000000001", "1e400"] {
            let dir = temp_dir("exact_future");
            let path = dir.join(FILE_NAME);
            let bytes =
                format!(r#"{{"workspaceSession":{{"version":{version}}},"theme":"light"}}"#);
            fs::write(&path, &bytes).unwrap();
            let store = PreferenceStore::new(&dir);
            assert!(store.load_session().unwrap().read_only, "{version}");
            assert!(store.update(|prefs| prefs.theme = ThemeMode::Dark).is_err());
            assert_eq!(fs::read_to_string(path).unwrap(), bytes);
        }
    }

    #[test]
    fn unknown_numbers_round_trip_without_precision_loss() {
        let dir = temp_dir("exact_extensions");
        let path = dir.join(FILE_NAME);
        let store = PreferenceStore::new(&dir);
        let original = r#"{"extensions":{"numbers":[18446744073709551616,0.1234567890123456789012345,1e400]}}"#;
        fs::write(&path, original).unwrap();
        store.update(|prefs| prefs.locale = Locale::En).unwrap();
        let after = fs::read_to_string(path).unwrap();
        for token in [
            "18446744073709551616",
            "0.1234567890123456789012345",
            "1e+400",
        ] {
            assert!(after.contains(token), "{token}: {after}");
        }
    }

    #[test]
    fn closing_an_overlapping_entry_preserves_disjoint_nested_extension_keys() {
        let dir = temp_dir("nested_overlap");
        let path = dir.join(FILE_NAME);
        let store = PreferenceStore::new(&dir);
        let mut original = sample_session("nested");
        let mut closed = original["tabs"][0].clone();
        closed["extension"] = json!({"nested":{"archived":[null, 3], "priority":"archived"}});
        original["tabs"][0]["extension"] =
            json!({"nested":{"active":{"value":true}, "priority":"active"}});
        original["closed"] = json!([closed]);
        fs::write(
            &path,
            serde_json::to_vec(&json!({"workspaceSession":original})).unwrap(),
        )
        .unwrap();
        let mut next = serde_json::to_value(store.load_session().unwrap().session).unwrap();
        next["closed"] = next["tabs"].take();
        next["tabs"] = json!([]);
        next["activeView"] = json!({"type":"home"});
        store.commit_session(&next, None).unwrap();
        let after: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(
            after["workspaceSession"]["closed"][0]["extension"]["nested"],
            json!({"archived":[null, 3], "active":{"value":true}, "priority":"active"})
        );
    }

    #[test]
    fn concurrent_updates_do_not_lose_writes() {
        use std::sync::Arc;
        let dir = temp_dir("prefs-concurrent");
        let store = Arc::new(PreferenceStore::new(&dir));
        let mut handles = Vec::new();
        for index in 0..4u32 {
            let store = Arc::clone(&store);
            handles.push(std::thread::spawn(move || {
                store
                    .update(|prefs| {
                        prefs.window_width = 1000 + index;
                        prefs.window_height = 900 + index;
                    })
                    .unwrap();
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }
        let prefs = store.load().unwrap();
        assert!((1000..1004).contains(&prefs.window_width));
        assert!((900..904).contains(&prefs.window_height));
        // 并发写入后文件仍是合法 JSON，无半写。
        let raw: Value = serde_json::from_slice(&std::fs::read(&store.path).unwrap()).unwrap();
        assert_eq!(raw["windowWidth"], json!(prefs.window_width));
        let _ = std::fs::remove_dir_all(dir);
    }
    #[test]
    fn accent_defaults_to_ink_and_roundtrips_all_presets() {
        let dir = temp_dir("prefs-accent");
        let store = PreferenceStore::new(&dir);
        assert_eq!(store.load().unwrap().accent, Accent::Ink);
        for accent in [Accent::Moss, Accent::Stone, Accent::Amber, Accent::Ink] {
            store.update(|prefs| prefs.accent = accent).unwrap();
            assert_eq!(store.load().unwrap().accent, accent);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn invalid_accent_falls_back_to_ink_and_keeps_other_fields() {
        let dir = temp_dir("prefs-accent-invalid");
        std::fs::write(
            dir.join(FILE_NAME),
            r#"{"accent":"neon","theme":"dark","locale":"en"}"#,
        )
        .unwrap();
        let prefs = PreferenceStore::new(&dir).load().unwrap();
        assert_eq!(prefs.accent, Accent::Ink);
        assert_eq!(prefs.theme, ThemeMode::Dark);
        assert_eq!(prefs.locale, Locale::En);
        let _ = std::fs::remove_dir_all(dir);
    }
}
