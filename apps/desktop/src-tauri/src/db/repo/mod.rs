//! G2 Repository 层：只做参数化 SQL 与行映射，不承载产品规则之外的判断。

use sqlx::Row;

pub mod ai_log;
pub mod analysis;
pub mod assets;
pub mod audit;
pub mod career;
pub mod case;
pub mod config;
pub mod draft;
pub mod event_log;
pub mod feedback;
pub mod gap;
pub mod history;
pub mod insights;
pub mod interview;
pub mod jd;
pub mod memory;
pub mod mission;
pub mod report;
pub mod resume;
pub mod role_task;
pub mod search;
pub mod training;

/// 软删除/查询统一使用的所有者 ID。新库只有单本地所有者。
pub const OWNER_ID: &str = "local_owner";

pub(crate) fn excerpt(content: &str, limit: usize) -> String {
    let normalized: String = content
        .chars()
        .map(|ch| {
            if ch == '\n' || ch == '\r' || ch == '\t' {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let mut out: String = normalized.chars().take(limit).collect();
    if normalized.chars().count() > limit {
        out.push('…');
    }
    out
}

/// LIKE 查询参数转义（配合 `ESCAPE '\'` 使用），防止通配符注入。
pub(crate) fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// SQLite 布尔（0/1）转 bool。查询中已用 CHECK 约束，异常值视为 false。
pub(crate) fn to_bool(value: i64) -> bool {
    value != 0
}

/// 读取可空文本列。
///
/// SQLx 0.9 的 SQLite `String` 解码会把 NULL 读成空串；可空列必须显式按
/// `Option<String>` 解码，否则 `deleted_at IS NULL` 会被误判为已删除。
pub(crate) fn opt_string(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(column).ok().flatten()
}

/// 读取可空整数列（同理避免 NULL 被解码为 0）。
pub(crate) fn opt_i64(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<i64> {
    row.try_get::<Option<i64>, _>(column).ok().flatten()
}
