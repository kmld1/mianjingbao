use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Days, NaiveDate, Utc};
use futures_util::TryStreamExt;
use serde::Serialize;
use serde_json::Value;
use sqlx::{FromRow, SqliteConnection, SqlitePool};

use super::OWNER_ID;
use crate::{db::map_sqlx, error::AppError};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityInsights {
    segment: Option<&'static str>,
    first_recorded_day: Option<NaiveDate>,
    last_recorded_day: Option<NaiveDate>,
    active_days: usize,
    reviews: usize,
    drills: usize,
    interviews: usize,
    returns: Vec<ReturnObservation>,
    archived_segments: Vec<ArchivedSegment>,
    archived_activity: Vec<ArchivedActivity>,
    invalid_archive_records: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReturnObservation {
    day: u64,
    status: &'static str,
}

#[derive(Debug, Serialize)]
struct ArchivedSegment {
    day: NaiveDate,
    segment: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchivedActivity {
    day: NaiveDate,
    event_type: String,
    count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressInsights {
    achievements: Vec<Achievement>,
    archived_usage: Vec<ArchivedUsage>,
    invalid_archive_records: usize,
    usage: Vec<ModelUsage>,
    total_records: i64,
    page_size: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Achievement {
    id: &'static str,
    progress: i64,
    target: i64,
    unlocked_on: Option<NaiveDate>,
    archived_unlock: Option<NaiveDate>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchivedUsage {
    month: String,
    observed_min: u64,
    observed_max: u64,
}

#[derive(Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelUsage {
    id: String,
    task_type: String,
    model: String,
    provider_id: String,
    prompt_tokens: Option<i64>,
    completion_tokens: Option<i64>,
    total_tokens: Option<i64>,
    estimated_cost_cny: Option<f64>,
    request_count: Option<i64>,
    usage_status: String,
    success: bool,
    created_at: String,
}

#[derive(FromRow)]
struct Review {
    day: String,
    score: i64,
    rubric_key: String,
    rubric_version: String,
    scoring_engine_version: String,
    all_dimensions_70: bool,
}

const ACHIEVEMENTS: [(&str, i64); 8] = [
    ("first_review", 1),
    ("five_reviews", 5),
    ("ten_reviews", 10),
    ("score_80", 80),
    ("score_90", 90),
    ("improvement", 1),
    ("mock_first", 1),
    ("all_dimensions_70", 1),
];

const SEGMENTS: [&str; 10] = [
    "new",
    "activated",
    "trained",
    "returning",
    "high_active",
    "potential_paid",
    "shared",
    "churned",
    "reactivated",
    "paid",
];

const RETENTION_TYPES: [&str; 5] = [
    "daily_checkin",
    "task_complete",
    "streak_milestone",
    "return_prompt",
    "nudge_dismissed",
];

const PAGE_SIZE: i64 = 50;

fn range_start(today: NaiveDate, days: Option<u64>) -> Result<NaiveDate, AppError> {
    match days {
        None => Ok(NaiveDate::MIN),
        Some(days @ (30 | 90)) => today
            .checked_sub_days(Days::new(days - 1))
            .ok_or_else(|| AppError::validation("Invalid report range.")),
        _ => Err(AppError::validation("Invalid report range.")),
    }
}

fn stored_day(day: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()
}

fn legacy_day(value: &Value, today: NaiveDate) -> Option<NaiveDate> {
    let text = value.as_str()?;
    let day = DateTime::parse_from_rfc3339(text)
        .map(|time| time.date_naive())
        .or_else(|_| NaiveDate::parse_from_str(text, "%a %b %d %Y"))
        .ok()
        .or_else(|| stored_day(text))?;
    (day <= today).then_some(day)
}

#[derive(Default)]
struct History {
    segments: BTreeSet<(NaiveDate, String)>,
    events: BTreeSet<(DateTime<Utc>, String)>,
    unlocks: BTreeMap<String, NaiveDate>,
    usage: BTreeMap<String, (u64, u64)>,
    invalid: usize,
}

impl History {
    fn add(&mut self, kind: &str, value: &Value, now: DateTime<Utc>) {
        let today = now.date_naive();
        match kind {
            "user_segments" => {
                for row in value
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(value))
                {
                    match (legacy_day(&row["date"], today), row["segment"].as_str()) {
                        (Some(day), Some(segment)) if SEGMENTS.contains(&segment) => {
                            self.segments.insert((day, segment.to_owned()));
                        }
                        _ => self.invalid += 1,
                    }
                }
            }
            "retention" => {
                let Some(rows) = value.as_array() else {
                    self.invalid += 1;
                    return;
                };
                for row in rows {
                    let time = row["ts"].as_i64().and_then(DateTime::from_timestamp_millis);
                    match (time, row["type"].as_str()) {
                        (Some(time), Some(kind))
                            if time <= now && RETENTION_TYPES.contains(&kind) =>
                        {
                            self.events.insert((time, kind.to_owned()));
                        }
                        _ => self.invalid += 1,
                    }
                }
            }
            "achievements" => {
                let Some(unlocks) = value.as_object() else {
                    self.invalid += 1;
                    return;
                };
                for (id, timestamp) in unlocks {
                    match legacy_day(timestamp, today) {
                        Some(day) if ACHIEVEMENTS.iter().any(|(known, _)| id == known) => {
                            self.unlocks
                                .entry(id.clone())
                                .and_modify(|first| *first = (*first).min(day))
                                .or_insert(day);
                        }
                        _ => self.invalid += 1,
                    }
                }
            }
            "usage" => {
                for row in value
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(value))
                {
                    match (
                        legacy_day(&row["periodStart"], today),
                        row["freeUsed"].as_u64(),
                    ) {
                        (Some(day), Some(count)) if count <= 9_007_199_254_740_991 => {
                            self.usage
                                .entry(day.format("%Y-%m").to_string())
                                .and_modify(|(min, max)| {
                                    *min = (*min).min(count);
                                    *max = (*max).max(count);
                                })
                                .or_insert((count, count));
                        }
                        _ => self.invalid += 1,
                    }
                }
            }
            _ => {}
        }
    }
}

async fn history(
    conn: &mut SqliteConnection,
    kinds: [&str; 2],
    now: DateTime<Utc>,
) -> Result<History, AppError> {
    let mut output = History::default();
    let mut rows = sqlx::query_as::<_, (String, String)>(
        "SELECT kind, payload_json FROM legacy_local_import WHERE owner_id = ?1 AND kind IN (?2, ?3)",
    )
    .bind(OWNER_ID)
    .bind(kinds[0])
    .bind(kinds[1])
    .fetch(conn);
    while let Some((kind, payload)) = rows.try_next().await.map_err(map_sqlx)? {
        match serde_json::from_str::<Value>(&payload) {
            Ok(value) => output.add(&kind, &value, now),
            Err(_) => output.invalid += 1,
        }
    }
    Ok(output)
}

pub async fn activity(pool: &SqlitePool, days: Option<u64>) -> Result<ActivityInsights, AppError> {
    activity_at(pool, days, Utc::now()).await
}

async fn activity_at(
    pool: &SqlitePool,
    days: Option<u64>,
    now: DateTime<Utc>,
) -> Result<ActivityInsights, AppError> {
    let today = now.date_naive();
    let start = range_start(today, days)?;
    let mut snapshot = pool.begin().await.map_err(map_sqlx)?;
    let historical = history(&mut snapshot, ["user_segments", "retention"], now).await?;
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT date(ts) AS day, kind, COUNT(*) FROM (
            SELECT created_at AS ts, 'review' AS kind FROM analysis
             WHERE owner_id = ?1 AND deleted_at IS NULL AND output_status = 'complete'
            UNION ALL
            SELECT completed_at, 'drill' FROM training_task
             WHERE owner_id = ?1 AND status = 'completed'
            UNION ALL
            SELECT updated_at, 'interview' FROM interview_session
             WHERE owner_id = ?1 AND status = 'completed'
        ) WHERE julianday(ts) <= julianday(?2) GROUP BY day, kind ORDER BY day",
    )
    .bind(OWNER_ID)
    .bind(now.to_rfc3339())
    .fetch_all(&mut *snapshot)
    .await
    .map_err(map_sqlx)?;
    snapshot.commit().await.map_err(map_sqlx)?;
    let mut native_days = BTreeSet::new();
    let mut totals = BTreeMap::new();
    let mut recent_reviews = 0;
    let mut has_practice = false;
    for (date, kind, count) in rows {
        let Some(day) = stored_day(&date) else {
            continue;
        };
        native_days.insert(day);
        has_practice |= kind == "drill" || kind == "interview";
        if kind == "review" && (today - day).num_days() < 7 {
            recent_reviews += count;
        }
        if day >= start {
            *totals.entry(kind).or_insert(0) += count as usize;
        }
    }
    let first_recorded_day = native_days.first().copied();
    let last_recorded_day = native_days.last().copied();
    let segment = last_recorded_day.map(|last| {
        if (today - last).num_days() > 14 {
            "churned"
        } else if native_days
            .iter()
            .rev()
            .nth(1)
            .is_some_and(|previous| (last - *previous).num_days() > 14)
        {
            "reactivated"
        } else if recent_reviews >= 3 {
            "high_active"
        } else if native_days.len() > 1 {
            "returning"
        } else if has_practice {
            "trained"
        } else {
            "activated"
        }
    });
    let returns = [1, 7, 30]
        .into_iter()
        .map(|day| {
            let status =
                match first_recorded_day.and_then(|first| first.checked_add_days(Days::new(day))) {
                    Some(date) if native_days.contains(&date) => "observed",
                    Some(date) if date <= today => "unobserved",
                    _ => "insufficient",
                };
            ReturnObservation { day, status }
        })
        .collect();
    let mut archive_counts = BTreeMap::new();
    for (timestamp, kind) in historical.events {
        let day = timestamp.date_naive();
        if day >= start {
            *archive_counts.entry((day, kind)).or_insert(0) += 1;
        }
    }
    Ok(ActivityInsights {
        segment,
        first_recorded_day,
        last_recorded_day,
        active_days: native_days.range(start..).count(),
        reviews: *totals.get("review").unwrap_or(&0),
        drills: *totals.get("drill").unwrap_or(&0),
        interviews: *totals.get("interview").unwrap_or(&0),
        returns,
        archived_segments: historical
            .segments
            .into_iter()
            .rev()
            .filter(|(day, _)| *day >= start)
            .map(|(day, segment)| ArchivedSegment { day, segment })
            .collect(),
        archived_activity: archive_counts
            .into_iter()
            .rev()
            .map(|((day, event_type), count)| ArchivedActivity {
                day,
                event_type,
                count,
            })
            .collect(),
        invalid_archive_records: historical.invalid,
    })
}

fn milestones(
    reviews: Vec<Review>,
    first_interview: Option<NaiveDate>,
    historical: &History,
) -> Vec<Achievement> {
    let mut milestones: Vec<_> = ACHIEVEMENTS
        .into_iter()
        .map(|(id, target)| Achievement {
            id,
            target,
            progress: 0,
            unlocked_on: None,
            archived_unlock: historical.unlocks.get(id).copied(),
        })
        .collect();
    let mut scores = BTreeMap::new();
    for (index, review) in reviews.into_iter().enumerate() {
        let Some(day) = stored_day(&review.day) else {
            continue;
        };
        let previous = scores.insert(
            (
                review.rubric_key,
                review.rubric_version,
                review.scoring_engine_version,
            ),
            review.score,
        );
        let count = (index + 1) as i64;
        let values = [
            count,
            count,
            count,
            review.score,
            review.score,
            i64::from(previous.is_some_and(|prior| review.score > prior)),
            0,
            i64::from(review.all_dimensions_70),
        ];
        for (milestone, progress) in milestones.iter_mut().zip(values) {
            milestone.progress = milestone.progress.max(progress).min(milestone.target);
            if progress >= milestone.target {
                milestone.unlocked_on.get_or_insert(day);
            }
        }
    }
    if let Some(day) = first_interview {
        milestones[6].progress = 1;
        milestones[6].unlocked_on = Some(day);
    }
    milestones
}

pub async fn progress(
    pool: &SqlitePool,
    days: Option<u64>,
    page: i64,
) -> Result<ProgressInsights, AppError> {
    progress_at(pool, days, page, Utc::now()).await
}

async fn progress_at(
    pool: &SqlitePool,
    days: Option<u64>,
    page: i64,
    now: DateTime<Utc>,
) -> Result<ProgressInsights, AppError> {
    let today = now.date_naive();
    let start = range_start(today, days)?;
    let offset = page
        .checked_mul(PAGE_SIZE)
        .filter(|value| *value >= 0)
        .ok_or_else(|| AppError::validation("Invalid usage page."))?;
    let timestamp = now.to_rfc3339();
    let mut snapshot = pool.begin().await.map_err(map_sqlx)?;
    let historical = history(&mut snapshot, ["achievements", "usage"], now).await?;
    let reviews = sqlx::query_as(
        "SELECT date(a.created_at) AS day, a.overall_score AS score, a.rubric_key,
                a.rubric_version, a.scoring_engine_version,
                (SELECT COUNT(*) FROM analysis_dimension d WHERE d.analysis_id = a.id AND d.score >= 70
                    AND d.dimension IN ('logic','expression','professionalism','structure','depth')) = 5
                 AS all_dimensions_70
         FROM analysis a WHERE a.owner_id = ?1 AND a.deleted_at IS NULL
          AND a.score_source = 'rust_scoring' AND a.output_status = 'complete' AND julianday(a.created_at) <= julianday(?2)
         ORDER BY julianday(a.created_at), a.id",
    )
    .bind(OWNER_ID).bind(&timestamp).fetch_all(&mut *snapshot).await.map_err(map_sqlx)?;
    let first_interview: Option<String> = sqlx::query_scalar(
        "SELECT MIN(date(updated_at)) FROM interview_session WHERE owner_id = ?1 AND status = 'completed'
         AND score_source = 'rust_scoring' AND julianday(updated_at) <= julianday(?2)",
    )
    .bind(OWNER_ID).bind(&timestamp).fetch_one(&mut *snapshot).await.map_err(map_sqlx)?;
    let after = days.map(|_| start.to_string());
    let total_records = sqlx::query_scalar(
        "SELECT COUNT(*) FROM ai_call_log WHERE owner_id = ?1 AND date(created_at) IS NOT NULL
         AND (?2 IS NULL OR date(created_at) >= ?2) AND julianday(created_at) <= julianday(?3)",
    )
    .bind(OWNER_ID)
    .bind(&after)
    .bind(&timestamp)
    .fetch_one(&mut *snapshot)
    .await
    .map_err(map_sqlx)?;
    let usage = sqlx::query_as(
        "SELECT id, task_type, model, provider_id, prompt_tokens, completion_tokens, total_tokens,
                CASE WHEN cost_status = 'estimated' AND estimated_cost_cny >= 0
                     AND estimated_cost_cny <= 1.7976931348623157e308 THEN estimated_cost_cny END AS estimated_cost_cny,
                request_count, usage_status, success, created_at
         FROM ai_call_log WHERE owner_id = ?1 AND date(created_at) IS NOT NULL
          AND (?2 IS NULL OR date(created_at) >= ?2) AND julianday(created_at) <= julianday(?3)
         ORDER BY julianday(created_at) DESC, id DESC LIMIT ?4 OFFSET ?5",
    ).bind(OWNER_ID).bind(&after).bind(&timestamp).bind(PAGE_SIZE).bind(offset)
        .fetch_all(&mut *snapshot).await.map_err(map_sqlx)?;
    snapshot.commit().await.map_err(map_sqlx)?;
    let achievements = milestones(
        reviews,
        first_interview.as_deref().and_then(stored_day),
        &historical,
    );
    let first_month = days.map(|_| start.format("%Y-%m").to_string());
    let archived_usage = historical
        .usage
        .into_iter()
        .rev()
        .filter(|(month, _)| first_month.as_ref().is_none_or(|first| month >= first))
        .map(|(month, (observed_min, observed_max))| ArchivedUsage {
            month,
            observed_min,
            observed_max,
        })
        .collect();
    Ok(ProgressInsights {
        achievements,
        archived_usage,
        invalid_archive_records: historical.invalid,
        usage,
        total_records,
        page_size: PAGE_SIZE,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Database, repo::assets::import_local};
    use serde_json::json;

    fn now() -> DateTime<Utc> {
        "2026-11-26T12:00:00Z".parse().unwrap()
    }

    async fn review(
        pool: &SqlitePool,
        id: &str,
        day: &str,
        score: i64,
        version: &str,
        source: &str,
    ) {
        sqlx::query(
            "INSERT INTO analysis(id,owner_id,overall_score,score_source,rubric_version,summary,
                 strengths_json,weaknesses_json,suggestions_json,per_question_json,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,'','[]','[]','[]','[]',?6,?6)",
        ).bind(id).bind(OWNER_ID).bind(score).bind(source).bind(version).bind(day)
            .execute(pool).await.unwrap();
    }

    #[tokio::test]
    async fn reads_real_activity_and_deduplicates_old_events_without_a_cohort() {
        let db = Database::open_in_memory().await.unwrap();
        let pool = db.pool();
        let empty = activity_at(pool, None, now()).await.unwrap();
        assert!(empty.segment.is_none());
        assert!(empty.returns.iter().all(|row| row.status == "insufficient"));
        review(pool, "a", "2026-11-01T11:00:00Z", 75, "1", "rust_scoring").await;
        review(pool, "b", "2026-11-02T11:00:00Z", 76, "1", "rust_scoring").await;
        review(pool, "c", "2026-11-28T11:00:00Z", 76, "1", "rust_scoring").await;
        let event = json!({"type":"daily_checkin","ts":now().timestamp_millis()});
        import_local(pool, "retention", "one.json", &json!([event]))
            .await
            .unwrap();
        import_local(
            pool,
            "retention",
            "two.json",
            &json!([event, {"type":"daily_checkin","ts":"bad"}]),
        )
        .await
        .unwrap();
        import_local(
            pool,
            "user_segments",
            "segment.json",
            &json!({"segment":"returning","date":"Wed Nov 25 2026"}),
        )
        .await
        .unwrap();
        import_local(
            pool,
            "user_segments",
            "weird.json",
            &json!({"segment":"never-seen","date":"Wed Nov 25 2026"}),
        )
        .await
        .unwrap();
        let report = activity_at(pool, Some(30), now()).await.unwrap();
        assert_eq!(report.active_days, 2);
        assert_eq!(report.reviews, 2);
        assert_eq!(report.segment, Some("churned"));
        assert_eq!(
            report
                .returns
                .iter()
                .map(|row| row.status)
                .collect::<Vec<_>>(),
            ["observed", "unobserved", "insufficient"]
        );
        assert_eq!(report.archived_activity[0].count, 1);
        assert_eq!(report.archived_segments[0].segment, "returning");
        assert_eq!(report.invalid_archive_records, 2);
        assert!(activity_at(pool, Some(1), now()).await.is_err());
    }

    #[tokio::test]
    async fn progress_requires_comparable_scores_and_keeps_unknown_usage_null_across_reopen() {
        let directory =
            std::env::temp_dir().join(format!("mjb030-insights-{}", uuid::Uuid::new_v4()));
        let path = directory.join("insights.db");
        let db = Database::open(&path).await.unwrap();
        let pool = db.pool();
        review(pool, "old", "2026-11-01T11:00:00Z", 100, "1", "legacy_ai").await;
        review(pool, "a", "2026-11-02T11:00:00Z", 62, "1", "rust_scoring").await;
        review(pool, "b", "2026-11-03T11:00:00Z", 83, "2", "rust_scoring").await;
        import_local(
            pool,
            "achievements",
            "archive.json",
            &json!({"score_90":"2026-11-02T00:00:00Z"}),
        )
        .await
        .unwrap();
        for count in [3, 5, 5] {
            import_local(
                pool,
                "usage",
                "usage.json",
                &json!({"freeUsed":count,"freeLimit":3,"periodStart":"2026-11-01T00:00:00Z"}),
            )
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO ai_call_log(id,owner_id,task_type,provider_id,model,created_at)
             VALUES('no-usage',?1,'analysis','local','mock','2026-11-12T11:00:00Z')",
        )
        .bind(OWNER_ID)
        .execute(pool)
        .await
        .unwrap();
        let before = progress_at(pool, Some(30), 0, now()).await.unwrap();
        assert!(before.achievements[5].unlocked_on.is_none());
        assert!(before.achievements[4].unlocked_on.is_none());
        assert!(before.achievements[4].archived_unlock.is_some());
        assert_eq!(before.achievements[1].progress, 2);
        assert_eq!(
            (
                before.archived_usage[0].observed_min,
                before.archived_usage[0].observed_max
            ),
            (3, 5)
        );
        assert_eq!(before.total_records, 1);
        assert!(
            before.usage[0].total_tokens.is_none() && before.usage[0].estimated_cost_cny.is_none()
        );

        review(pool, "c", "2026-11-04T11:00:00Z", 87, "2", "rust_scoring").await;
        let after = progress_at(pool, Some(30), 0, now()).await.unwrap();
        assert_eq!(
            after.achievements[5].unlocked_on.unwrap().to_string(),
            "2026-11-04"
        );
        assert_eq!(
            progress_at(pool, Some(30), 1, now())
                .await
                .unwrap()
                .usage
                .len(),
            0
        );
        let expected = serde_json::to_value(after).unwrap();
        db.pool().close().await;
        drop(db);
        let reopened = Database::open(&path).await.unwrap();
        let actual = progress_at(reopened.pool(), Some(30), 0, now())
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(actual).unwrap(), expected);
        reopened.pool().close().await;
        drop(reopened);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
