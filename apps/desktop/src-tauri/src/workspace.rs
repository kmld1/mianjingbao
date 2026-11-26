//! 工作区会话校验（Rust 独立实现）。
//!
//! 权威契约：`docs/design/MJB_UNIFIED_APP_CHROME_SPEC.md` §16.4。
//! **不得**依赖前端 guard；非法数据一律 `VALIDATION_ERROR` + `details.reason`，且不写入。
//!
//! 原因码与 `packages/contracts/src/workspace.ts` 的
//! `WORKSPACE_VALIDATION_REASONS` 保持逐字一致。

use serde_json::{Map, Value};
use std::cmp::Ordering;

use crate::contracts::{
    ActiveView, MAX_CLOSED_TABS, MAX_ENTITY_ID_LENGTH, MAX_OBJECT_TABS, MAX_TITLE_LENGTH,
    ObjectTabKind, SectionKey, WORKSPACE_SESSION_VERSION, WorkspaceSession, WorkspaceTab,
};
use crate::error::AppError;

/// 会话在磁盘上的形态分类（SEC-01 / OAP-08）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionShape {
    /// 没有 `workspaceSession` 字段。
    Absent,
    /// `version == 1`。
    Version1,
    /// `version > 1`：更高版本写入的数据，禁止覆盖。
    Future,
    /// 存在但无法解释（非对象、version 非数字或 < 1）。
    Unknown,
}

pub fn classify_session(value: Option<&Value>) -> SessionShape {
    let Some(value) = value else {
        return SessionShape::Absent;
    };
    let Some(object) = value.as_object() else {
        return SessionShape::Unknown;
    };
    match object
        .get("version")
        .and_then(Value::as_number)
        .map(compare_with_v1)
    {
        Some(Ordering::Equal) => SessionShape::Version1,
        Some(Ordering::Greater) => SessionShape::Future,
        _ => SessionShape::Unknown,
    }
}

// A valid JSON number can be beyond f64's range or round to 1. Neither should
// allow an older app to overwrite a document with a greater version.
fn compare_with_v1(version: &serde_json::Number) -> Ordering {
    let text = version.to_string();
    if text.starts_with('-') {
        return Ordering::Less;
    }
    let (mantissa, exponent) = text.split_once(['e', 'E']).unwrap_or((&text, "0"));
    let exponent = exponent.parse::<i64>().unwrap_or_else(|_| {
        if exponent.starts_with('-') {
            i64::MIN
        } else {
            i64::MAX
        }
    });
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = whole.bytes().chain(fraction.bytes());
    let Some(first) = digits.clone().position(|digit| digit != b'0') else {
        return Ordering::Less;
    };
    let decimal_position = (whole.len() as i64 - first as i64).saturating_add(exponent);
    if decimal_position != 1 {
        return decimal_position.cmp(&1);
    }
    let mut significant = digits.skip(first);
    if significant.next() == Some(b'1') && significant.all(|digit| digit == b'0') {
        Ordering::Equal
    } else {
        Ordering::Greater
    }
}

fn reject(reason: &str, field: &str) -> AppError {
    AppError::validation("工作区数据校验失败，已拒绝写入。").with_details(serde_json::json!({
        "reason": reason,
        "field": field,
    }))
}

