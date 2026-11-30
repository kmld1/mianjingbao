//! IPC 契约（Rust 侧）。
//!
//! 必须与 `packages/contracts/src/index.ts` 逐字段一致。
//! 序列化统一 camelCase；契约版本变更时同步修改两处并补测试。

use serde::{Deserialize, Serialize};

/// 契约版本。与 TypeScript 侧 `CONTRACT_VERSION` 保持一致。
pub const CONTRACT_VERSION: &str = "mjb-next/1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub tauri_version: String,
    pub platform: String,
    pub arch: String,
    pub contract_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    /// "ok" | "degraded"
    pub status: String,
    /// "ready" | "not_initialized" | "error"
    pub database: String,
    pub data_dir: Option<String>,
    pub checked_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThemePreference {
    pub mode: ThemeMode,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Locale {
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en")]
    En,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalePreference {
    pub locale: Locale,
}

/// F41：受约束的品牌强调色；只映射到既有 Design Token 色值。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Accent {
    Ink,
    Moss,
    Stone,
    Amber,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccentPreference {
    pub accent: Accent,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowLayout {
    pub sidebar_collapsed: bool,
    pub width: u32,
    pub height: u32,
}

/* ------------------------------------------------------------ 工作区会话 */

/// 权威定义见 `docs/design/MJB_UNIFIED_APP_CHROME_SPEC.md` §16 与
/// `packages/contracts/src/workspace.ts`。两处必须逐字段一致。
pub const WORKSPACE_SESSION_VERSION: u32 = 1;
pub const MAX_OBJECT_TABS: usize = 9;
pub const MAX_CLOSED_TABS: usize = 9;
pub const MAX_TITLE_LENGTH: usize = 120;
pub const MAX_ENTITY_ID_LENGTH: usize = 128;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ObjectTabKind {
    Case,
    Resume,
    Jd,
    Analysis,
    Interview,
    Training,
    Report,
}

impl ObjectTabKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Case => "case",
            Self::Resume => "resume",
            Self::Jd => "jd",
            Self::Analysis => "analysis",
            Self::Interview => "interview",
            Self::Training => "training",
            Self::Report => "report",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "case" => Self::Case,
            "resume" => Self::Resume,
            "jd" => Self::Jd,
            "analysis" => Self::Analysis,
            "interview" => Self::Interview,
            "training" => Self::Training,
            "report" => Self::Report,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SectionKey {
    Mission,
    Preparation,
    Assets,
    About,
    Interview,
    Training,
    Growth,
    Gap,
    Activity,
    Achievements,
    History,
    Library,
    Audit,
    Settings,
}

impl SectionKey {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mission => "mission",
            Self::Preparation => "preparation",
            Self::Assets => "assets",
            Self::About => "about",
            Self::Interview => "interview",
            Self::Training => "training",
            Self::Growth => "growth",
            Self::Gap => "gap",
            Self::Activity => "activity",
            Self::Achievements => "achievements",
            Self::History => "history",
            Self::Library => "library",
            Self::Audit => "audit",
            Self::Settings => "settings",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "mission" => Self::Mission,
            "preparation" => Self::Preparation,
            "assets" => Self::Assets,
            "about" => Self::About,
            "interview" => Self::Interview,
            "training" => Self::Training,
            "growth" => Self::Growth,
            "gap" => Self::Gap,
            "activity" => Self::Activity,
            "achievements" => Self::Achievements,
            "history" => Self::History,
            "library" => Self::Library,
            "audit" => Self::Audit,
            "settings" => Self::Settings,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTab {
    /// 必须等于 `{kind}:{entityId}`。
    pub id: String,
    pub kind: ObjectTabKind,
    pub entity_id: String,
    pub title: String,
    pub route: String,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ActiveView {
    Home,
    Section {
        key: SectionKey,
    },
    Tab {
        #[serde(rename = "tabId")]
        tab_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSession {
    pub version: u32,
    pub tabs: Vec<WorkspaceTab>,
    pub active_view: ActiveView,
    pub closed: Vec<WorkspaceTab>,
}

impl Default for WorkspaceSession {
    fn default() -> Self {
        Self {
            version: WORKSPACE_SESSION_VERSION,
            tabs: Vec::new(),
            active_view: ActiveView::Home,
            closed: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceSessionStatus {
    Ok,
    RecoveredMissing,
    RecoveredCorrupt,
    RecoveredUnsupportedVersion,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSessionLoad {
    pub session: WorkspaceSession,
    pub status: WorkspaceSessionStatus,
    pub read_only: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_serializes_camel_case() {
        let info = AppInfo {
            name: "面经宝".into(),
            version: "0.1.0".into(),
            tauri_version: "2".into(),
            platform: "windows".into(),
            arch: "x86_64".into(),
            contract_version: CONTRACT_VERSION.into(),
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("\"tauriVersion\""));
        assert!(json.contains("\"contractVersion\":\"mjb-next/1\""));
    }

    #[test]
    fn theme_mode_serializes_lowercase() {
        assert_eq!(
            serde_json::to_string(&ThemeMode::System).unwrap(),
            "\"system\""
        );
        assert_eq!(serde_json::to_string(&ThemeMode::Dark).unwrap(), "\"dark\"");
    }

    #[test]
    fn locale_keeps_bcp47_tag() {
        assert_eq!(serde_json::to_string(&Locale::ZhCn).unwrap(), "\"zh-CN\"");
    }

    #[test]
    fn active_view_uses_tagged_union() {
        assert_eq!(
            serde_json::to_string(&ActiveView::Home).unwrap(),
            "{\"type\":\"home\"}"
        );
        assert_eq!(
            serde_json::to_string(&ActiveView::Section {
                key: SectionKey::Library
            })
            .unwrap(),
            "{\"type\":\"section\",\"key\":\"library\"}"
        );
        assert_eq!(
            serde_json::to_string(&ActiveView::Tab {
                tab_id: "resume:abc".into()
            })
            .unwrap(),
            "{\"type\":\"tab\",\"tabId\":\"resume:abc\"}"
        );
    }

    #[test]
    fn workspace_session_default_is_home() {
        let session = WorkspaceSession::default();
        assert_eq!(session.version, WORKSPACE_SESSION_VERSION);
        assert!(session.tabs.is_empty());
        assert_eq!(session.active_view, ActiveView::Home);
        assert!(session.closed.is_empty());
    }

    #[test]
    fn workspace_tab_serializes_camel_case() {
        let tab = WorkspaceTab {
            id: "jd:abc".into(),
            kind: ObjectTabKind::Jd,
            entity_id: "abc".into(),
            title: "岗位".into(),
            route: "/jd/abc".into(),
            pinned: false,
        };
        let json = serde_json::to_string(&tab).unwrap();
        assert!(json.contains("\"entityId\":\"abc\""));
    }
}
