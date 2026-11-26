//! 旧资料库结构化投影：从 `legacy_archive` 复制到 0007 准备资产表。
//!
//! 只读旧归档、幂等写入；不删除归档行，不覆盖用户在新版中修改过的同 ID 记录。

use serde_json::{Map, Value, json};
use sqlx::Row;
use sqlx::{Sqlite, Transaction};

use crate::db::now_iso;
use crate::error::AppError;

use super::map_sqlx;

const PROJECTED_TABLES: [&str; 9] = [
    "SprintPlan",
    "InterviewOutcome",
    "FailureDebrief",
    "RoleTask",
    "RoleTaskResult",
    "CompanyInterviewProfile",
    "CareerGoal",
    "CareerStrategy",
    "OfferReadiness",
];

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

fn optional_text(value: &Value, key: &str) -> Option<String> {
    let text = text(value, key);
    (!text.is_empty()).then_some(text)
}

fn time(value: &Value, key: &str, fallback: &str) -> String {
    optional_text(value, key).unwrap_or_else(|| fallback.to_string())
}

fn flag(value: &Value, key: &str) -> i64 {
    i64::from(value.get(key).and_then(Value::as_bool).unwrap_or(false))
}

fn score(value: &Value, key: &str) -> i64 {
    value
        .get(key)
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .clamp(0, 100)
}

fn status(value: &Value, allowed: &[&str], fallback: &str) -> String {
    let raw = text(value, "status");
    if allowed.contains(&raw.as_str()) {
        raw
    } else {
        fallback.into()
    }
}

fn payload(raw: &str) -> Option<Value> {
    serde_json::from_str(raw).ok()
}

fn bump(counts: &mut Map<String, Value>, key: &str) {
    let current = counts.get(key).and_then(Value::as_i64).unwrap_or(0);
    counts.insert(key.to_string(), json!(current + 1));
}

pub(crate) async fn project_legacy_assets(
    tx: &mut Transaction<'_, Sqlite>,
) -> Result<Value, AppError> {
    let now = now_iso();
    let rows = sqlx::query(
        "SELECT table_name, row_id, payload_json FROM legacy_archive
         WHERE table_name IN ('SprintPlan','InterviewOutcome','FailureDebrief','RoleTask',
             'RoleTaskResult','CompanyInterviewProfile','CareerGoal','CareerStrategy','OfferReadiness')
         ORDER BY table_name, row_id",
    )
    .fetch_all(&mut **tx)
    .await
    .map_err(map_sqlx)?;
    let mut counts = Map::new();
    for row in &rows {
        let table: String = row.try_get("table_name").unwrap_or_default();
        let id: String = row.try_get("row_id").unwrap_or_default();
        let Some(value) = row
            .try_get::<String, _>("payload_json")
            .ok()
            .and_then(|raw| payload(&raw))
        else {
            continue;
        };
        if !PROJECTED_TABLES.contains(&table.as_str()) || id.is_empty() {
            continue;
        }
        let now = now.clone();
        match table.as_str() {
            "SprintPlan" => {
                let company = text(&value, "company");
                let role = text(&value, "role");
                if company.is_empty() || role.is_empty() {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO sprint_plan(id, owner_id, company, role, summary, status, plan_json,
                         legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, 'legacy:SprintPlan', ?7, ?8)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(&company)
                .bind(&role)
                .bind(text(&value, "sprintSummary"))
                .bind(if flag(&value, "isPreview") != 0 { "draft" } else { "active" })
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "sprintPlan");
            }
            "InterviewOutcome" => {
                let company = text(&value, "company");
                let role = text(&value, "role");
                if company.is_empty() || role.is_empty() {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO interview_outcome(id, owner_id, company, role, round, outcome,
                         summary, detail_json, legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, 'legacy:InterviewOutcome', ?8, ?9)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(&company)
                .bind(&role)
                .bind(text(&value, "interviewRound"))
                .bind(if text(&value, "outcome").is_empty() { "pending".into() } else { text(&value, "outcome") })
                .bind(text(&value, "outcomeSummary"))
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "interviewOutcome");
            }
            "FailureDebrief" => {
                let summary = if text(&value, "questionAsked").is_empty() {
                    text(&value, "biggestConcern")
                } else {
                    text(&value, "questionAsked")
                };
                sqlx::query(
                    "INSERT INTO failure_debrief(id, owner_id, company, role, round, result, summary,
                         detail_json, legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, ?7, 'legacy:FailureDebrief', ?8, ?8)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(text(&value, "company"))
                .bind(text(&value, "role"))
                .bind(text(&value, "round"))
                .bind(if text(&value, "result").is_empty() { "rejected".into() } else { text(&value, "result") })
                .bind(summary)
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "failureDebrief");
            }
            "RoleTask" => {
                let title = if text(&value, "titleZh").is_empty() {
                    text(&value, "titleEn")
                } else {
                    text(&value, "titleZh")
                };
                if title.is_empty() {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO role_task(id, owner_id, role_key, task_type, title, difficulty,
                         detail_json, legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, 'legacy:RoleTask', ?7, ?8)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(text(&value, "roleKey"))
                .bind(text(&value, "taskType"))
                .bind(title)
                .bind(if text(&value, "difficulty").is_empty() {
                    "medium".into()
                } else {
                    text(&value, "difficulty")
                })
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "roleTask");
            }
            "RoleTaskResult" => {
                sqlx::query(
                    "INSERT INTO role_task_result(id, owner_id, role_task_id, total_score, detail_json,
                         legacy_source, created_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, 'legacy:RoleTaskResult', ?5)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(text(&value, "roleTaskId"))
                .bind(score(&value, "totalScore"))
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "roleTaskResult");
            }
            "CompanyInterviewProfile" => {
                let name = text(&value, "companyName");
                if name.is_empty() {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO company_profile(id, owner_id, company_name, industry, credibility,
                         detail_json, legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, 'legacy:CompanyInterviewProfile', ?6, ?7)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(name)
                .bind(text(&value, "industry"))
                .bind(if text(&value, "credibility").is_empty() { "low".into() } else { text(&value, "credibility") })
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "companyProfile");
            }
            "CareerGoal" => {
                let role = text(&value, "targetRole");
                if role.is_empty() {
                    continue;
                }
                sqlx::query(
                    "INSERT INTO career_goal(id, owner_id, target_role, target_company, target_industry,
                         deadline, status, notes, legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, ?5, ?6, '', 'legacy:CareerGoal', ?7, ?8)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(role)
                .bind(text(&value, "targetCompany"))
                .bind(text(&value, "targetIndustry"))
                .bind(optional_text(&value, "deadline"))
                .bind(status(&value, &["active", "completed", "paused", "archived"], "active"))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "careerGoal");
            }
            "CareerStrategy" => {
                sqlx::query(
                    "INSERT INTO career_strategy(id, owner_id, goal_id, competitiveness, strategy_json,
                         legacy_source, created_at, updated_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, 'legacy:CareerStrategy', ?5, ?6)
                     ON CONFLICT(owner_id) DO NOTHING",
                )
                .bind(&id)
                .bind(text(&value, "goalId"))
                .bind(score(&value, "competitiveness"))
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .bind(time(&value, "updatedAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "careerStrategy");
            }
            "OfferReadiness" => {
                sqlx::query(
                    "INSERT INTO offer_readiness_snapshot(id, owner_id, total_score, level, detail_json,
                         legacy_source, created_at)
                     VALUES (?1, 'local_owner', ?2, ?3, ?4, 'legacy:OfferReadiness', ?5)
                     ON CONFLICT(id) DO NOTHING",
                )
                .bind(&id)
                .bind(score(&value, "totalScore"))
                .bind(if text(&value, "level").is_empty() { "developing".into() } else { text(&value, "level") })
                .bind(serde_json::to_string(&value).unwrap_or_else(|_| "{}".into()))
                .bind(time(&value, "createdAt", &now))
                .execute(&mut **tx)
                .await
                .map_err(map_sqlx)?;
                bump(&mut counts, "offerReadiness");
            }
            _ => {}
        }
    }
    Ok(Value::Object(counts))
}