fn is_entity_id(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= MAX_ENTITY_ID_LENGTH
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// 解析 canonical 对象路由 `/kind/entityId`。
///
/// 拒绝：外部 URL、协议、路径遍历、反斜杠、查询串、片段、百分号编码（含双重编码）、
/// 空段与多余段。
pub fn parse_object_route(route: &str) -> Option<(ObjectTabKind, String)> {
    if route.is_empty() || route.len() > 256 {
        return None;
    }
    if route.contains("://")
        || route.contains("..")
        || route.contains('\\')
        || route.contains('?')
        || route.contains('#')
        || route.contains('%')
        || route.contains("//")
    {
        return None;
    }
    let rest = route.strip_prefix('/')?;
    let mut segments = rest.split('/');
    let kind = ObjectTabKind::parse(segments.next()?)?;
    let entity_id = segments.next()?;
    if segments.next().is_some() || !is_entity_id(entity_id) {
        return None;
    }
    Some((kind, entity_id.to_string()))
}

fn parse_tab(value: &Value, field: &str) -> Result<WorkspaceTab, AppError> {
    let tab = value
        .as_object()
        .ok_or_else(|| reject("tab.not_object", field))?;

    let kind_raw = tab
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| reject("tab.kind_invalid", &format!("{field}.kind")))?;
    let kind = ObjectTabKind::parse(kind_raw)
        .ok_or_else(|| reject("tab.kind_invalid", &format!("{field}.kind")))?;

    let entity_id = tab
        .get("entityId")
        .and_then(Value::as_str)
        .filter(|value| is_entity_id(value))
        .ok_or_else(|| reject("tab.entity_id_invalid", &format!("{field}.entityId")))?
        .to_string();

    let expected_id = format!("{}:{}", kind.as_str(), entity_id);
    let id = tab
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| reject("tab.id_mismatch", &format!("{field}.id")))?;
    if id != expected_id {
        return Err(reject("tab.id_mismatch", &format!("{field}.id")));
    }

    let title = tab
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.chars().count() <= MAX_TITLE_LENGTH)
        .ok_or_else(|| reject("tab.title_invalid", &format!("{field}.title")))?
        .to_string();

    let route = tab
        .get("route")
        .and_then(Value::as_str)
        .ok_or_else(|| reject("tab.route_invalid", &format!("{field}.route")))?;
    let (route_kind, route_id) = parse_object_route(route)
        .ok_or_else(|| reject("tab.route_invalid", &format!("{field}.route")))?;
    if route_kind != kind {
        return Err(reject("tab.route_kind_mismatch", &format!("{field}.route")));
    }
    if route_id != entity_id {
        return Err(reject("tab.route_id_mismatch", &format!("{field}.route")));
    }

    let pinned = tab
        .get("pinned")
        .and_then(Value::as_bool)
        .ok_or_else(|| reject("tab.pinned_invalid", &format!("{field}.pinned")))?;

    Ok(WorkspaceTab {
        id: expected_id,
        kind,
        entity_id,
        title,
        route: route.to_string(),
        pinned,
    })
}

fn parse_active_view(value: Option<&Value>, tab_ids: &[String]) -> Result<ActiveView, AppError> {
    let view = value
        .and_then(Value::as_object)
        .ok_or_else(|| reject("session.active_view_invalid", "activeView"))?;
    match view.get("type").and_then(Value::as_str) {
        Some("home") => Ok(ActiveView::Home),
        Some("section") => {
            let key = view
                .get("key")
                .and_then(Value::as_str)
                .and_then(SectionKey::parse)
                .ok_or_else(|| reject("active_view.section_invalid", "activeView.key"))?;
            Ok(ActiveView::Section { key })
        }
        Some("tab") => {
            let tab_id = view
                .get("tabId")
                .and_then(Value::as_str)
                .ok_or_else(|| reject("active_view.tab_missing", "activeView.tabId"))?;
            if !tab_ids.iter().any(|id| id == tab_id) {
                return Err(reject("active_view.tab_missing", "activeView.tabId"));
            }
            Ok(ActiveView::Tab {
                tab_id: tab_id.to_string(),
            })
        }
        Some(_) => Err(reject("active_view.type_invalid", "activeView.type")),
        None => Err(reject("session.active_view_invalid", "activeView")),
    }
}

