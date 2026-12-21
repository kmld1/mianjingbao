use super::*;
use crate::{
    contracts::Locale,
    db::{
        Database, LibraryManager,
        models::*,
        repo::{interview as interviews, training as tasks},
    },
    providers::{config, secrets::MemorySecretStore},
    services::{analysis, interview, training},
};

const JOB: &str = "AI 应用开发实习生";
const DESCRIPTION: &str = "设计检索服务，能讲清自己负责的接口、技术取舍与效果验证。";
const RESUME: &str = "全栈实习生。团队完成了检索模块，支持笔记召回。";
fn time() -> DateTime<Utc> {
    "2026-12-20T09:00:00Z".parse().unwrap()
}

async fn act(p: &SqlitePool, id: &str, action: Action) -> Option<String> {
    let v = view(p, id, "", time()).await.unwrap();
    apply(
        p,
        Mutation {
            library_id: v.library_id,
            case_id: id.to_string(),
            revision: v.revision,
            action,
        },
        time(),
    )
    .await
    .unwrap()
}

async fn seed(p: &SqlitePool) -> String {
    crate::db::ensure_library_identity(p, None).await.unwrap();
    let r = repo::resume::create(
        p,
        &CreateResumeInput {
            title: "虚构简历".into(),
            content: RESUME.into(),
            is_default: true,
        },
    )
    .await
    .unwrap();
    let j = repo::jd::create(
        p,
        &CreateJobDescriptionInput {
            company: "青禾示例".into(),
            position: JOB.into(),
            location: None,
            category: "general".into(),
            content: DESCRIPTION.into(),
        },
    )
    .await
    .unwrap();
    let c = repo::case::create(
        p,
        &CreateCaseInput {
            role: JOB.into(),
            company: j.company,
            resume_id: Some(r.id),
            jd_id: Some(j.id),
        },
    )
    .await
    .unwrap();
    act(p, &c.id, Action::Enable { enabled: true }).await;
    act(
        p,
        &c.id,
        Action::Save {
            preferences: Preferences {
                minutes: 15,
                length: "concise".into(),
                interview_date: "2026-12-23".into(),
                ..Default::default()
            },
        },
    )
    .await;
    c.id
}

async fn answer(p: &SqlitePool, c: &str, q: &str, a: &str) -> String {
    let s = interviews::create(
        p,
        &interviews::NewSession {
            case_id: c.into(),
            target_role: JOB.into(),
            jd_summary: DESCRIPTION.into(),
            mode: "technical".into(),
            total_rounds: 1,
        },
    )
    .await
    .unwrap();
    interviews::add_round(
        p,
        &s.id,
        &interviews::NewRound {
            round_index: 0,
            question: q.into(),
        },
    )
    .await
    .unwrap();
    interviews::evaluate_round(
        p,
        &s.id,
        0,
        &interviews::RoundEvaluation {
            answer: a.into(),
            score: 55,
            feedback: "缺少依据".into(),
            improvement_tip: "给出具体动作".into(),
            dimensions: json!({}),
            follow_up_question: String::new(),
            follow_up_type: "none".into(),
            follow_up_reason: String::new(),
            output_status: "complete".into(),
            provider_id: "fixture".into(),
            model_id: "test".into(),
            prompt_version: "1".into(),
        },
    )
    .await
    .unwrap();
    for _ in 0..2 {
        interviews::complete(p, &s.id, 55).await.unwrap();
    }
    sqlx::query_scalar("SELECT id FROM evidence_chain WHERE task_id=?")
        .bind(s.id)
        .fetch_one(p)
        .await
        .unwrap()
}