#[cfg(test)]
mod tests {
    use crate::db::Database;

    #[tokio::test]
    async fn projects_sprint_and_outcome_idempotently() {
        let db = Database::open_in_memory().await.unwrap();
        for (table, id, payload) in [
            (
                "SprintPlan",
                "s1",
                serde_json::json!({
                    "company": "示例公司", "role": "后端", "sprintSummary": "三天冲刺",
                    "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-02T00:00:00Z"
                }),
            ),
            (
                "InterviewOutcome",
                "o1",
                serde_json::json!({
                    "company": "示例公司", "role": "后端", "outcome": "offer",
                    "outcomeSummary": "通过", "createdAt": "2026-01-01T00:00:00Z"
                }),
            ),
            (
                "CareerGoal",
                "g1",
                serde_json::json!({"targetRole": "平台工程师", "status": "active"}),
            ),
        ] {
            sqlx::query(
                "INSERT INTO legacy_archive(id, table_name, row_id, payload_json, archived_at)
                 VALUES (?1, ?2, ?3, ?4, '2026-01-01T00:00:00Z')",
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(table)
            .bind(id)
            .bind(payload.to_string())
            .execute(db.pool())
            .await
            .unwrap();
        }
        let mut tx = db.pool().begin().await.unwrap();
        let first = super::project_legacy_assets(&mut tx).await.unwrap();
        tx.commit().await.unwrap();
        assert_eq!(first["sprintPlan"], 1);
        assert_eq!(first["interviewOutcome"], 1);
        assert_eq!(first["careerGoal"], 1);
        let mut tx = db.pool().begin().await.unwrap();
        super::project_legacy_assets(&mut tx).await.unwrap();
        tx.commit().await.unwrap();
        let sprints: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sprint_plan")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(sprints, 1);
        let plan: String = sqlx::query_scalar("SELECT plan_json FROM sprint_plan WHERE id = 's1'")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert!(plan.contains("三天冲刺"));
    }
}
