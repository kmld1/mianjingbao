//! 多资料库注册表（F18/F52）。
//!
//! - `libraries.json` 只保存本地路径索引、活动库指针与按库隔离的工作区会话快照；
//!   业务数据仍在各资料库自己的 SQLite 中。
//! - 稳定身份由数据库 `library_meta.libraryId` 决定，注册表只是缓存；
//!   路径上的库身份与注册记录不一致时拒绝打开，避免静默替换。
//! - 更高版本注册表只读，绝不覆盖未来字段；损坏文件先保留字节副本再重建。
//! - 所有写入走同目录临时文件 + 原子替换，并用旁路锁串行化。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::AppError;

pub const REGISTRY_VERSION: u32 = 1;
const FILE_NAME: &str = "libraries.json";

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at: String,
    pub last_opened_at: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryRegistry {
    pub version: u32,
    pub active_id: Option<String>,
    pub legacy_credential_library_id: Option<String>,
    pub libraries: Vec<LibraryRecord>,
    /// `libraryId -> WorkspaceSession` 原始 JSON。切换资料库时防止跨库标签泄漏。
    pub sessions: Map<String, Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for LibraryRegistry {
    fn default() -> Self {
        Self {
            version: REGISTRY_VERSION,
            active_id: None,
            legacy_credential_library_id: None,
            libraries: Vec::new(),
            sessions: Map::new(),
            extra: BTreeMap::new(),
        }
    }
}

impl LibraryRegistry {
    pub fn is_empty(&self) -> bool {
        self.libraries.is_empty()
    }

    pub fn active(&self) -> Option<&LibraryRecord> {
        self.active_id
            .as_ref()
            .and_then(|id| self.libraries.iter().find(|library| &library.id == id))
    }

    pub fn find_by_path(&self, path: &Path) -> Option<&LibraryRecord> {
        let path = path.to_string_lossy();
        self.libraries.iter().find(|library| library.path == path)
    }

    pub fn find_by_id(&self, id: &str) -> Option<&LibraryRecord> {
        self.libraries.iter().find(|library| library.id == id)
    }

    /// 按路径优先、身份其次合并记录。移动后的库不会产生重复条目；
    /// 数据库身份与注册记录冲突时以数据库为准并更新注册表。
    pub fn upsert(&mut self, id: &str, name: &str, path: &Path, now: &str) -> Result<(), AppError> {
        let path_text = path.to_string_lossy().to_string();
        let name = name.trim();
        if id.trim().is_empty() || path_text.is_empty() {
            return Err(AppError::validation("资料库身份与路径不能为空。"));
        }
        let by_path = self
            .libraries
            .iter()
            .position(|library| library.path == path_text);
        let by_id = self.libraries.iter().position(|library| library.id == id);
        match (by_path, by_id) {
            (Some(path_index), Some(id_index)) if path_index != id_index => {
                // 路径记录与身份记录指向不同条目：拒绝猜测，避免把两个库合并。
                return Err(AppError::conflict(
                    "资料库路径与身份记录冲突，请检查注册表或重新添加。",
                ));
            }
            (Some(index), _) => {
                self.libraries[index].id = id.to_string();
                if !name.is_empty() {
                    self.libraries[index].name = name.to_string();
                }
                self.libraries[index].last_opened_at = Some(now.to_string());
                if self.libraries[index].created_at.is_empty() {
                    self.libraries[index].created_at = now.to_string();
                }
                self.active_id = Some(id.to_string());
            }
            (None, Some(index)) => {
                self.libraries[index].path = path_text;
                if !name.is_empty() {
                    self.libraries[index].name = name.to_string();
                }
                self.libraries[index].last_opened_at = Some(now.to_string());
                if self.libraries[index].created_at.is_empty() {
                    self.libraries[index].created_at = now.to_string();
                }
                self.active_id = Some(id.to_string());
            }
            (None, None) => {
                self.libraries.push(LibraryRecord {
                    id: id.to_string(),
                    name: name.to_string(),
                    path: path_text,
                    created_at: now.to_string(),
                    last_opened_at: Some(now.to_string()),
                    extra: BTreeMap::new(),
                });
                self.active_id = Some(id.to_string());
            }
        }
        Ok(())
    }

    pub fn set_active(&mut self, id: &str, now: &str) -> Result<(), AppError> {
        let record = self
            .libraries
            .iter_mut()
            .find(|library| library.id == id)
            .ok_or_else(|| AppError::new("LIBRARY_NOT_FOUND", "资料库记录不存在。"))?;
        record.last_opened_at = Some(now.to_string());
        self.active_id = Some(id.to_string());
        Ok(())
    }

    pub fn snapshot_session(&mut self, library_id: &str, session: Option<Value>) {
        if let Some(session) = session {
            self.sessions.insert(library_id.to_string(), session);
        }
    }

    pub fn session_for(&self, library_id: &str) -> Option<Value> {
        self.sessions.get(library_id).cloned()
    }

    /// 投影到 UI：不暴露会话快照。
    pub fn summaries(&self) -> Vec<LibrarySummary> {
        self.libraries
            .iter()
            .map(|library| LibrarySummary {
                id: library.id.clone(),
                name: library.name.clone(),
                path: library.path.clone(),
                created_at: library.created_at.clone(),
                last_opened_at: library.last_opened_at.clone(),
                active: self.active_id.as_deref() == Some(library.id.as_str()),
                exists: Path::new(&library.path).is_dir(),
                available: Path::new(&library.path)
                    .join(crate::db::DEFAULT_DATABASE_FILE)
                    .is_file()
                    || Path::new(&library.path)
                        .join(crate::db::LIBRARY_POINTER_FILE)
                        .is_file(),
            })
            .collect()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at: String,
    pub last_opened_at: Option<String>,
    pub active: bool,
    pub exists: bool,
    pub available: bool,
}

pub struct LibraryRegistryStore {
    path: PathBuf,
}

impl LibraryRegistryStore {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(FILE_NAME),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 读取注册表。损坏文件先保留原始字节，再返回空注册表；
    /// 未来版本返回错误且不写入，避免破坏更新版本的数据。
    pub fn load(&self) -> Result<LibraryRegistry, AppError> {
        let raw = match fs::read(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(LibraryRegistry::default());
            }
            Err(error) => return Err(error.into()),
        };
        let parsed = serde_json::from_slice::<LibraryRegistry>(&raw);
        match parsed {
            Ok(registry) if registry.version > REGISTRY_VERSION => Err(AppError::new(
                "LIBRARY_REGISTRY_NEWER",
                "资料库注册表由更高版本的面经宝创建，本程序不会覆盖。",
            )
            .with_details(serde_json::json!({
                "registryVersion": registry.version,
                "appVersion": REGISTRY_VERSION
            }))),
            Ok(mut registry) => {
                registry.version = REGISTRY_VERSION;
                Ok(registry)
            }
            Err(_) => {
                let backup = self
                    .path
                    .with_file_name(format!("{FILE_NAME}.corrupt-{}", uuid::Uuid::new_v4()));
                fs::write(&backup, &raw)?;
                Ok(LibraryRegistry::default())
            }
        }
    }

    pub fn save(&self, registry: &LibraryRegistry) -> Result<(), AppError> {
        if registry.version > REGISTRY_VERSION {
            return Err(AppError::new(
                "LIBRARY_REGISTRY_NEWER",
                "资料库注册表由更高版本创建，本程序不会覆盖。",
            ));
        }
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let _lease = crate::durability::lock(&self.path.with_extension("lock"), true)?;
        let serialized = serde_json::to_vec_pretty(registry)
            .map_err(|_| AppError::internal("资料库注册表序列化失败。"))?;
        crate::durability::atomic_write(&self.path, &serialized)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("mjb-registry-{label}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn upsert_is_idempotent_and_updates_moved_path() {
        let mut registry = LibraryRegistry::default();
        let now = "2026-01-01T00:00:00.000+00:00";
        registry
            .upsert("lib-a", "A", Path::new("C:\\a"), now)
            .unwrap();
        registry
            .upsert("lib-b", "B", Path::new("C:\\b"), now)
            .unwrap();
        assert_eq!(registry.libraries.len(), 2);
        assert_eq!(registry.active_id.as_deref(), Some("lib-b"));

        registry
            .upsert("lib-a", "A moved", Path::new("C:\\a2"), now)
            .unwrap();
        assert_eq!(registry.libraries.len(), 2);
        let moved = registry.find_by_id("lib-a").unwrap();
        assert_eq!(moved.path, "C:\\a2");
        assert_eq!(moved.name, "A moved");
        assert!(registry.find_by_path(Path::new("C:\\a")).is_none());
    }

    #[test]
    fn registry_roundtrips_sessions_and_survives_corruption() {
        let data = temp_dir("roundtrip");
        let store = LibraryRegistryStore::new(&data);
        let mut registry = LibraryRegistry::default();
        registry
            .upsert(
                "lib-a",
                "A",
                Path::new("C:\\a"),
                "2026-01-01T00:00:00.000+00:00",
            )
            .unwrap();
        registry.snapshot_session("lib-a", Some(serde_json::json!({"version": 1})));
        store.save(&registry).unwrap();
        let loaded = store.load().unwrap();
        assert_eq!(loaded.active_id.as_deref(), Some("lib-a"));
        assert_eq!(
            loaded.session_for("lib-a"),
            Some(serde_json::json!({"version": 1}))
        );

        fs::write(store.path(), b"{not json").unwrap();
        let recovered = store.load().unwrap();
        assert!(recovered.is_empty());
        let preserved = fs::read_dir(&data)
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"));
        assert!(preserved, "损坏注册表应保留字节副本");
        let _ = fs::remove_dir_all(data);
    }

    #[test]
    fn future_registry_is_rejected_without_writing() {
        let data = temp_dir("future");
        let store = LibraryRegistryStore::new(&data);
        fs::write(store.path(), br#"{"version":99,"libraries":[]}"#).unwrap();
        let error = store.load().unwrap_err();
        assert_eq!(error.code, "LIBRARY_REGISTRY_NEWER");
        assert_eq!(
            fs::read(store.path()).unwrap(),
            br#"{"version":99,"libraries":[]}"#
        );
        let future = LibraryRegistry {
            version: 2,
            ..LibraryRegistry::default()
        };
        assert_eq!(
            store.save(&future).unwrap_err().code,
            "LIBRARY_REGISTRY_NEWER"
        );
        let _ = fs::remove_dir_all(data);
    }
}