/// 严格校验一个 `workspaceSession` JSON 值。
pub fn parse_session(value: &Value) -> Result<WorkspaceSession, AppError> {
    let object = value
        .as_object()
        .ok_or_else(|| reject("session.not_object", "session"))?;

    if classify_session(Some(value)) != SessionShape::Version1 {
        return Err(reject("session.version_invalid", "version"));
    }

    let tabs_raw = object
        .get("tabs")
        .and_then(Value::as_array)
        .ok_or_else(|| reject("session.tabs_invalid", "tabs"))?;
    let closed_raw = object
        .get("closed")
        .and_then(Value::as_array)
        .ok_or_else(|| reject("session.closed_invalid", "closed"))?;
    if tabs_raw.len() > MAX_OBJECT_TABS {
        return Err(reject("tabs.too_many", "tabs"));
    }
    if closed_raw.len() > MAX_CLOSED_TABS {
        return Err(reject("closed.too_many", "closed"));
    }

    let mut tabs = Vec::with_capacity(tabs_raw.len());
    for (index, raw) in tabs_raw.iter().enumerate() {
        let tab = parse_tab(raw, &format!("tabs[{index}]"))?;
        if tabs
            .iter()
            .any(|existing: &WorkspaceTab| existing.id == tab.id)
        {
            return Err(reject("tab.id_duplicate", &format!("tabs[{index}].id")));
        }
        tabs.push(tab);
    }

    let mut closed = Vec::with_capacity(closed_raw.len());
    for (index, raw) in closed_raw.iter().enumerate() {
        closed.push(parse_tab(raw, &format!("closed[{index}]"))?);
    }

    let tab_ids: Vec<String> = tabs.iter().map(|tab| tab.id.clone()).collect();
    let active_view = parse_active_view(object.get("activeView"), &tab_ids)?;

    Ok(WorkspaceSession {
        version: WORKSPACE_SESSION_VERSION,
        tabs,
        active_view,
        closed,
    })
}

/// Merge only a verified v1 document. Unknown values stay opaque and are
/// associated with the same object identity, including across close / reopen.
pub fn merge_session_object(existing: Option<&Value>, session: &WorkspaceSession) -> Value {
    let mut merged = existing
        .filter(|value| parse_session(value).is_ok())
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let tabs = merge_entries(
        merged.get("tabs"),
        merged.get("closed"),
        &session.tabs,
        &session.closed,
    );
    let closed = merge_entries(
        merged.get("closed"),
        merged.get("tabs"),
        &session.closed,
        &session.tabs,
    );
    let mut active = merged
        .get("activeView")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    // Remove fields belonging to the preceding discriminated variant.
    for field in ["type", "key", "tabId"] {
        active.remove(field);
    }
    active.extend(known_fields(&session.active_view));
    merged.insert("version".into(), Value::from(session.version));
    merged.insert("tabs".into(), Value::Array(tabs));
    merged.insert("closed".into(), Value::Array(closed));
    merged.insert("activeView".into(), Value::Object(active));
    Value::Object(merged)
}

fn known_fields(value: &impl serde::Serialize) -> Map<String, Value> {
    match serde_json::to_value(value).expect("serializable workspace contract") {
        Value::Object(fields) => fields,
        _ => unreachable!("workspace contract must serialize as an object"),
    }
}

fn merge_entries(
    previous: Option<&Value>,
    other: Option<&Value>,
    entries: &[WorkspaceTab],
    other_entries: &[WorkspaceTab],
) -> Vec<Value> {
    let objects =
        |value: Option<&Value>| value.and_then(Value::as_array).cloned().unwrap_or_default();
    let mut previous = objects(previous);
    let other = objects(other);
    entries
        .iter()
        .map(|entry| {
            let same_id = |value: &Value| value["id"].as_str() == Some(entry.id.as_str());
            let mut fields = previous
                .iter()
                .position(same_id)
                .map(|index| previous.remove(index))
                .and_then(|value| match value {
                    Value::Object(fields) => Some(fields),
                    _ => None,
                })
                .unwrap_or_default();
            // A closed copy can coexist with an open tab of the same object.
            // If that tab moved, keep both sets of extension keys and let the
            // moved copy take precedence for fields they share.
            if fields.is_empty() || !other_entries.iter().any(|tab| tab.id == entry.id) {
                let from_other = other
                    .iter()
                    .find(|value| same_id(value))
                    .and_then(Value::as_object);
                if let Some(extension) = from_other {
                    merge_extension_fields(&mut fields, extension);
                }
            }
            fields.extend(known_fields(entry));
            Value::Object(fields)
        })
        .collect()
}