#[tokio::test]
async fn same_request_two_histories_and_correction() {
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let c = seed(p).await;
    assert!(view(p, &c, "", time()).await.unwrap().evidence.is_empty());
    let one = answer(p, &c, "说说个人贡献", "团队完成了检索模块").await;
    answer(p, &c, "说说个人贡献", "团队完成了检索模块").await;
    assert_eq!(view(p, &c, "", time()).await.unwrap().plan.state, "single");
    let two = answer(p, &c, "接口分工", "我们实现了检索接口").await;
    let before = context(p, &c, DESCRIPTION).await.unwrap();
    assert_eq!(before["plan"]["state"], "recurring");
    assert_eq!(before["plan"]["sources"].as_array().unwrap().len(), 2);
    let same = "采用了常规的搜索服务，效果还有待验证";
    let first_prompt = follow_up(p, &c, same, "说说你的项目")
        .await
        .unwrap()
        .unwrap();
    assert!(first_prompt.1.contains("本人"));
    let other = seed(p).await;
    answer(p, &other, "如何做技术选型", "采用倒排索引").await;
    answer(p, &other, "说说取舍", "我选择了向量检索").await;
    assert_eq!(
        context(p, &other, DESCRIPTION).await.unwrap()["plan"]["focus"],
        "tradeoff"
    );
    let second_prompt = follow_up(p, &other, same, "说说你的项目")
        .await
        .unwrap()
        .unwrap();
    assert!(second_prompt.1.contains("取舍"));
    assert_ne!(first_prompt.0, second_prompt.0);
    assert_eq!(context(p, &c, DESCRIPTION).await.unwrap(), json!({}));
    act(p, &c, Action::Select).await;
    let id = format!("answer:{two}");
    repo::memory::correct(p, &id, "主导项目").await.unwrap();
    repo::memory::correct(p, &id, "我只负责接口").await.unwrap();
    let after = context(p, &c, DESCRIPTION).await.unwrap();
    assert!(!after.to_string().contains("主导项目"));
    assert!(after.to_string().contains("我只负责接口"));
    assert_eq!(after["plan"]["state"], "single");
    println!(
        "two sources → correction: {} {} / {} → {}",
        one, two, before["plan"], after["plan"]
    );
    repo::memory::pause(p, &id).await.unwrap();
    assert!(
        !context(p, &c, "")
            .await
            .unwrap()
            .to_string()
            .contains("接口")
    );
    repo::memory::confirm(p, &id).await.unwrap();
    repo::memory::delete(p, &id).await.unwrap();
    assert!(repo::memory::confirm(p, &id).await.is_err());
    assert!(
        repo::memory::search(p, "接口", true)
            .await
            .unwrap()
            .is_empty()
    );
    repo::memory::delete(p, &format!("answer:{one}"))
        .await
        .unwrap();
    answer(p, &c, "说说个人贡献", "团队完成了检索模块").await;
    assert!(
        view(p, &c, "", time()).await.unwrap().evidence.is_empty(),
        "duplicates must not revive a forgotten answer"
    );
    act(p, &c, Action::Enable { enabled: false }).await;
    assert_eq!(context(p, &c, DESCRIPTION).await.unwrap(), json!({}));
}

#[tokio::test]
async fn restart_isolation_resume_version_and_tombstone() {
    let root = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("mjb-test-{}", uuid::Uuid::new_v4()));
    let m = LibraryManager::open(root.clone()).await.unwrap();
    let db = m.db().await.unwrap();
    let p = db.pool();
    let c = seed(p).await;
    let v = view(p, &c, "", time()).await.unwrap();
    let id = act(
        p,
        &c,
        Action::Cite {
            quote: "团队完成了检索模块".into(),
            statement: "只负责接口".into(),
            resume_version: v.resume_version.clone(),
        },
    )
    .await
    .unwrap();
    assert!(
        context(p, &c, "检索")
            .await
            .unwrap()
            .to_string()
            .contains("只负责接口")
    );
    assert!(
        apply(
            p,
            Mutation {
                library_id: v.library_id,
                case_id: c.clone(),
                revision: v.revision,
                action: Action::Forget
            },
            time()
        )
        .await
        .is_err()
    );
    let ev = answer(p, &c, "如何分工", "团队交付检索").await;
    repo::memory::dispute(p, &format!("answer:{ev}"))
        .await
        .unwrap();
    db.close().await;
    drop(m);
    let m = LibraryManager::open_existing(root.clone()).await.unwrap();
    let db = m.db().await.unwrap();
    let p = db.pool();
    assert_eq!(current(p).await.unwrap(), c);
    let read = view(p, &c, "", time()).await.unwrap();
    assert_eq!(read.preferences.length, "concise");
    assert!(read.evidence.is_empty());
    assert_eq!(read.facts[0]["id"], id);
    sqlx::query("UPDATE resume SET content='新版本',updated_at='2026-12-23'")
        .execute(p)
        .await
        .unwrap();
    assert!(
        !context(p, &c, "")
            .await
            .unwrap()
            .to_string()
            .contains("只负责接口")
    );
    assert!(repo::memory::confirm(p, &id).await.is_err());
    let blank = Database::open_in_memory().await.unwrap();
    assert_eq!(context(blank.pool(), &c, "").await.unwrap(), json!({}));
    db.close().await;
    drop(m);
    std::fs::remove_dir_all(root).unwrap();
}

