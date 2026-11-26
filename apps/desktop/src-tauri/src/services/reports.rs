//! G5/G6 正式报告：面试与训练的 Markdown 生成、落盘与恢复。
//!
//! - 报告只基于已完成且输出完整的会话/任务；未完成状态拒绝生成。
//! - 报告内容由确定性程序拼装；模型只贡献评分输入与反馈片段。
//! - 报告写入复用 `repo::report` 的意图日志与版本链，文件与 SQLite 一致性由该层保证。

use std::path::Path;

use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::contracts::Locale;
use crate::db::models::{InterviewSession, ReportDocument, TrainingTask};
use crate::db::repo;
use crate::error::AppError;

pub const INTERVIEW_REPORT_KIND: &str = "interview";
pub const TRAINING_REPORT_KIND: &str = "training";

fn escape_inline(value: &str) -> String {
    value.replace(['\r', '\n'], " ").trim().to_string()
}

fn format_dimensions(dimensions: &Value, locale: Locale) -> String {
    let Some(map) = dimensions.as_object() else {
        return if locale == Locale::En {
            "(no dimension data)".into()
        } else {
            "（无维度数据）".into()
        };
    };
    let mut lines = String::from(if locale == Locale::En {
        "| Dimension | Score |
| --- | --- |
"
    } else {
        "| 维度 | 分数 |
| --- | --- |
"
    });
    for (name, score) in map {
        lines.push_str(&format!(
            "| {} | {} |
",
            escape_inline(name),
            score.as_i64().map(|n| n.to_string()).unwrap_or_default()
        ));
    }
    lines
}

fn localized_status(locale: Locale, status: &str) -> &'static str {
    let pair = match status {
        "pending" => ("待处理", "Pending"),
        "active" => ("进行中", "Active"),
        "paused" => ("已暂停", "Paused"),
        "completed" => ("已完成", "Completed"),
        "aborted" => ("已中止", "Aborted"),
        "skipped" => ("已跳过", "Skipped"),
        _ => return "",
    };
    if locale == Locale::En { pair.1 } else { pair.0 }
}

fn localized_difficulty(locale: Locale, value: &str) -> &'static str {
    let pair = match value {
        "easy" => ("简单", "Easy"),
        "medium" => ("中等", "Medium"),
        "hard" => ("困难", "Hard"),
        _ => return "",
    };
    if locale == Locale::En { pair.1 } else { pair.0 }
}

fn localized_status_text(locale: Locale, status: &str) -> String {
    let text = localized_status(locale, status);
    if text.is_empty() {
        status.to_string()
    } else {
        text.to_string()
    }
}

fn localized_difficulty_text(locale: Locale, value: &str) -> String {
    let text = localized_difficulty(locale, value);
    if text.is_empty() {
        value.to_string()
    } else {
        text.to_string()
    }
}