fn merge_extension_fields(target: &mut Map<String, Value>, source: &Map<String, Value>) {
    for (key, value) in source {
        match (target.get_mut(key), value) {
            (Some(Value::Object(target)), Value::Object(source)) => {
                merge_extension_fields(target, source);
            }
            _ => {
                target.insert(key.clone(), value.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tab(kind: &str, entity: &str, route: &str) -> Value {
        json!({
            "id": format!("{kind}:{entity}"),
            "kind": kind,
            "entityId": entity,
            "title": "标题",
            "route": route,
            "pinned": false,
        })
    }

    fn session(tabs: Value) -> Value {
        json!({ "version": 1, "tabs": tabs, "activeView": { "type": "home" }, "closed": [] })
    }

    fn reason(err: &AppError) -> String {
        err.details
            .as_ref()
            .and_then(|details| details.get("reason"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    }

    #[test]
    fn canonical_route_accepts_all_kinds() {
        for kind in [
            "case",
            "resume",
            "jd",
            "analysis",
            "interview",
            "training",
            "report",
        ] {
            let route = format!("/{kind}/abc_1");
            let parsed = parse_object_route(&route).expect("canonical route");
            assert_eq!(parsed.0.as_str(), kind);
            assert_eq!(parsed.1, "abc_1");
        }
    }

    #[test]
    fn identity_kind_mismatch_is_rejected() {
        let value = session(json!([tab("resume", "abc", "/jd/abc")]));
        let err = parse_session(&value).unwrap_err();
        assert_eq!(err.code, "VALIDATION_ERROR");
        assert_eq!(reason(&err), "tab.route_kind_mismatch");
    }

    #[test]
    fn identity_entity_mismatch_is_rejected() {
        let value = session(json!([tab("resume", "abc", "/resume/xyz")]));
        let err = parse_session(&value).unwrap_err();
        assert_eq!(reason(&err), "tab.route_id_mismatch");
    }

    #[test]
    fn identity_id_mismatch_is_rejected() {
        let mut bad = tab("resume", "abc", "/resume/abc");
        bad["id"] = json!("resume:xyz");
        let err = parse_session(&session(json!([bad]))).unwrap_err();
        assert_eq!(reason(&err), "tab.id_mismatch");
    }

    #[test]
    fn malicious_routes_are_rejected() {
        for route in [
            "https://evil.example/resume/abc",
            "javascript://alert",
            "/resume/../../etc",
            "/resume/a%2Fb",
            "/resume/a%252Fb",
            "/resume/a?x=1",
            "/resume/a#frag",
            "//resume/abc",
            "/resume/abc/extra",
            "C:\\resume\\abc",
        ] {
            let err = parse_session(&session(json!([tab("resume", "abc", route)]))).unwrap_err();
            assert_eq!(
                reason(&err),
                "tab.route_invalid",
                "route should be rejected: {route}"
            );
        }
    }

    #[test]
    fn same_entity_different_kind_are_distinct() {
        let value = session(json!([
            tab("resume", "abc", "/resume/abc"),
            tab("jd", "abc", "/jd/abc"),
        ]));
        let parsed = parse_session(&value).unwrap();
        assert_eq!(parsed.tabs.len(), 2);
        assert_ne!(parsed.tabs[0].id, parsed.tabs[1].id);
    }

    #[test]
    fn duplicate_object_is_rejected() {
        let value = session(json!([
            tab("resume", "abc", "/resume/abc"),
            tab("resume", "abc", "/resume/abc"),
        ]));
        let err = parse_session(&value).unwrap_err();
        assert_eq!(reason(&err), "tab.id_duplicate");
    }

    #[test]
    fn tab_limit_is_enforced() {
        let tabs: Vec<Value> = (0..10)
            .map(|index| tab("resume", &format!("e{index}"), &format!("/resume/e{index}")))
            .collect();
        let err = parse_session(&session(json!(tabs))).unwrap_err();
        assert_eq!(reason(&err), "tabs.too_many");
    }

    #[test]
    fn nine_tabs_pass() {
        let tabs: Vec<Value> = (0..9)
            .map(|index| tab("resume", &format!("e{index}"), &format!("/resume/e{index}")))
            .collect();
        assert_eq!(parse_session(&session(json!(tabs))).unwrap().tabs.len(), 9);
    }

    #[test]
    fn active_tab_must_exist() {
        let value = json!({
            "version": 1,
            "tabs": [],
            "activeView": { "type": "tab", "tabId": "resume:missing" },
            "closed": []
        });
        assert_eq!(
            reason(&parse_session(&value).unwrap_err()),
            "active_view.tab_missing"
        );
    }

    #[test]
    fn unknown_section_is_rejected() {
        let value = json!({
            "version": 1,
            "tabs": [],
            "activeView": { "type": "section", "key": "admin" },
            "closed": []
        });
        assert_eq!(
            reason(&parse_session(&value).unwrap_err()),
            "active_view.section_invalid"
        );
    }

    #[test]
    fn version_two_is_classified_as_future() {
        let value =
            json!({ "version": 2, "tabs": [], "activeView": { "type": "home" }, "closed": [] });
        assert_eq!(classify_session(Some(&value)), SessionShape::Future);
    }

    #[test]
    fn malformed_shapes_are_unknown() {
        assert_eq!(classify_session(None), SessionShape::Absent);
        assert_eq!(classify_session(Some(&json!("x"))), SessionShape::Unknown);
        assert_eq!(classify_session(Some(&json!({}))), SessionShape::Unknown);
        assert_eq!(
            classify_session(Some(&json!({ "version": "2" }))),
            SessionShape::Unknown
        );
    }

    #[test]
    fn merge_preserves_unknown_session_fields() {
        let existing = json!({
            "version": 1,
            "tabs": [],
            "activeView": { "type": "home" },
            "closed": [],
            "futureField": { "keep": true }
        });
        let merged = merge_session_object(Some(&existing), &WorkspaceSession::default());
        assert_eq!(merged["futureField"]["keep"], json!(true));
        assert_eq!(merged["version"], json!(1));
    }

    #[test]
    fn merge_drops_future_session_untouched_semantics() {
        // Future 形态不被合并，由上层拒绝写入；这里只保证不会误合并。
        let existing = json!({ "version": 2, "futureField": 1 });
        let merged = merge_session_object(Some(&existing), &WorkspaceSession::default());
        assert!(merged.get("futureField").is_none());
    }
    #[test]
    fn shared_unicode_title_vectors_match_typescript() {
        let raw = include_str!("../../../../packages/contracts/test-vectors/workspace-titles.json");
        let vectors: Vec<Value> = serde_json::from_str(raw).unwrap();
        for vector in vectors {
            let character = vector["character"].as_str().unwrap();
            let repeat = vector["repeat"].as_u64().unwrap() as usize;
            let mut tab = tab("resume", "unicode", "/resume/unicode");
            tab["title"] = json!(character.repeat(repeat));
            let session = json!({
                "version": 1, "tabs": [tab], "activeView": {"type": "home"}, "closed": []
            });
            assert_eq!(
                parse_session(&session).is_ok(),
                vector["valid"].as_bool().unwrap(),
                "{}",
                vector["name"]
            );
        }
    }
}
