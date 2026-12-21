use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryQuery {
    pub(super) library_id: String,
    pub(super) case_id: String,
    pub(super) revision: i64,
    pub(super) query: String,
    pub(super) offset: i64,
    pub(super) unassigned: bool,
}

#[tauri::command]
pub async fn coach_memories(
    state: State<'_, AppState>,
    input: MemoryQuery,
) -> Result<Vec<Value>, AppError> {
    let db = state.db().await?;
    read(db.pool(), input).await
}

pub(super) async fn read(pool: &SqlitePool, input: MemoryQuery) -> Result<Vec<Value>, AppError> {
    if input.offset < 0 || input.query.chars().count() > 256 {
        return Err(AppError::validation("请缩短检索条件。"));
    }
    let mut tx = pool.begin().await.map_err(map_sqlx)?;
    let valid:bool=sqlx::query_scalar("SELECT
      EXISTS(SELECT 1 FROM library_meta WHERE key='libraryId' AND value=?)
      AND coalesce((SELECT revision FROM coach_settings WHERE owner_id='local_owner'),0)=?
      AND (? OR EXISTS(SELECT 1 FROM preparation_case WHERE owner_id='local_owner' AND id=? AND deleted_at IS NULL))")
        .bind(&input.library_id).bind(input.revision).bind(input.unassigned).bind(&input.case_id)
        .fetch_one(&mut *tx).await.map_err(map_sqlx)?;
    if !valid {
        return Err(stale());
    }
    let scope = if input.unassigned { "" } else { &input.case_id };
    let items = repo::memory::inspect(&mut tx, scope, &input.query, input.offset).await?;
    tx.commit().await.map_err(map_sqlx)?;
    Ok(items)
}
