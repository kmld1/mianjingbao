use super::*;
use std::collections::BTreeMap;

const OWN: &[&str] = &[
    "个人贡献",
    "负责",
    "职责",
    "本人",
    "分工",
    "ownership",
    "contribution",
    "团队",
    "team",
    "我们",
];
const CHOICE: &[&str] = &[
    "权衡",
    "取舍",
    "选型",
    "备选",
    "替代",
    "对比",
    "trade-off",
    "tradeoff",
    "alternative",
    "选择",
];
fn contains(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.contains(w))
}
fn normalized(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}
pub(super) fn relevance(query: &str, text: &str) -> usize {
    let query = query.to_lowercase();
    let text = text.to_lowercase();
    let synonyms = [
        OWN,
        CHOICE,
        &["搜索", "检索", "召回", "rag", "retrieval"],
        &["性能", "耗时", "延迟", "latency"],
    ];
    let concept = synonyms
        .iter()
        .filter(|words| contains(&query, words) && contains(&text, words))
        .count();
    let chars: Vec<_> = normalized(&query).chars().take(96).collect();
    let overlap = chars
        .windows(2)
        .filter(|w| text.contains(&w.iter().collect::<String>()))
        .take(5)
        .count();
    6 * concept + overlap
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub focus: String,
    pub state: String,
    pub sources: Vec<String>,
    pub interval_days: i64,
    pub due_at: String,
    pub difficulty: String,
    pub next_question: String,
}

fn signal(e: &Observation) -> Option<(&'static str, bool)> {
    let answer = e.answer.to_lowercase();
    let hint = format!("{} {} {}", e.skill, e.improvement, e.question).to_lowercase();
    let team = contains(&answer, &["我们", "团队", "小组"])
        || answer
            .split(|c: char| !c.is_ascii_alphabetic())
            .any(|s| matches!(s, "we" | "team" | "our"));
    let individual = contains(
        &answer,
        &[
            "我负责",
            "我只负责",
            "我设计",
            "我实现",
            "我编写",
            "我验证",
            "我独立",
            "我开发",
            "我完成",
            "我主导",
            "我用",
            "我将",
            "我写",
            "我在",
            "我通过",
            "我参与",
            "我修复",
            "我排查",
            "我做",
            "本人负责",
            "i built",
            "i implemented",
            "i designed",
            "i was responsible",
            "my role",
            "i used",
            "i wrote",
            "i handled",
            "i fixed",
            "i tested",
            "i verified",
            "i owned",
            "i led",
        ],
    );
    if e.corrected {
        return None;
    }
    if team && !individual {
        return Some(("ownership", false));
    }
    if e.skill == "tradeoff" || (e.skill != "ownership" && contains(&hint, CHOICE)) {
        let comparison = contains(
            &answer,
            &[
                "相比",
                "放弃",
                "代价",
                "但是",
                "而非",
                "替代",
                "相比于",
                "instead",
                "versus",
                " vs ",
                "tradeoff",
                "trade-off",
            ],
        );
        return Some(("tradeoff", comparison && e.score >= 70));
    }
    if contains(&hint, OWN) || individual || e.skill == "ownership" {
        if !individual {
            return None;
        }
        return (e.variant || e.score >= 70).then_some(("ownership", e.score >= 70));
    }
    None
}

