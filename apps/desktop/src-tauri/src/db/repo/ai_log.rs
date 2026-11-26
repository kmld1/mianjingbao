//! AI 调用日志 Repository。未知费用保持 null / unknown。

use sqlx::sqlite::SqlitePool;

use crate::db::map_sqlx;
use crate::db::now_iso;
use crate::error::AppError;

use super::OWNER_ID;

pub struct AiCallLogEntry {
    pub task_type: String,
    pub provider_id: String,
    pub model: String,
    pub model_tier: String,
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub total_tokens: Option<i64>,
    pub estimated_cost_cny: Option<f64>,
    pub usage_status: String,
    pub cost_status: String,
    pub request_count: Option<i64>,
    pub latency_ms: i64,
    pub success: bool,
    pub error_code: String,
    pub route_reason: String,
}

pub async fn insert(pool: &SqlitePool, entry: &AiCallLogEntry) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO ai_call_log(id, owner_id, task_type, provider_id, model, model_tier,
             is_fallback, prompt_tokens, completion_tokens, total_tokens, estimated_cost_cny,
             usage_status, cost_status, request_count, latency_ms, success, error_code,
             route_reason, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(OWNER_ID)
    .bind(&entry.task_type)
    .bind(&entry.provider_id)
    .bind(&entry.model)
    .bind(&entry.model_tier)
    .bind(entry.prompt_tokens)
    .bind(entry.completion_tokens)
    .bind(entry.total_tokens)
    .bind(entry.estimated_cost_cny)
    .bind(&entry.usage_status)
    .bind(&entry.cost_status)
    .bind(entry.request_count)
    .bind(entry.latency_ms.max(0))
    .bind(i64::from(entry.success))
    .bind(&entry.error_code)
    .bind(&entry.route_reason)
    .bind(now_iso())
    .execute(pool)
    .await
    .map_err(map_sqlx)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    #[tokio::test]
    async fn unknown_cost_stays_null() {
        let db = Database::open_in_memory().await.unwrap();
        insert(
            db.pool(),
            &AiCallLogEntry {
                task_type: "analysis".into(),
                provider_id: "ollama".into(),
                model: "local".into(),
                model_tier: "flash".into(),
                prompt_tokens: Some(10),
                completion_tokens: Some(5),
                total_tokens: Some(15),
                estimated_cost_cny: None,
                usage_status: "complete".into(),
                cost_status: "unknown".into(),
                request_count: Some(1),
                latency_ms: 120,
                success: true,
                error_code: String::new(),
                route_reason: "primary".into(),
            },
        )
        .await
        .unwrap();
        let (cost, status): (Option<f64>, String) =
            sqlx::query_as("SELECT estimated_cost_cny, cost_status FROM ai_call_log LIMIT 1")
                .fetch_one(db.pool())
                .await
                .unwrap();
        assert_eq!(cost, None);
        assert_eq!(status, "unknown");
    }
}