pub fn interview_markdown(session: &InterviewSession, locale: Locale) -> String {
    let s = |zh: &'static str, en: &'static str| if locale == Locale::En { en } else { zh };
    let sep = if locale == Locale::En { ": " } else { "：" };
    let comma = if locale == Locale::En { ", " } else { "，" };
    let semi = if locale == Locale::En { "; " } else { "；" };
    let open = if locale == Locale::En { " (" } else { "（" };
    let close = if locale == Locale::En { ")" } else { "）" };
    let mut out = String::new();
    out.push_str(&format!(
        "# {} · {}\n\n",
        s("模拟面试报告", "Mock interview report"),
        escape_inline(&session.target_role)
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("会话 ID", "Session ID"),
        session.id
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("状态", "Status"),
        localized_status_text(locale, &session.status)
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("面试模式", "Interview mode"),
        session.mode
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("目标岗位", "Target role"),
        escape_inline(&session.target_role)
    ));
    out.push_str(&format!(
        "- {}{sep}{} / {}\n",
        s("轮次", "Rounds"),
        session.rounds.len(),
        session.total_rounds
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("正式总分", "Formal score"),
        session
            .overall_score
            .map(|score| format!("{score} / 100"))
            .unwrap_or_else(|| s("未生成", "Not generated").into())
    ));
    out.push_str(&format!(
        "- {}{sep}{}{}{}{}\n",
        s("评分来源", "Score source"),
        session.score_source,
        open,
        s("Rust 确定性评分", "Rust deterministic scoring"),
        close
    ));
    out.push_str(&format!(
        "- Rubric{sep}{}@{}\n",
        session.rubric_key, session.rubric_version
    ));
    out.push_str(&format!(
        "- {}{sep}{} / {}\n",
        s("模型来源", "Model source"),
        session.provider_id,
        session.model_id
    ));
    out.push_str(&format!(
        "- {}{sep}{} {}{}{} {}
",
        s("Prompt 版本", "Prompt versions"),
        s("问题", "questions"),
        session.question_prompt_version,
        comma,
        s("评估", "evaluation"),
        session.evaluation_prompt_version
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("创建时间", "Created at"),
        session.created_at
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("完成时间", "Completed at"),
        session.updated_at
    ));
    if let Some(group) = &session.evidence_group_id {
        out.push_str(&format!(
            "- {}{sep}{}\n",
            s("证据组", "Evidence group"),
            group
        ));
    }
    if !session.jd_summary.trim().is_empty() {
        out.push_str(&format!(
            "\n## {}\n\n{}\n",
            s("JD 摘要", "JD summary"),
            session.jd_summary.trim()
        ));
    }
    out.push_str(&format!("\n## {}\n\n", s("面试轮次", "Interview rounds")));
    for round in &session.rounds {
        let round_heading = if locale == Locale::En {
            format!("Round {}", round.round_index + 1)
        } else {
            format!("第 {} 题", round.round_index + 1)
        };
        out.push_str(&format!("### {round_heading}\n\n"));
        out.push_str(&format!(
            "**{}**{sep}{}\n\n",
            s("问题", "Question"),
            round.question.trim()
        ));
        out.push_str(&format!(
            "**{}**{sep}{}\n\n",
            s("回答", "Answer"),
            round.answer.trim()
        ));
        out.push_str(&format!(
            "**{}**{sep}{} / 100\n\n",
            s("得分", "Score"),
            round.score
        ));
        if !round.follow_up_question.trim().is_empty() {
            out.push_str(&format!(
                "**{}**{open}{}{close}{sep}{}\n\n",
                s("追问", "Follow-up"),
                round.follow_up_type,
                round.follow_up_question.trim()
            ));
        }
        if round
            .dimensions
            .as_object()
            .is_some_and(|map| !map.is_empty())
        {
            out.push_str(&format!(
                "**{}**{sep}\n\n",
                s("维度评分", "Dimension scores")
            ));
            out.push_str(&format_dimensions(&round.dimensions, locale));
            out.push('\n');
        }
        out.push_str(&format!(
            "**{}**{sep}{}\n\n",
            s("反馈", "Feedback"),
            round.feedback.trim()
        ));
        if !round.improvement_tip.trim().is_empty() {
            out.push_str(&format!(
                "**{}**{sep}{}\n\n",
                s("改进建议", "Improvement"),
                round.improvement_tip.trim()
            ));
        }
        out.push_str(&format!(
            "- {} {sep}{} / {}{semi}Prompt{sep}{}\n\n",
            s("模型", "Model"),
            round.provider_id,
            round.model_id,
            round.prompt_version
        ));
        out.push_str("---\n\n");
    }
    out.push_str(&format!(
        "> {}\n",
        s(
            "报告由确定性规则拼装；不包含录用概率或通过率推断。",
            "This report is assembled by deterministic rules and contains no hiring or pass probability."
        )
    ));
    out
}

