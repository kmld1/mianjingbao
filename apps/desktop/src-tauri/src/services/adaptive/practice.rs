use super::*;
use repo::training::{NewTrainingTask, insert_task};
use sha2::{Digest, Sha256};

pub(super) async fn schedule(
    conn: &mut sqlx::SqliteConnection,
    case: &str,
    action: Action,
    time: DateTime<Utc>,
) -> Result<String, AppError> {
    let (enabled,prefs):(bool,String)=sqlx::query_as("SELECT s.enabled,coalesce(c.preferences,'{}')
      FROM coach_settings s LEFT JOIN coach_preferences c ON c.case_id=? WHERE s.owner_id='local_owner'")
        .bind(case).fetch_one(&mut *conn).await.map_err(map_sqlx)?;
    let preferences: Preferences = if enabled {
        serde_json::from_str(&prefs).map_err(|_| stale())?
    } else {
        Preferences::default()
    };
    let en = preferences.language == "en";
    let mut parent = String::new();
    let mut difficulty = "medium".to_string();
    let mut baseline = 0i64;
    let mut skill = "ownership".to_string();
    let (kind, source, evidence, quote, goal, method, delayed, question) = match action {
        Action::Practice {
            source,
            source_id,
            evidence_id,
            quote,
            goal,
            method,
            delayed,
        } => {
            if quote.trim().is_empty()
                || quote.chars().count() > 600
                || goal.trim().is_empty()
                || goal.chars().count() > 240
            {
                return Err(AppError::validation(
                    "需选取复盘原句（最多 600 字）并填写训练目标（最多 240 字）。",
                ));
            }
            let mut question = String::new();
            let mut origin = String::new();
            if let Some(ref id) = evidence_id {
                let row=sqlx::query("SELECT e.task_id,e.question_text,e.current_answer,e.dimension
                   FROM coach_live_evidence e WHERE e.case_id=? AND e.id=? AND e.owner_id='local_owner'")
                   .bind(case).bind(id).fetch_optional(&mut *conn).await.map_err(map_sqlx)?.ok_or_else(stale)?;
                question = row
                    .get::<Option<String>, _>("question_text")
                    .unwrap_or_default();
                origin = row.get("task_id");
                let dim: &str = row.get("dimension");
                if !dim.is_empty() && dim != "interview" {
                    skill = dim.into()
                }
                if source == "evidence"
                    && (id != &source_id
                        || !row
                            .get::<Option<&str>, _>("current_answer")
                            .unwrap_or_default()
                            .contains(quote.trim()))
                {
                    return Err(stale());
                }
            }
            if evidence_id.is_some() && !matches!(source.as_str(), "evidence" | "report") {
                return Err(stale());
            }
            match source.as_str() {
                "report" => {
                    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM report_document r
                      WHERE r.id=? AND r.owner_id='local_owner' AND r.deleted_at IS NULL AND instr(r.markdown,?)>0
                      AND ((r.source_id=? AND r.kind IN ('interview','training')) OR
                        (r.kind='analysis' AND ?='' AND EXISTS(SELECT 1 FROM analysis a WHERE a.id=r.source_id AND a.case_id=? AND a.deleted_at IS NULL))))")
                        .bind(&source_id).bind(&quote).bind(&origin).bind(&origin).bind(case).fetch_one(&mut *conn).await.map_err(map_sqlx)?;
                    if !valid {
                        return Err(stale());
                    }
                }
                "outcome" | "debrief" => {
                    let sql = if source == "outcome" {
                        "SELECT EXISTS(SELECT 1 FROM interview_outcome i JOIN preparation_case p ON p.id=? AND p.owner_id=i.owner_id
                        WHERE i.id=? AND i.deleted_at IS NULL AND i.role=p.role AND (p.company='' OR i.company=p.company) AND instr(i.summary,?)>0)"
                    } else {
                        "SELECT EXISTS(SELECT 1 FROM failure_debrief i JOIN preparation_case p ON p.id=? AND p.owner_id=i.owner_id
                        WHERE i.id=? AND i.role=p.role AND (p.company='' OR i.company=p.company) AND instr(i.summary,?)>0)"
                    };
                    let valid: bool = sqlx::query_scalar(sql)
                        .bind(case)
                        .bind(&source_id)
                        .bind(&quote)
                        .fetch_one(&mut *conn)
                        .await
                        .map_err(map_sqlx)?;
                    if !valid {
                        return Err(AppError::validation("请先选择公司与岗位一致的档案。"));
                    }
                }
                "evidence" if evidence_id.is_some() => {}
                _ => return Err(stale()),
            }
            if ["取舍", "选型", "tradeoff", "trade-off"]
                .iter()
                .any(|w| goal.to_lowercase().contains(w))
            {
                skill = "tradeoff".into()
            }
            if question.is_empty() {
                question = if en {
                    format!("Use a real example to answer this question. {goal}")
                } else {
                    format!("请结合一次实际经历回答：{goal}")
                }
            }
            (
                source,
                source_id,
                evidence_id,
                quote,
                goal,
                method,
                delayed,
                question,
            )
        }
        Action::Transfer {
            parent_id,
            method,
            delayed,
        } => {
            let row=sqlx::query("SELECT t.question_text,t.target_weakness,t.skill_key,t.difficulty,t.post_score,
                p.source_kind,p.source_id,p.evidence_id,p.quote FROM training_task t JOIN coach_practice p ON p.task_id=t.id
                WHERE t.id=? AND t.owner_id='local_owner' AND t.case_id=? AND t.status='completed'
                AND p.valid=1 AND EXISTS(SELECT 1 FROM coach_live_evidence e WHERE e.task_id=t.id
                  AND e.source_kind='training' AND e.case_id=t.case_id AND e.current_answer=e.answer_excerpt)
                AND (p.evidence_id IS NULL OR EXISTS(SELECT 1 FROM coach_live_evidence e WHERE e.id=p.evidence_id AND e.case_id=t.case_id))")
                .bind(&parent_id).bind(case).fetch_optional(&mut *conn).await.map_err(map_sqlx)?.ok_or_else(stale)?;
            parent = parent_id;
            baseline = row.get("post_score");
            difficulty = row.get("difficulty");
            skill = row.get("skill_key");
            let previous: &str = row.get("question_text");
            let bank = questions(&skill, en);
            // Prefer a scenario the user has not seen, and reuse the oldest only
            // when every alternative has been exercised.
            let history:Vec<String>=sqlx::query_scalar("SELECT t.question_text FROM training_task t
               JOIN coach_practice p ON p.task_id=t.id WHERE p.valid=1 AND t.case_id=? AND t.skill_key=?
               AND t.owner_id='local_owner' ORDER BY t.rowid DESC LIMIT 64")
               .bind(case).bind(&skill).fetch_all(&mut *conn).await.map_err(map_sqlx)?;
            let question = bank
                .iter()
                .copied()
                .filter(|q| *q != previous)
                .min_by_key(|q| {
                    std::cmp::Reverse(history.iter().position(|s| s == q).unwrap_or(usize::MAX))
                })
                .ok_or_else(stale)?;
            (
                row.get("source_kind"),
                row.get("source_id"),
                row.get("evidence_id"),
                row.get("quote"),
                row.get("target_weakness"),
                method,
                delayed,
                question.to_string(),
            )
        }
        _ => return Err(stale()),
    };
    if !["outline", "example"].contains(&method.as_str()) {
        return Err(stale());
    }
    let (version, enabled): (i64, bool) =
        sqlx::query_as("SELECT version,enabled FROM coach_method WHERE case_id=? AND method=?")
            .bind(case)
            .bind(&method)
            .fetch_optional(&mut *conn)
            .await
            .map_err(map_sqlx)?
            .unwrap_or((1, true));
    if !enabled {
        return Err(AppError::conflict("这项练法已停用。"));
    }
    let key = hex::encode(Sha256::digest(
        json!([case, kind, source, evidence, quote, goal, parent]).to_string(),
    ));
    if let Some(id) =
        sqlx::query_scalar("SELECT task_id FROM coach_practice WHERE event_key=? AND valid=1")
            .bind(&key)
            .fetch_optional(&mut *conn)
            .await
            .map_err(map_sqlx)?
    {
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let now = time.to_rfc3339();
    let mut interval = 1;
    if enabled {
        let mut history = live_observations(conn, case).await?;
        let plan = rank::recommend(&mut history, &preferences, &goal, time);
        if plan.focus == skill {
            if parent.is_empty() {
                difficulty = plan.difficulty
            } else {
                interval = plan.interval_days.max(1)
            }
        }
    }
    let task = NewTrainingTask {
        title: short(&goal, 60),
        target_weakness: goal,
        skill_key: skill,
        question_kind: if parent.is_empty() {
            "rewrite"
        } else {
            "transfer"
        }
        .into(),
        question_text: question,
        case_id: Some(case.into()),
        difficulty,
        priority: "high".into(),
        parent_task_id: parent,
    };
    insert_task(conn, &task, &id, &now).await?;
    sqlx::query("UPDATE training_task SET pre_score=? WHERE id=?")
        .bind(baseline)
        .bind(&id)
        .execute(&mut *conn)
        .await
        .map_err(map_sqlx)?;
    let due = if delayed {
        time + chrono::Duration::days(interval)
    } else {
        time
    };
    sqlx::query("INSERT INTO coach_practice(task_id,source_id,source_kind,quote,evidence_id,method,version,due_at,event_key)
        VALUES(?,?,?,?,?,?,?,?,?)").bind(&id).bind(source).bind(kind).bind(quote).bind(evidence).bind(method).bind(version).bind(due.to_rfc3339()).bind(key)
        .execute(&mut *conn).await.map_err(map_sqlx)?;
    Ok(id)
}

fn questions(skill: &str, en: bool) -> &'static [&'static str] {
    match (skill, en) {
        ("tradeoff", false) => &[
            "假如交付时间缩短一半，你会舍弃哪个方案？为什么？",
            "如果数据量扩大十倍，比较两种可行方案和各自代价。",
            "如果只能保留一个质量指标，你会如何取舍并验证？",
            "依赖的外部服务出现限流，比较降级与切换服务的影响。",
            "如果团队人数减半，哪些维护成本会改变你的决定？",
            "从旧系统迁移时，你如何比较分批切换与一次切换的风险？",
        ],
        ("tradeoff", true) => &[
            "With half the time to deliver, which option would you drop and why?",
            "Compare two solutions if data volume grows tenfold.",
            "If you could keep just one quality metric, how would you choose and test it?",
            "A dependency throttles requests. Compare degrading gracefully with switching services.",
            "How would a smaller team change your decision about maintenance cost?",
            "Compare the risks of a phased migration and a single cutover.",
        ],
        (_, false) => &[
            "一次上线回归中，你亲自做了什么？如何证明修复有效？",
            "交接项目时，哪项决定是你做的？同事如何复核结果？",
            "回想一次需求变化，你负责的部分怎样调整？结果有何依据？",
            "举一次协作中意见不一致的例子。你采取了什么行动，如何判断效果？",
            "遇到用户反馈的问题时，你如何独立缩小范围并验证原因？",
            "选一个你亲自完成的交付物。如果缺少它，会发生什么？",
        ],
        (_, true) => &[
            "What did you personally do about a regression? How did you verify the fix?",
            "Which decision did you own at handoff? How could a colleague check it?",
            "When requirements changed, how did you adapt your work and verify the result?",
            "Describe a disagreement. What action did you take, and how did you assess its effect?",
            "How did you personally narrow down and verify the cause of a customer issue?",
            "Choose a deliverable you produced. What would happen without it?",
        ],
    }
}
