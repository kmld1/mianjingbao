//! Service consent and purpose/history grants are separate. Check again before each retry.
use super::*;
use crate::providers::{
    config::{MODE_HYBRID, ProviderConfig, validate_config},
    security::{UrlScope, on_device},
};

const PURPOSES: [&str; 6] = [
    "analysis",
    "interview",
    "training",
    "assets",
    "coach",
    "history",
];

fn denied() -> AppError {
    AppError::new(
        "AI_PERMISSION_REQUIRED",
        "请先在设置中为这个模型授权对应用途。",
    )
}
fn purpose(task: &str) -> Result<&'static str, AppError> {
    match task {
        "analysis" | "role-gap" | "jd-breakdown" => Ok("analysis"),
        "interview-question" | "interview-evaluate" => Ok("interview"),
        "training-variant" | "training-evaluate" | "role-task-evaluate" => Ok("training"),
        "star-story" | "sprint-plan" | "company-style" | "failure-debrief" => Ok("assets"),
        "coach" => Ok("coach"),
        _ => Err(denied()),
    }
}

pub async fn grants(pool: &SqlitePool, id: &str, endpoint: &str) -> Result<Vec<String>, AppError> {
    sqlx::query_scalar(
        "SELECT purpose FROM provider_grant WHERE provider_id=? AND endpoint=? ORDER BY purpose",
    )
    .bind(id)
    .bind(endpoint.trim_end_matches('/'))
    .fetch_all(pool)
    .await
    .map_err(map_sqlx)
}

pub async fn replace(
    pool: &SqlitePool,
    config: &ProviderConfig,
    purposes: &[String],
) -> Result<(), AppError> {
    let (_, url, scope, _) = validate_config(config).map_err(|_| denied())?;
    if purposes.len() > PURPOSES.len() || purposes.iter().any(|p| !PURPOSES.contains(&p.as_str())) {
        return Err(denied());
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    // A failed or interrupted save cannot pair new permissions with an old provider.
    sqlx::query("INSERT INTO app_config(key,value,category,updated_at) VALUES (?,?,'ai',?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,category='ai',updated_at=excluded.updated_at")
        .bind(format!("ai.provider.{}",config.provider_id))
        .bind(serde_json::to_string(config).map_err(|_|denied())?).bind(crate::db::now_iso())
        .execute(&mut *tx).await.map_err(map_sqlx)?;
    sqlx::query("DELETE FROM provider_grant WHERE provider_id=?")
        .bind(&config.provider_id)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    if (scope == UrlScope::Cloud || !on_device(&url)) && config.cloud_consent && config.enabled {
        for p in purposes {
            sqlx::query("INSERT INTO provider_grant(provider_id,endpoint,purpose) VALUES (?,?,?)")
                .bind(&config.provider_id)
                .bind(url.as_str().trim_end_matches('/'))
                .bind(p)
                .execute(&mut *tx)
                .await
                .map_err(map_sqlx)?;
        }
    }
    sqlx::query("UPDATE coach_settings SET revision=revision+1 WHERE owner_id='local_owner'")
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)
}

pub async fn revoke(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.map_err(map_sqlx)?;
    sqlx::query("DELETE FROM provider_grant WHERE provider_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    sqlx::query("UPDATE app_config SET value=json_set(value,'$.cloudConsent',json('false'),'$.enabled',json('false')) WHERE key=?")
        .bind(format!("ai.provider.{id}")).execute(&mut *tx).await.map_err(map_sqlx)?;
    sqlx::query("UPDATE coach_settings SET revision=revision+1 WHERE owner_id='local_owner'")
        .execute(&mut *tx)
        .await
        .map_err(map_sqlx)?;
    tx.commit().await.map_err(map_sqlx)
}

pub async fn history_allowed(
    pool: &SqlitePool,
    auth: &AuthorizedProvider,
) -> Result<bool, AppError> {
    Ok((auth.scope == UrlScope::Local && on_device(&auth.base_url))
        || grants(pool, &auth.config.provider_id, auth.base_url.as_str())
            .await?
            .iter()
            .any(|p| p == "history"))
}

pub async fn check_revision(pool: &SqlitePool, revision: Option<i64>) -> Result<(), AppError> {
    if let Some(expected) = revision {
        let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM coach_settings WHERE owner_id='local_owner' AND enabled=1 AND revision=?)")
            .bind(expected).fetch_one(pool).await.map_err(map_sqlx)?;
        if !valid {
            return Err(stale());
        }
    }
    Ok(())
}

pub async fn check(
    pool: &SqlitePool,
    auth: &AuthorizedProvider,
    task: &str,
    with_history: bool,
) -> Result<(), AppError> {
    let saved =
        repo::config::get(pool, &format!("ai.provider.{}", auth.config.provider_id)).await?;
    if auth.scope == UrlScope::Local && on_device(&auth.base_url) {
        if let Some(raw) = saved {
            let config: ProviderConfig = serde_json::from_value(raw).map_err(|_| denied())?;
            if !config.enabled || config != auth.config {
                return Err(denied());
            }
        }
        return Ok(());
    }
    let stored = saved.ok_or_else(denied)?;
    let config: ProviderConfig = serde_json::from_value(stored).map_err(|_| denied())?;
    if !config.enabled
        || !config.cloud_consent
        || config != auth.config
        || repo::config::get(pool, "ai.mode")
            .await?
            .as_ref()
            .and_then(Value::as_str)
            != Some(MODE_HYBRID)
    {
        return Err(denied());
    }
    // Only this code-owned request is allowed with service consent alone.
    if task == "connection-test" && !with_history {
        return Ok(());
    }
    let required = purpose(task)?;
    let allowed = grants(pool, &config.provider_id, auth.base_url.as_str()).await?;
    if !allowed.iter().any(|p| p == required)
        || (with_history && !allowed.iter().any(|p| p == "history"))
    {
        return Err(denied());
    }
    Ok(())
}

#[tauri::command]
pub async fn provider_purposes(
    state: State<'_, AppState>,
    provider_id: String,
    endpoint: String,
) -> Result<Vec<String>, AppError> {
    grants(state.db().await?.pool(), &provider_id, &endpoint).await
}
