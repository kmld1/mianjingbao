//! G7 长期记忆与证据化画像服务。

use serde::Deserialize;
use sqlx::SqlitePool;

use crate::db::models::{MemoryItem, WeaknessAssessment};
use crate::db::repo;
use crate::error::AppError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposeMemoryInput {
    pub layer: String,
    pub kind: String,
    pub content: String,
    #[serde(default)]
    pub summary: String,
    pub source_kind: String,
    #[serde(default)]
    pub source_id: String,
    pub evidence_ids: Vec<String>,
}

pub async fn list_memories(
    pool: &SqlitePool,
    status: Option<&str>,
    layer: Option<&str>,
) -> Result<Vec<MemoryItem>, AppError> {
    repo::memory::list(pool, status, layer).await
}

pub async fn propose_memory(
    pool: &SqlitePool,
    input: &ProposeMemoryInput,
) -> Result<MemoryItem, AppError> {
    repo::memory::create_candidate(
        pool,
        &repo::memory::NewMemory {
            layer: input.layer.clone(),
            kind: input.kind.clone(),
            content: input.content.clone(),
            summary: input.summary.clone(),
            source_kind: input.source_kind.clone(),
            source_id: input.source_id.clone(),
            evidence_ids: input.evidence_ids.clone(),
        },
    )
    .await
}

pub async fn confirm_memory(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    repo::memory::confirm(pool, id).await
}

pub async fn correct_memory(
    pool: &SqlitePool,
    id: &str,
    content: &str,
) -> Result<MemoryItem, AppError> {
    repo::memory::correct(pool, id, content).await
}

pub async fn dispute_memory(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    repo::memory::dispute(pool, id).await
}

pub async fn pause_memory(pool: &SqlitePool, id: &str) -> Result<MemoryItem, AppError> {
    repo::memory::pause(pool, id).await
}

pub async fn delete_memory(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    repo::memory::delete(pool, id).await
}

pub async fn search_memories(
    pool: &SqlitePool,
    query: &str,
    include_candidates: bool,
) -> Result<Vec<MemoryItem>, AppError> {
    repo::memory::search(pool, query, include_candidates).await
}

pub async fn assess_weakness(
    pool: &SqlitePool,
    skill_key: &str,
) -> Result<WeaknessAssessment, AppError> {
    repo::memory::assess_weakness(pool, skill_key).await
}

pub async fn coach_context(pool: &SqlitePool) -> Result<serde_json::Value, AppError> {
    repo::memory::build_coach_context(pool).await
}

pub async fn create_recommendation(
    pool: &SqlitePool,
    kind: &str,
    target_id: &str,
    reason: &str,
    evidence_ids: &[String],
) -> Result<String, AppError> {
    repo::memory::create_recommendation(pool, kind, target_id, reason, evidence_ids).await
}