pub async fn generate_interview_report(
    pool: &SqlitePool,
    reports_dir: &Path,
    session_id: &str,
    locale: Locale,
) -> Result<ReportDocument, AppError> {
    let session = repo::interview::get(pool, session_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "面试会话不存在。"))?;
    if session.status != "completed" {
        return Err(AppError::conflict("面试尚未完成，不能生成正式报告。"));
    }
    if session.rounds.is_empty()
        || session
            .rounds
            .iter()
            .any(|round| round.answer.trim().is_empty() || round.output_status != "complete")
    {
        return Err(AppError::conflict(
            "面试仍有未完成或输出不完整的轮次，不能生成正式报告。",
        ));
    }
    let markdown = interview_markdown(&session, locale);
    repo::report::upsert_generated(
        pool,
        reports_dir,
        repo::report::NewReport {
            kind: INTERVIEW_REPORT_KIND.into(),
            source_id: session.id.clone(),
            title: if locale == Locale::En {
                format!("Mock interview report · {}", session.target_role)
            } else {
                format!("模拟面试报告 · {}", session.target_role)
            },
            markdown,
            source_route: format!("/object/interview/{}", session.id),
            related_links: json!([
                { "kind": "interview", "id": session.id },
                { "kind": "case", "id": session.case_id }
            ]),
            generated_revision: format!(
                "{}@{}:{}@{}",
                session.rubric_key, session.rubric_version, session.provider_id, session.model_id
            ),
        },
    )
    .await
}

/// 读取面试报告；缺失时按当前正式数据重建（可恢复，不覆盖用户编辑中的外部修改）。
pub async fn ensure_interview_report(
    pool: &SqlitePool,
    reports_dir: &Path,
    session_id: &str,
    locale: Locale,
) -> Result<ReportDocument, AppError> {
    if let Some(report) =
        repo::report::ensure_saved_generated(pool, reports_dir, INTERVIEW_REPORT_KIND, session_id)
            .await?
    {
        return Ok(report);
    }
    generate_interview_report(pool, reports_dir, session_id, locale).await
}

pub struct TrainingEvidence {
    id: String,
    rubric_breakdown: Value,
    provider_id: Option<String>,
    model_id: Option<String>,
    operation_id: Option<String>,
    created_at: String,
}

async fn training_evidence(
    pool: &SqlitePool,
    task_id: &str,
) -> Result<Option<TrainingEvidence>, AppError> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT id, rubric_breakdown_json, scorer_provider_id, scorer_model, operation_id, created_at
         FROM evidence_chain WHERE owner_id = 'local_owner' AND task_id = ?1
           AND memory_status = 'active' AND source_kind = 'training'
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(task_id)
    .fetch_optional(pool)
    .await
    .map_err(crate::db::map_sqlx)?;
    Ok(row.map(|row| TrainingEvidence {
        id: row.get("id"),
        rubric_breakdown: row
            .get::<Option<String>, _>("rubric_breakdown_json")
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_else(|| json!([])),
        provider_id: row.get("scorer_provider_id"),
        model_id: row.get("scorer_model"),
        operation_id: row.get("operation_id"),
        created_at: row.get("created_at"),
    }))
}

async fn training_provenance(pool: &SqlitePool, task_id: &str) -> Result<Option<Value>, AppError> {
    use sqlx::Row;
    let row = sqlx::query(
        "SELECT provider_id, model_id, model_version, prompt_version, prompt_sha256,
                rubric_key, rubric_version, parameters_json
         FROM training_evaluation_provenance WHERE owner_id = 'local_owner' AND task_id = ?1
         ORDER BY rowid DESC LIMIT 1",
    )
    .bind(task_id)
    .fetch_optional(pool)
    .await
    .map_err(crate::db::map_sqlx)?;
    Ok(row.map(|row| {
        json!({
            "providerId": row.get::<String, _>("provider_id"),
            "modelId": row.get::<String, _>("model_id"),
            "modelVersion": row.get::<Option<String>, _>("model_version"),
            "promptVersion": row.get::<String, _>("prompt_version"),
            "promptSha256": row.get::<String, _>("prompt_sha256"),
            "rubricKey": row.get::<String, _>("rubric_key"),
            "rubricVersion": row.get::<String, _>("rubric_version"),
            "parameters": serde_json::from_str::<Value>(&row.get::<String, _>("parameters_json"))
                .unwrap_or(Value::Null),
        })
    }))
}