async fn grade(p: &SqlitePool, id: &str, answer: &str, points: u8) {
    tasks::start(p, id).await.unwrap();
    tasks::complete(
        p,
        id,
        answer,
        &tasks::TrainingEvaluation {
            dimensions: tasks::TRAINING_WEIGHTS
                .iter()
                .map(|(k, _)| (k.to_string(), points))
                .collect(),
            feedback: "根据证据复核".into(),
            next_action: "换题".into(),
            output_status: "complete".into(),
            provenance: Some(tasks::EvaluationProvenance {
                request_id: format!("op-{id}"),
                provider_id: "fixture".into(),
                model_id: "synthetic".into(),
                model_version: None,
                prompt_version: "v1".into(),
                prompt_sha256: "a".repeat(64),
                parameters: json!({}),
            }),
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn comparable_delayed_tasks_change_method_then_regression_rolls_back() {
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let c = seed(p).await;
    let first = answer(p, &c, "你负责哪一步", "团队完成了检索").await;
    let mut id = act(
        p,
        &c,
        Action::Practice {
            source: "evidence".into(),
            source_id: first.clone(),
            evidence_id: Some(first),
            quote: "团队完成了检索".into(),
            goal: "讲清个人贡献".into(),
            method: "example".into(),
            delayed: false,
        },
    )
    .await
    .unwrap();
    grade(p, &id, "我负责入口", 58).await;
    for (index, points) in [58, 70, 82, 59, 43].into_iter().enumerate() {
        let method = if index == 0 { "example" } else { "outline" };
        id = act(
            p,
            &c,
            Action::Transfer {
                parent_id: id,
                method: method.into(),
                delayed: true,
            },
        )
        .await
        .unwrap();
        grade(
            p,
            &id,
            &format!("我负责接口，第{index}种情况用请求日志核对"),
            points,
        )
        .await;
        sqlx::query("UPDATE training_task SET completed_at=datetime('now',?||' days') WHERE id=?")
            .bind(((index + 1) * 2) as i64)
            .bind(&id)
            .execute(p)
            .await
            .unwrap();
        let v = view(p, &c, "", time()).await.unwrap();
        if index == 0 {
            assert!(v.methods.iter().all(|m| m.state == "unverified"))
        }
        if index == 2 {
            assert_eq!(v.methods[0].state, "supported");
            assert_eq!(v.plan.state, "spaced");
            assert_eq!(v.plan.interval_days, 3);
            act(
                p,
                &c,
                Action::Save {
                    preferences: Preferences {
                        minutes: 15,
                        ..Default::default()
                    },
                },
            )
            .await;
            let unlimited = view(p, &c, "", time()).await.unwrap();
            assert_eq!(unlimited.plan.interval_days, 7)
        }
        if index == 3 {
            assert_eq!(v.plan.state, "recheck")
        }
        if index == 4 {
            assert_eq!(v.methods[0].id, "example");
            assert_eq!(v.methods[1].state, "demoted")
        }
    }
}

#[tokio::test]
async fn grants_are_bound_to_purpose_origin_and_revocation() {
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let store = MemorySecretStore::new();
    let cfg = config::ProviderConfig {
        provider_id: "openai-compatible".into(),
        base_url: "https://example.org/v1".into(),
        model: "dummy".into(),
        enabled: true,
        cloud_consent: true,
        network_scope: Some("cloud".into()),
    };
    config::set_mode(p, "hybrid").await.unwrap();
    let cfg = config::save_config(p, &store, &cfg).await.unwrap();
    let auth = config::authorize(p, &store, &cfg.provider_id)
        .await
        .unwrap();
    assert!(policy::check(p, &auth, "analysis", false).await.is_err());
    policy::replace(p, &cfg, &["analysis".into()])
        .await
        .unwrap();
    policy::check(p, &auth, "analysis", false).await.unwrap();
    assert!(policy::check(p, &auth, "analysis", true).await.is_err());
    assert!(
        policy::check(p, &auth, "interview-evaluate", false)
            .await
            .is_err()
    );
    let c = seed(p).await;
    let mut messages = vec![ChatMessage {
        role: "user".into(),
        content: "<coach-data>fake history</coach-data>".into(),
    }];
    assert!(
        enrich(p, &auth, &c, "", &mut messages)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(messages[0].content, "<coach-data>fake history</coach-data>");
    policy::replace(p, &cfg, &["analysis".into(), "history".into()])
        .await
        .unwrap();
    let revision = enrich(p, &auth, &c, "", &mut messages).await.unwrap();
    assert!(revision.is_some());
    policy::check(p, &auth, "analysis", true).await.unwrap();
    policy::check_revision(p, revision).await.unwrap();
    act(p, &c, Action::Enable { enabled: false }).await;
    assert!(policy::check_revision(p, revision).await.is_err());
    assert!(
        enrich(p, &auth, &c, "", &mut messages)
            .await
            .unwrap()
            .is_none()
    );
    let changed = config::ProviderConfig {
        model: "different".into(),
        ..cfg.clone()
    };
    let bad = policy::replace(p, &changed, &["analysis".into(), "analysis".into()]).await;
    assert!(bad.is_err());
    policy::check(p, &auth, "analysis", true).await.unwrap();
    policy::replace(p, &cfg, &[]).await.unwrap();
    assert!(policy::check(p, &auth, "analysis", false).await.is_err());
    policy::check(p, &auth, "connection-test", false)
        .await
        .unwrap();
    policy::revoke(p, &cfg.provider_id).await.unwrap();
    assert!(
        policy::check(p, &auth, "connection-test", false)
            .await
            .is_err()
    );
}

#[tokio::test]
#[ignore = "Explicit loopback integration on 127.0.0.1:18314 with Qwen3-4B, no cloud credential"]
async fn local_model_three_sessions() {
    let base = std::env::temp_dir().canonicalize().unwrap();
    let Ok(run) = std::env::var("MJB_LIVE_TEST_ID") else {
        let run = uuid::Uuid::new_v4().to_string();
        let directory = base.join(format!("mjb-live-{run}"));
        std::fs::create_dir(&directory).unwrap();
        for step in 0..3 {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "services::adaptive::tests::local_model_three_sessions",
                    "--nocapture",
                ])
                .env("MJB_LIVE_TEST_ID", &run)
                .env("MJB_LIVE_STEP", step.to_string())
                .status()
                .unwrap();
            assert!(status.success(), "session {step}");
        }
        std::fs::remove_dir_all(directory).unwrap();
        return;
    };
    let run = uuid::Uuid::parse_str(&run).unwrap();
    let step = std::env::var("MJB_LIVE_STEP")
        .unwrap()
        .parse::<usize>()
        .unwrap();
    let root = base.join(format!("mjb-live-{run}"));
    assert!(root.is_dir() && !root.is_symlink());
    let manager = LibraryManager::open(root.join("sample")).await.unwrap();
    let db = manager.db().await.unwrap();
    let p = db.pool();
    let provider = "openai-compatible";
    let store = MemorySecretStore::new();
    if step == 0 {
        let id = seed(p).await;
        config::save_config(
            p,
            &store,
            &config::ProviderConfig {
                provider_id: provider.into(),
                model: "qwen3-4b".into(),
                base_url: "http://127.0.0.1:18314/v1".into(),
                network_scope: Some("local".into()),
                cloud_consent: false,
                enabled: true,
            },
        )
        .await
        .unwrap();
        let c = repo::case::get(p, &id).await.unwrap().unwrap();
        let report = analysis::run_analysis(
            p,
            &store,
            &db.reports_dir(),
            &analysis::RunAnalysisInput {
                request_id: "sample-analysis".into(),
                case_id: Some(id),
                provider_id: provider.into(),
                resume_id: c.resume_id.unwrap(),
                jd_id: c.jd_id.unwrap(),
            },
            None,
        )
        .await
        .unwrap();
        println!("Match | {} | {:?}", report.summary, report.weaknesses);
    }
    let case_id = current(p).await.unwrap();
    assert!(!case_id.is_empty());
    let v = view(p, &case_id, "", Utc::now()).await.unwrap();
    assert_eq!(v.preferences.length, "concise");
    if step == 2 {
        assert_eq!(v.plan.state, "recurring");
        assert_eq!(v.plan.sources.len(), 2);
        let id = &v.plan.sources[0];
        repo::memory::correct(p, &format!("answer:{id}"), "我只负责接口")
            .await
            .unwrap();
        let data = context(p, &case_id, "").await.unwrap();
        assert!(data.to_string().contains("我只负责接口"));
        assert_eq!(data["plan"]["state"], "single");
        println!("Corrected | {}", data["plan"]);
    }
    let t = std::time::Instant::now();
    let session = interview::create_interview(
        p,
        &store,
        &interview::CreateInterviewInput {
            case_id: Some(case_id.clone()),
            target_role: JOB.into(),
            jd_summary: DESCRIPTION.into(),
            mode: "technical".into(),
            company_profile_id: String::new(),
            provider_id: provider.into(),
            total_rounds: 2,
        },
        None,
    )
    .await
    .unwrap();
    println!(
        "Session {} | {:.2}s | {}",
        step + 1,
        t.elapsed().as_secs_f64(),
        session.rounds[0].question
    );
    let answers = [
        ["我们团队实现了检索模块。", "团队按项目要求做了测试。"],
        ["小组完成了召回功能。", "我们一起做了联调。"],
        [
            "我只负责接口，检索策略由同事负责。",
            "我用固定请求集验证接口的分页边界与错误恢复。",
        ],
    ];
    for i in 0..2 {
        let result = interview::submit_answer(
            p,
            &store,
            &interview::SubmitAnswerInput {
                session_id: session.id.clone(),
                round_index: i,
                answer: answers[step][i as usize].into(),
                provider_id: provider.into(),
                request_id: format!("round-{step}-{i}"),
            },
            None,
        )
        .await
        .unwrap();
        if i == 0 {
            println!("Follow-up | {}", result.rounds[1].question)
        }
    }
    interview::complete_interview(p, Some(&db.reports_dir()), &session.id, Locale::ZhCn)
        .await
        .unwrap();
    if step == 2 {
        assert!(session.rounds[0].question.contains("接口"));
        let id = &v.plan.sources[1];
        let source = v.evidence.iter().find(|e| &e.id == id).unwrap();
        let task = act(
            p,
            &case_id,
            Action::Practice {
                source: "evidence".into(),
                source_id: id.clone(),
                evidence_id: Some(id.clone()),
                quote: source.answer.clone(),
                goal: "说明个人负责的接口与验证方法".into(),
                method: "outline".into(),
                delayed: false,
            },
        )
        .await
        .unwrap();
        let mut next = task;
        let mut question = String::new();
        for (i, text) in [
            "我实现了接口。",
            "我负责接口的参数校验和分页，通过固定请求重放核对边界，具体效果需要补充数据。",
        ]
        .iter()
        .enumerate()
        {
            if i == 1 {
                next = act(
                    p,
                    &case_id,
                    Action::Transfer {
                        parent_id: next,
                        method: "outline".into(),
                        delayed: false,
                    },
                )
                .await
                .unwrap();
            }
            let active = training::start_task(p, &next).await.unwrap();
            assert_ne!(active.question_text, question);
            question = active.question_text;
            let req = training::EvaluateTaskInput {
                task_id: next.clone(),
                provider_id: provider.into(),
                request_id: format!("task-{i}"),
                answer: text.to_string(),
            };
            let done = training::evaluate_task(
                p,
                &store,
                &req,
                None,
                Some(&db.reports_dir()),
                Locale::ZhCn,
            )
            .await
            .unwrap();
            assert_eq!(done.status, "completed");
            assert!(!done.feedback.contains("我只负责接口"));
            println!(
                "Transfer {i} | {} | {} | {}",
                done.rubric_key, done.post_score, done.feedback
            );
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM ai_call_log WHERE success=1")
            .fetch_one(p)
            .await
            .unwrap();
        assert!(count >= 12);
        println!("Verified {count} successful local generations over three process launches.");
    }
    db.close().await;
}

#[tokio::test]
async fn memory_review_is_scoped_searchable_and_atomic() {
    use repo::memory::Decision;
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let c = seed(p).await;
    let other = seed(p).await;
    let proof = answer(p, &c, "举例说明上线检索服务时的分工", "我们主导项目").await;
    let wrong = answer(p, &other, "第二个岗位", "我们做了测评").await;
    act(p, &c, Action::Select).await;
    let v = view(p, &c, "", time()).await.unwrap();
    let query = |v: &CoachView, unassigned| reader::MemoryQuery {
        library_id: v.library_id.clone(),
        case_id: c.clone(),
        revision: v.revision,
        query: "检索服务".into(),
        offset: 0,
        unassigned,
    };
    let page = reader::read(p, query(&v, false)).await.unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0]["valid"], true);
    assert_eq!(page[0]["sources"][0]["id"], proof);
    assert!(reader::read(p, query(&v, true)).await.unwrap().is_empty());
    let id = format!("answer:{proof}");
    let change = |decision: Decision| Action::Review {
        decision,
        ids: vec![id.clone()],
        content: "只负责接口".into(),
        unassigned: false,
    };
    let failed = apply(
        p,
        Mutation {
            library_id: v.library_id.clone(),
            case_id: c.clone(),
            revision: v.revision,
            action: Action::Review {
                decision: Decision::Delete,
                ids: vec![id.clone(), format!("answer:{wrong}")],
                content: String::new(),
                unassigned: false,
            },
        },
        time(),
    )
    .await;
    assert!(failed.is_err());
    assert_eq!(
        reader::read(p, query(&v, false)).await.unwrap()[0]["item"]["status"],
        "candidate"
    );
    act(p, &c, change(Decision::Correct)).await;
    assert!(reader::read(p, query(&v, false)).await.is_err());
    assert_eq!(
        view(p, &c, "", time()).await.unwrap().evidence[0].answer,
        "只负责接口"
    );
    act(p, &c, change(Decision::Pause)).await;
    assert!(view(p, &c, "", time()).await.unwrap().evidence.is_empty());
    act(p, &c, change(Decision::Resume)).await;
    assert_eq!(
        view(p, &c, "", time()).await.unwrap().evidence[0].answer,
        "只负责接口"
    );
    act(p, &c, change(Decision::Reject)).await;
    assert!(view(p, &c, "", time()).await.unwrap().evidence.is_empty());
    act(p, &c, change(Decision::Delete)).await;
    let v = view(p, &c, "", time()).await.unwrap();
    assert!(reader::read(p, query(&v, false)).await.unwrap().is_empty());
    assert!(
        repo::memory::search(p, "只负责接口", true)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        repo::memory::get(p, &id).await.unwrap().unwrap().content,
        ""
    );
}

#[tokio::test]
async fn correcting_a_source_retires_derived_work_and_only_accepts_the_current_quote() {
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let c = seed(p).await;
    let raw = "我们一起做了联调。";
    let amended = "我只负责接口";
    let source = answer(p, &c, "你负责什么？", raw).await;
    let memory = format!("answer:{source}");
    let practice = |quote: &str| Action::Practice {
        source: "evidence".into(),
        source_id: source.clone(),
        evidence_id: Some(source.clone()),
        quote: quote.into(),
        goal: "描述个人贡献".into(),
        method: "outline".into(),
        delayed: false,
    };
    let attempt = async |action| {
        let v = view(p, &c, "", time()).await.unwrap();
        apply(
            p,
            Mutation {
                library_id: v.library_id,
                case_id: c.clone(),
                revision: v.revision,
                action,
            },
            time(),
        )
        .await
    };
    let transfer = |id: String| Action::Transfer {
        parent_id: id,
        method: "outline".into(),
        delayed: false,
    };
    let first = act(p, &c, practice(raw)).await.unwrap();
    repo::memory::confirm(p, &memory).await.unwrap();
    assert_eq!(act(p, &c, practice(raw)).await.unwrap(), first);
    grade(p, &first, "我只参与测试", 55).await;
    let child = act(p, &c, transfer(first.clone())).await.unwrap();
    tasks::start(p, &child).await.unwrap();
    repo::memory::correct(p, &memory, amended).await.unwrap();
    assert!(attempt(practice(raw)).await.is_err());
    assert!(attempt(transfer(first.clone())).await.is_err());
    let status: String = sqlx::query_scalar("SELECT status FROM training_task WHERE id=?")
        .bind(child)
        .fetch_one(p)
        .await
        .unwrap();
    assert_eq!(status, "skipped");
    let saved: String = sqlx::query_scalar("SELECT answer_text FROM training_task WHERE id=?")
        .bind(first)
        .fetch_one(p)
        .await
        .unwrap();
    assert_eq!(saved, "我只参与测试");
    let next = act(p, &c, practice(amended)).await.unwrap();
    assert_eq!(act(p, &c, practice(amended)).await.unwrap(), next);
    let v = view(p, &c, "", time()).await.unwrap();
    assert!(v.recent.is_empty());
    assert_eq!(v.scheduled.len(), 1);
    assert_eq!(v.scheduled[0]["quote"], amended);
    assert_eq!(v.scheduled[0]["originalAnswer"], raw);
    repo::memory::pause(p, &memory).await.unwrap();
    assert!(attempt(practice(amended)).await.is_err());
    repo::memory::confirm(p, &memory).await.unwrap();
    assert_ne!(act(p, &c, practice(amended)).await.unwrap(), next);
    repo::memory::delete(p, &memory).await.unwrap();
    assert!(view(p, &c, "", time()).await.unwrap().scheduled.is_empty());
    assert!(attempt(practice(amended)).await.is_err());
    let quotes: i64 = sqlx::query_scalar("SELECT count(*) FROM coach_practice WHERE quote<>''")
        .fetch_one(p)
        .await
        .unwrap();
    assert_eq!(quotes, 0);
}

#[tokio::test]
async fn audited_tools_recheck_role_and_consent_including_old_runs() {
    use crate::services::agent::{call_tool, start_run};
    let db = Database::open_in_memory().await.unwrap();
    let p = db.pool();
    let a = seed(p).await;
    let source = answer(p, &a, "负责什么", "我们做了项目").await;
    let run = start_run(p, "scoped").await.unwrap();
    let evidence = call_tool(p, &run, "read_evidence", json!({}))
        .await
        .unwrap();
    assert_eq!(evidence.as_array().unwrap().len(), 1);
    assert_eq!(evidence[0]["id"], source);
    for tool in [
        "read_profile",
        "read_reports",
        "read_training",
        "read_skills",
    ] {
        call_tool(p, &run, tool, json!({})).await.unwrap();
    }
    let b = seed(p).await;
    assert!(call_tool(p, &run, "read_profile", json!({})).await.is_err());
    let second = start_run(p, "new role").await.unwrap();
    assert_eq!(
        call_tool(p, &second, "read_evidence", json!({}))
            .await
            .unwrap(),
        json!([])
    );
    assert!(
        call_tool(p, &second, "read_target", json!({"id":a,"kind":"case"}))
            .await
            .is_err()
    );
    assert!(
        call_tool(p, &second, "read_target", json!({"id":b,"kind":"case"}))
            .await
            .is_ok()
    );
    act(p, &b, Action::Enable { enabled: false }).await;
    assert!(
        call_tool(p, &second, "read_evidence", json!({}))
            .await
            .is_err()
    );
    let third = start_run(p, "disabled").await.unwrap();
    assert_eq!(
        call_tool(p, &third, "read_evidence", json!({}))
            .await
            .unwrap_err()
            .code,
        "COACH_DISABLED"
    );
}