// Evidence is newest first. A single session, a regrade and a repeated verbatim
// answer each count at most once. Recency orders contradictory observations.
pub(super) fn recommend(
    items: &mut Vec<Observation>,
    prefs: &Preferences,
    query: &str,
    now: DateTime<Utc>,
) -> Plan {
    let mut answers = HashSet::new();
    let mut groups = HashSet::new();
    let mut tasks = HashSet::new();
    let mut signals: BTreeMap<&str, Vec<(usize, bool)>> = BTreeMap::new();
    for (i, e) in items.iter().enumerate() {
        let Some((key, ok)) = signal(e) else { continue };
        if !answers.insert(normalized(&e.answer))
            || !groups.insert(&e.group_id)
            || !tasks.insert(&e.task_id)
        {
            continue;
        }
        signals.entry(key).or_default().push((i, ok));
    }
    let mut plan = Plan {
        state: "unverified".into(),
        difficulty: "medium".into(),
        ..Default::default()
    };
    let mut best = 0;
    for (focus, series) in signals {
        let mut questions = HashSet::new();
        let series: Vec<_> = series
            .into_iter()
            .filter(|(i, ok)| {
                !ok || (items[*i].variant && questions.insert(normalized(&items[*i].question)))
            })
            .take(8)
            .collect();
        if series.is_empty() {
            continue;
        }
        let n = series.iter().filter(|(_, ok)| !*ok).count();
        let streak = series.iter().take_while(|(_, ok)| *ok).count();
        let relapse = series.len() >= 3 && !series[0].1 && series[1].1 && series[2].1;
        let (state, mut days, priority) = if streak >= 2 {
            ("spaced", 7, 10)
        } else if relapse {
            ("recheck", 1, 80)
        } else if n >= 2 && series.iter().take(2).all(|(_, ok)| !*ok) {
            ("recurring", 1, 65)
        } else if streak > 0 || series.iter().any(|(_, ok)| *ok) {
            ("mixed", 2, 42)
        } else {
            ("single", 1, 30)
        };
        if let Ok(date) = prefs.interview_date.parse::<NaiveDate>() {
            let remaining = (date - now.date_naive()).num_days();
            if remaining >= 0 {
                days = days.min(remaining)
            }
        }
        let last = &items[series[0].0];
        let due =
            last.created_at.parse::<DateTime<Utc>>().unwrap_or(now) + chrono::Duration::days(days);
        let weight = priority
            + relevance(query, &format!("{} {}", last.question, focus))
            + usize::from(due <= now) * 12
            + 10usize.saturating_sub(series[0].0);
        if weight <= best {
            continue;
        }
        best = weight;
        let en = prefs.language == "en";
        let choices = match (focus, en) {
            ("ownership", false) => [
                "如果把这项工作交接给同事，你会交付哪一部分？如何验证它有效？",
                "团队方案上线前，你亲自解决了哪个问题？用什么证据判断结果？",
                "如果撤回你负责的改动，用户会看到什么差异？你如何确认？",
            ],
            ("ownership", true) => [
                "Which part would you hand off, and how did you verify it?",
                "What did you personally change before launch? How did you check the result?",
                "What would change if your contribution was reverted?",
            ],
            (_, false) => [
                "如果延迟预算减半，你会换用什么方案？说明代价。",
                "约束改变时，你会重新考虑哪种备选方案？为什么？",
                "如果维护成本翻倍，你会保留哪项设计？比较两种做法。",
            ],
            (_, true) => [
                "If latency had to halve, which alternative would you pick and at what cost?",
                "Which alternative would you reconsider if constraints changed? Why?",
                "If maintenance cost doubled, compare two designs and defend one.",
            ],
        };
        let question = choices
            .iter()
            .cycle()
            .skip(series.len() % 3)
            .take(3)
            .find(|q| !items.iter().any(|e| *q == &e.question))
            .unwrap_or(&choices[0]);
        plan = Plan {
            focus: focus.into(),
            state: state.into(),
            interval_days: days,
            due_at: due.to_rfc3339(),
            sources: series
                .iter()
                .take(4)
                .map(|(i, _)| items[*i].id.clone())
                .collect(),
            difficulty: if state == "spaced" {
                "hard"
            } else if state == "recurring" || prefs.minutes > 0 && prefs.minutes <= 10 {
                "easy"
            } else {
                "medium"
            }
            .into(),
            next_question: question.to_string(),
        };
    }
    if let Some(correction) = items
        .iter()
        .find(|e| e.corrected && contains(&e.answer.to_lowercase(), &["接口", "api", "interface"]))
    {
        let en = prefs.language == "en";
        let prompts = if en {
            [
                "Which interface boundary did you own, and how could a colleague verify it?",
                "How did you check interface failures separately from the work of your team?",
            ]
        } else {
            [
                "你负责的接口有哪些边界条件？同事可以怎样验证你的实现？",
                "接口发生异常时，你怎样区分自己负责的部分和团队其他模块？",
            ]
        };
        if let Some(q) = prompts
            .iter()
            .find(|q| !items.iter().any(|e| *q == &e.question))
        {
            plan.next_question = q.to_string();
            if plan.focus.is_empty() {
                plan.focus = "ownership".into()
            }
            plan.sources.insert(0, correction.id.clone());
            plan.sources.truncate(4);
        }
    }
    items.sort_by_cached_key(|e| {
        std::cmp::Reverse((
            plan.sources.contains(&e.id),
            relevance(query, &format!("{} {}", e.question, e.answer))
                + usize::from(e.corrected) * 8,
            e.created_at.clone(),
        ))
    });
    items.truncate(12);
    plan
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Method {
    pub id: String,
    pub version: i64,
    pub enabled: bool,
    pub state: String,
    pub results: Vec<Value>,
    #[serde(skip)]
    rank: i64,
}

pub(super) async fn methods(
    conn: &mut sqlx::SqliteConnection,
    case_id: &str,
    prefs: &Preferences,
    personalized: bool,
) -> Result<Vec<Method>, AppError> {
    let mut out = Vec::new();
    for id in ["outline", "example"] {
        let (version, enabled): (i64, bool) =
            sqlx::query_as("SELECT version,enabled FROM coach_method WHERE case_id=? AND method=?")
                .bind(case_id)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await
                .map_err(map_sqlx)?
                .unwrap_or((1, true));
        let mut results = Vec::new();
        let mut seen = HashSet::new();
        let preferred = personalized && prefs.style == id;
        let mut rank = i64::from(preferred);
        let mut wins = 0;
        let mut losses = 0;
        let mut delayed = false;
        if personalized && enabled {
            let rows=sqlx::query("SELECT t.id,t.post_score-b.post_score AS delta,t.question_text,t.answer_text,p.feedback,
              julianday(t.completed_at)-julianday(b.completed_at)>=1 AS delayed,t.skill_key,t.difficulty
              FROM coach_practice p JOIN training_task t ON t.id=p.task_id
              JOIN training_task b ON b.id=t.parent_task_id AND b.owner_id=t.owner_id AND b.case_id=t.case_id
              JOIN training_evaluation_provenance a ON a.task_id=t.id
              JOIN training_evaluation_provenance z ON z.task_id=b.id AND z.provider_id=a.provider_id
                AND z.model_id=a.model_id AND z.model_version IS a.model_version AND z.prompt_version=a.prompt_version AND z.prompt_sha256=a.prompt_sha256 AND z.parameters_json=a.parameters_json
              JOIN evidence_chain e ON e.id=a.evidence_id AND e.memory_status='active'
              JOIN evidence_chain eb ON eb.id=z.evidence_id AND eb.memory_status='active'
              WHERE p.valid=1 AND t.case_id=? AND t.owner_id='local_owner' AND p.method=? AND p.version=?
                AND t.question_kind IN ('variant','transfer') AND t.status='completed' AND b.status='completed'
                AND t.difficulty=b.difficulty AND t.skill_key=b.skill_key AND t.rubric_key=b.rubric_key
                AND t.rubric_version=b.rubric_version AND trim(t.question_text)<>trim(b.question_text)
                AND trim(t.answer_text)<>trim(b.answer_text) AND e.user_corrected_at IS NULL AND eb.user_corrected_at IS NULL
                AND NOT EXISTS(SELECT 1 FROM memory_item m WHERE m.id IN ('answer:'||e.id,'answer:'||eb.id)
                AND (m.status IN ('deleted','expired','disputed') OR (m.user_confirmed=1 AND m.content<>(SELECT answer_excerpt FROM evidence_chain WHERE id=m.source_id))))
              ORDER BY t.completed_at DESC LIMIT 32")
             .bind(case_id).bind(id).bind(version).fetch_all(&mut *conn).await.map_err(map_sqlx)?;
            for row in rows {
                if !seen.insert(normalized(row.get("question_text")))
                    || !seen.insert(normalized(row.get("answer_text")))
                {
                    continue;
                }
                let delta: i64 = row.get("delta");
                let feedback: i64 = row.get("feedback");
                let late: bool = row.get("delayed");
                let weight = 4 - results.len() as i64;
                if delta > 0 && feedback >= 0 {
                    wins += 1;
                    delayed |= late
                }
                if delta < 0 || feedback < 0 {
                    losses += 1
                }
                rank += weight * (delta.signum() * (2 + i64::from(late)) + feedback);
                results.push(json!({"taskId":row.get::<&str,_>("id"),"delta":delta,"feedback":feedback,"delayed":late,
                  "skill":row.get::<&str,_>("skill_key"),"difficulty":row.get::<&str,_>("difficulty")}));
                if results.len() == 4 {
                    break;
                }
            }
        }
        let state = if !enabled {
            "disabled"
        } else if losses >= 2 {
            "demoted"
        } else if wins >= 2 && losses == 0 && delayed {
            "supported"
        } else {
            "unverified"
        };
        if state == "unverified" {
            rank = i64::from(preferred)
        }
        if state == "demoted" {
            rank = -100
        }
        out.push(Method {
            id: id.into(),
            version,
            enabled,
            state: state.into(),
            results,
            rank,
        });
    }
    out.sort_by_key(|m| std::cmp::Reverse((m.enabled, m.rank)));
    Ok(out)
}