async fn training_trend(
    pool: &SqlitePool,
    skill_key: &str,
    exclude_id: &str,
) -> Result<Vec<(String, u8, String)>, AppError> {
    use sqlx::Row;
    let rows = sqlx::query(
        "SELECT title, post_score, completed_at FROM training_task
         WHERE owner_id = 'local_owner' AND skill_key = ?1 AND status = 'completed'
           AND id <> ?2 AND completed_at IS NOT NULL
         ORDER BY completed_at DESC LIMIT 6",
    )
    .bind(skill_key)
    .bind(exclude_id)
    .fetch_all(pool)
    .await
    .map_err(crate::db::map_sqlx)?;
    Ok(rows
        .iter()
        .map(|row| {
            (
                row.get::<String, _>("title"),
                row.get::<i64, _>("post_score").clamp(0, 100) as u8,
                row.get::<String, _>("completed_at"),
            )
        })
        .collect())
}

pub fn training_markdown(
    task: &TrainingTask,
    evidence: Option<&TrainingEvidence>,
    provenance: Option<&Value>,
    generation: Option<&Value>,
    trend: &[(String, u8, String)],
    role_result: Option<&Value>,
    locale: Locale,
) -> String {
    let s = |zh: &'static str, en: &'static str| if locale == Locale::En { en } else { zh };
    let sep = if locale == Locale::En { ": " } else { "：" };
    let semi = if locale == Locale::En { "; " } else { "；" };
    let open = if locale == Locale::En { " (" } else { "（" };
    let close = if locale == Locale::En { ")" } else { "）" };
    let mut out = String::new();
    out.push_str(&format!(
        "# {} · {}\n\n",
        s("训练报告", "Training report"),
        escape_inline(&task.title)
    ));
    out.push_str(&format!("- {}{sep}{}\n", s("任务 ID", "Task ID"), task.id));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("状态", "Status"),
        localized_status_text(locale, &task.status)
    ));
    out.push_str(&format!(
        "- {}{sep}{}{semi}{}{sep}{}{semi}{}{sep}{}
",
        s("类型", "Type"),
        task.task_type,
        s("难度", "Difficulty"),
        localized_difficulty_text(locale, &task.difficulty),
        s("优先级", "Priority"),
        task.priority
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("技能", "Skill"),
        task.skill_key
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("目标短板", "Target weakness"),
        escape_inline(&task.target_weakness)
    ));
    out.push_str(&format!(
        "- {}{sep}{} / 100\n",
        s("正式得分", "Formal score"),
        task.post_score
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("前置得分", "Pre score"),
        task.pre_score
    ));
    out.push_str(&format!(
        "- Rubric{sep}{}@{}\n",
        task.rubric_key, task.rubric_version
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("创建时间", "Created at"),
        task.created_at
    ));
    if let Some(completed) = &task.completed_at {
        out.push_str(&format!(
            "- {}{sep}{completed}\n",
            s("完成时间", "Completed at")
        ));
    }
    if let Some(generation) = generation {
        out.push_str(&format!(
            "- {}{sep}{} / {}{semi}{} {}\n",
            s("生成依据", "Generation basis"),
            generation["sourceKind"].as_str().unwrap_or(""),
            generation["sourceId"].as_str().unwrap_or(""),
            s("来源快照", "Source snapshot"),
            generation["basis"]
        ));
    }
    if let Some(provenance) = provenance {
        out.push_str(&format!(
            "- {}{sep}{} / {}{semi}Prompt{sep}{}{semi}Prompt SHA-256{sep}{}\n",
            s("模型来源", "Model source"),
            provenance["providerId"].as_str().unwrap_or(""),
            provenance["modelId"].as_str().unwrap_or(""),
            provenance["promptVersion"].as_str().unwrap_or(""),
            provenance["promptSha256"].as_str().unwrap_or("")
        ));
    }
    out.push_str(&format!("\n## {}\n\n", s("训练题目", "Training question")));
    out.push_str(&format!("{}\n\n", task.question_text.trim()));
    out.push_str(&format!("## {}\n\n", s("用户提交内容", "User answer")));
    out.push_str(&format!("{}\n\n", task.answer_text.trim()));
    out.push_str(&format!(
        "## {}\n\n",
        s("评分与反馈", "Scoring and feedback")
    ));
    out.push_str(&format!(
        "- {}{sep}{} / 100{}\n",
        s("正式得分", "Formal score"),
        task.post_score,
        open.to_string() + s("确定性 Rubric", "deterministic rubric") + close
    ));
    out.push_str(&format!(
        "- {}{sep}{}\n",
        s("反馈", "Feedback"),
        task.feedback.trim()
    ));
    if !task.next_action.trim().is_empty() {
        out.push_str(&format!(
            "- {}{sep}{}\n",
            s("下一步", "Next step"),
            task.next_action.trim()
        ));
    }
    if let Some(evidence) = evidence {
        out.push_str(&format!("\n### {}\n\n", s("维度评分", "Dimension scores")));
        if let Some(items) = evidence.rubric_breakdown.as_array() {
            out.push_str(if locale == Locale::En {
                "| Dimension | Score |\n| --- | --- |\n"
            } else {
                "| 维度 | 分数 |\n| --- | --- |\n"
            });
            for item in items {
                out.push_str(&format!(
                    "| {} | {} |\n",
                    item["dimension"].as_str().unwrap_or(""),
                    item["score"].as_i64().unwrap_or(0)
                ));
            }
        }
        out.push_str(&format!(
            "\n- {}{sep}{}\n",
            s("证据 ID", "Evidence ID"),
            evidence.id
        ));
        out.push_str(&format!(
            "- {}{sep}{} / {}\n",
            s("证据评分来源", "Evidence score source"),
            evidence.provider_id.as_deref().unwrap_or("deterministic"),
            evidence.model_id.as_deref().unwrap_or("")
        ));
        if let Some(operation) = &evidence.operation_id {
            out.push_str(&format!(
                "- {}{sep}{operation}\n",
                s("请求编号", "Request ID")
            ));
        }
        out.push_str(&format!(
            "- {}{sep}{}\n",
            s("证据时间", "Evidence time"),
            evidence.created_at
        ));
    }
    if let Some(result) = role_result {
        out.push_str(&format!(
            "\n## {}\n\n",
            s("岗位任务证据卡", "Role task evidence card")
        ));
        let card = &result["evidenceCard"];
        for (label_zh, label_en, value) in [
            ("岗位", "Role", &card["role"]),
            ("场景", "Scenario", &card["scenario"]),
            ("STAR 故事", "STAR story", &card["starStory"]),
            ("简历一句话", "Resume line", &card["resumeLine"]),
            (
                "反问准备",
                "Reverse-question prep",
                &card["reverseQuestionPrep"],
            ),
            (
                "下一步训练建议",
                "Next training advice",
                &card["nextTrainingAdvice"],
            ),
        ] {
            if let Some(text) = value.as_str().filter(|text| !text.trim().is_empty()) {
                out.push_str(&format!(
                    "- {}{sep}{}\n",
                    s(label_zh, label_en),
                    text.trim()
                ));
            }
        }
        for (label_zh, label_en, key) in [
            ("亮点", "Highlights", "highlights"),
            ("缺失证据", "Missing evidence", "missingEvidence"),
        ] {
            if let Some(items) = card[key].as_array().filter(|items| !items.is_empty()) {
                out.push_str(&format!("\n### {}\n\n", s(label_zh, label_en)));
                for item in items.iter().filter_map(Value::as_str) {
                    out.push_str(&format!("- {item}\n"));
                }
            }
        }
        for (label_zh, label_en, key) in [
            ("改进计划", "Improvement plan", "improvementPlan"),
            ("推荐训练", "Recommended training", "nextTrainingTasks"),
        ] {
            if let Some(items) = result[key].as_array().filter(|items| !items.is_empty()) {
                out.push_str(&format!("\n### {}\n\n", s(label_zh, label_en)));
                for item in items.iter().filter_map(Value::as_str) {
                    out.push_str(&format!("- {item}\n"));
                }
            }
        }
        if let Some(note) = result["confidenceNote"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
        {
            out.push_str(&format!(
                "\n- {}{sep}{}\n",
                s("可信度说明", "Confidence note"),
                note.trim()
            ));
        }
    }
    out.push_str(&format!("\n## {}\n\n", s("技能变化", "Skill change")));
    out.push_str(&format!(
        "- {} {}{sep}{} → {}\n",
        s("技能", "Skill"),
        task.skill_key,
        task.pre_score,
        task.post_score
    ));
    out.push_str(&format!("\n## {}\n\n", s("历史趋势", "History trend")));
    if trend.is_empty() {
        out.push_str(&format!(
            "{}\n",
            s(
                "暂无同技能历史记录（证据不足，不生成趋势结论）。",
                "No history for this skill yet (insufficient evidence; no trend is inferred)."
            )
        ));
    } else {
        out.push_str(if locale == Locale::En {
            "| Time | Task | Score |\n| --- | --- | --- |\n"
        } else {
            "| 时间 | 任务 | 得分 |\n| --- | --- | --- |\n"
        });
        for (title, score, completed_at) in trend {
            out.push_str(&format!(
                "| {} | {} | {} |\n",
                completed_at,
                escape_inline(title),
                score
            ));
        }
    }
    out.push_str(&format!(
        "\n## {}\n\n",
        s("后续训练建议", "Follow-up training advice")
    ));
    if task.next_action.trim().is_empty() {
        out.push_str(&format!(
            "{}\n",
            s(
                "暂无确定性建议；可在训练中心继续同技能复测。",
                "No deterministic advice yet; continue with a same-skill retest in the training center."
            )
        ));
    } else {
        out.push_str(&format!("{}\n", task.next_action.trim()));
    }
    out.push_str(&format!(
        "\n> {}\n",
        s(
            "报告由确定性规则拼装；不包含录用概率或通过率推断。",
            "This report is assembled by deterministic rules and contains no hiring or pass probability."
        )
    ));
    out
}

pub async fn generate_training_report(
    pool: &SqlitePool,
    reports_dir: &Path,
    task_id: &str,
    locale: Locale,
) -> Result<ReportDocument, AppError> {
    let task = repo::training::get(pool, task_id)
        .await?
        .ok_or_else(|| AppError::new("NOT_FOUND", "训练任务不存在。"))?;
    if task.status != "completed" {
        return Err(AppError::conflict("训练尚未完成，不能生成正式报告。"));
    }
    if task.answer_text.trim().is_empty() {
        return Err(AppError::conflict("训练回答缺失，不能生成正式报告。"));
    }
    let evidence = training_evidence(pool, task_id).await?;
    let provenance = training_provenance(pool, task_id).await?;
    let generation = repo::training::generation_basis(pool, task_id).await?;
    let trend = training_trend(pool, &task.skill_key, task_id).await?;
    let role_result = if task.question_kind == "role-task" {
        repo::role_task::completed_for_task(pool, task_id)
            .await?
            .and_then(|value| serde_json::to_value(value).ok())
    } else {
        None
    };
    let markdown = training_markdown(
        &task,
        evidence.as_ref(),
        provenance.as_ref(),
        generation.as_ref(),
        &trend,
        role_result.as_ref(),
        locale,
    );
    repo::report::upsert_generated(
        pool,
        reports_dir,
        repo::report::NewReport {
            kind: TRAINING_REPORT_KIND.into(),
            source_id: task.id.clone(),
            title: if locale == Locale::En {
                format!("Training report · {}", task.title)
            } else {
                format!("训练报告 · {}", task.title)
            },
            markdown,
            source_route: format!("/object/training/{}", task.id),
            related_links: json!([
                { "kind": "training", "id": task.id },
                { "kind": "case", "id": task.case_id }
            ]),
            generated_revision: format!("{}@{}", task.rubric_key, task.rubric_version),
        },
    )
    .await
}

pub async fn ensure_training_report(
    pool: &SqlitePool,
    reports_dir: &Path,
    task_id: &str,
    locale: Locale,
) -> Result<ReportDocument, AppError> {
    if let Some(report) =
        repo::report::ensure_saved_generated(pool, reports_dir, TRAINING_REPORT_KIND, task_id)
            .await?
    {
        return Ok(report);
    }
    generate_training_report(pool, reports_dir, task_id, locale).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::db::repo::interview::{NewRound, NewSession, RoundEvaluation};
    use crate::db::repo::training::{NewTrainingTask, TrainingEvaluation};

    fn temp_reports_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("mjb-reports-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn completed_interview(db: &Database) -> InterviewSession {
        let session = repo::interview::create(
            db.pool(),
            &NewSession {
                case_id: String::new(),
                target_role: "后端工程师".into(),
                jd_summary: "Rust 后端".into(),
                mode: "technical".into(),
                total_rounds: 2,
            },
        )
        .await
        .unwrap();
        repo::interview::set_session_provenance(
            db.pool(),
            &session.id,
            "ollama",
            "qwen-test",
            "interview-question-v1",
            "interview-evaluation-v1",
        )
        .await
        .unwrap();
        repo::interview::add_round(
            db.pool(),
            &session.id,
            &NewRound {
                round_index: 0,
                question: "介绍一个项目。".into(),
            },
        )
        .await
        .unwrap();
        repo::interview::evaluate_round(
            db.pool(),
            &session.id,
            0,
            &RoundEvaluation {
                answer: "我负责订单系统。".into(),
                score: 80,
                feedback: "结构清晰".into(),
                improvement_tip: "补充指标".into(),
                dimensions: json!({"logic": 80}),
                follow_up_question: "库存如何一致？".into(),
                follow_up_type: "deepen".into(),
                follow_up_reason: "验证深度".into(),
                output_status: "complete".into(),
                provider_id: "ollama".into(),
                model_id: "qwen-test".into(),
                prompt_version: "interview-evaluation-v1".into(),
            },
        )
        .await
        .unwrap();
        repo::interview::evaluate_round(
            db.pool(),
            &session.id,
            1,
            &RoundEvaluation {
                answer: "事务与幂等键。".into(),
                score: 70,
                feedback: "可补充失败恢复".into(),
                improvement_tip: String::new(),
                dimensions: json!({"logic": 70}),
                follow_up_question: String::new(),
                follow_up_type: "none".into(),
                follow_up_reason: String::new(),
                output_status: "complete".into(),
                provider_id: "ollama".into(),
                model_id: "qwen-test".into(),
                prompt_version: "interview-evaluation-v1".into(),
            },
        )
        .await
        .unwrap();
        let total = repo::interview::deterministic_total(
            &repo::interview::get(db.pool(), &session.id)
                .await
                .unwrap()
                .unwrap()
                .rounds,
        );
        repo::interview::complete(db.pool(), &session.id, total)
            .await
            .unwrap()
    }

    async fn completed_training(db: &Database) -> TrainingTask {
        let task = repo::training::create(
            db.pool(),
            &NewTrainingTask {
                title: "库存一致性训练".into(),
                target_weakness: "深度".into(),
                skill_key: "inventory".into(),
                question_kind: "scenario".into(),
                question_text: "如何保证库存一致性？".into(),
                case_id: None,
                difficulty: "medium".into(),
                priority: "high".into(),
                parent_task_id: String::new(),
            },
        )
        .await
        .unwrap();
        repo::training::complete(
            db.pool(),
            &task.id,
            "使用事务与幂等键，并补充对账任务。",
            &TrainingEvaluation {
                dimensions: vec![
                    ("relevance".into(), 80),
                    ("structure".into(), 70),
                    ("evidence".into(), 60),
                    ("depth".into(), 65),
                    ("clarity".into(), 75),
                ],
                feedback: "结构清晰，证据可更具体。".into(),
                next_action: "补充补偿流程。".into(),
                output_status: "complete".into(),
                provenance: None,
            },
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn interview_report_contains_provenance_and_is_idempotent() {
        let db = Database::open_in_memory().await.unwrap();
        let session = completed_interview(&db).await;
        let dir = temp_reports_dir();
        let report = generate_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
            .await
            .unwrap();
        assert_eq!(report.kind, INTERVIEW_REPORT_KIND);
        assert!(report.markdown.contains("正式总分：75"));
        assert!(report.markdown.contains("ollama / qwen-test"));
        assert!(report.markdown.contains("interview-evaluation-v1"));
        assert!(report.markdown.contains("库存如何一致"));
        assert!(std::fs::read_to_string(dir.join(&report.file_name)).is_ok());
        let again = generate_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
            .await
            .unwrap();
        assert_eq!(again.id, report.id);
        assert_ne!(again.revision, report.revision);
        assert_eq!(again.markdown, report.markdown);
    }

    #[tokio::test]
    async fn missing_file_is_restored_from_saved_revision_and_deleted_report_stays_deleted() {
        let db = Database::open_in_memory().await.unwrap();
        let dir = temp_reports_dir();
        let session = completed_interview(&db).await;
        let report = ensure_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
            .await
            .unwrap();
        let path = dir.join(&report.file_name);
        std::fs::remove_file(&path).unwrap();
        let recovered = ensure_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
            .await
            .unwrap();
        assert_eq!(recovered.revision, report.revision);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), report.markdown);
        std::fs::write(&path, "# External edit").unwrap();
        assert!(
            ensure_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
                .await
                .unwrap()
                .external_modified
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# External edit");
        repo::report::soft_delete(db.pool(), &report.id, &report.revision)
            .await
            .unwrap();
        assert_eq!(
            ensure_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
                .await
                .unwrap_err()
                .code,
            "REPORT_DELETED"
        );
    }

    #[tokio::test]
    async fn unfinished_interview_report_is_rejected() {
        let db = Database::open_in_memory().await.unwrap();
        let session = repo::interview::create(
            db.pool(),
            &NewSession {
                case_id: String::new(),
                target_role: "测试".into(),
                jd_summary: String::new(),
                mode: "technical".into(),
                total_rounds: 1,
            },
        )
        .await
        .unwrap();
        let dir = temp_reports_dir();
        let error = generate_interview_report(db.pool(), &dir, &session.id, Locale::ZhCn)
            .await
            .unwrap_err();
        assert_eq!(error.code, "CONFLICT");
    }

    #[tokio::test]
    async fn training_report_includes_answer_rubric_and_trend() {
        let db = Database::open_in_memory().await.unwrap();
        let task = completed_training(&db).await;
        let other = completed_training(&db).await;
        let dir = temp_reports_dir();
        let report = generate_training_report(db.pool(), &dir, &task.id, Locale::ZhCn)
            .await
            .unwrap();
        assert!(report.markdown.contains("使用事务与幂等键"));
        assert!(report.markdown.contains("training.core.v2@2"));
        assert!(report.markdown.contains("| relevance | 80 |"));
        assert!(report.markdown.contains(&other.id[..6]) || report.markdown.contains(&other.title));
        let ensured = ensure_training_report(db.pool(), &dir, &task.id, Locale::ZhCn)
            .await
            .unwrap();
        assert_eq!(ensured.id, report.id);
        let missing = crate::db::repo::report::find_by_source(
            db.pool(),
            &dir,
            TRAINING_REPORT_KIND,
            &other.id,
            false,
        )
        .await
        .unwrap();
        assert!(missing.is_none());
        let ensured_other = ensure_training_report(db.pool(), &dir, &other.id, Locale::ZhCn)
            .await
            .unwrap();
        assert_eq!(ensured_other.source_id, other.id);
        let unfinished = repo::training::create(
            db.pool(),
            &NewTrainingTask {
                title: "未完成训练".into(),
                target_weakness: String::new(),
                skill_key: "inventory".into(),
                question_kind: "scenario".into(),
                question_text: "题目".into(),
                case_id: None,
                difficulty: "easy".into(),
                priority: "low".into(),
                parent_task_id: String::new(),
            },
        )
        .await
        .unwrap();
        assert_eq!(
            generate_training_report(db.pool(), &dir, &unfinished.id, Locale::ZhCn)
                .await
                .unwrap_err()
                .code,
            "CONFLICT"
        );
    }
    #[tokio::test]
    async fn reports_follow_requested_locale_for_fixed_fields() {
        let db = Database::open_in_memory().await.unwrap();
        let dir = temp_reports_dir();
        let session = completed_interview(&db).await;
        let report = generate_interview_report(db.pool(), &dir, &session.id, Locale::En)
            .await
            .unwrap();
        assert!(report.markdown.contains("Mock interview report"));
        assert!(report.markdown.contains("Formal score"));
        assert!(!report.markdown.contains("正式总分"));
        let task = completed_training(&db).await;
        let training = generate_training_report(db.pool(), &dir, &task.id, Locale::En)
            .await
            .unwrap();
        assert!(training.markdown.contains("Training report"));
        assert!(training.markdown.contains("Formal score"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
