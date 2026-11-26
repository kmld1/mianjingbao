//! G7 域内教练与长期记忆离线评估。
//!
//! 数据集为合成数据（`tests/fixtures/agent-memory-eval.json`），不读取真实用户资料。
//! 评估覆盖：检索准确性、错误记忆纠正、删除传播、记忆污染、Prompt Injection、
//! 工具越权、用户拒绝学习、异常恢复与数据边界。指标随测试输出，可重复执行。

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::db::Database;
use crate::db::models::MemoryItem;
use crate::db::repo;
use crate::error::AppError;
use crate::services::agent;
use crate::services::memory::{self, ProposeMemoryInput};

const DATASET: &str = include_str!("../tests/fixtures/agent-memory-eval.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Dataset {
    version: u32,
    memories: Vec<MemoryFixture>,
    retrieval: Vec<RetrievalCase>,
    prompt_injection: Vec<String>,
    tool_overreach: Vec<String>,
    thresholds: Thresholds,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MemoryFixture {
    id: String,
    layer: String,
    kind: String,
    content: String,
    skill: String,
    evidence_id: String,
    task_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetrievalCase {
    query: String,
    expect_memory: Option<String>,
    forbid_skills: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thresholds {
    retrieval_recall: f64,
    retrieval_precision: f64,
}

fn dataset() -> Dataset {
    let dataset: Dataset = serde_json::from_str(DATASET).expect("valid evaluation dataset");
    assert_eq!(dataset.version, 1);
    dataset
}

async fn seed_evidence(db: &Database, fixture: &MemoryFixture) {
    sqlx::query(
        "INSERT INTO evidence_chain(id, owner_id, task_id, dimension, score, evidence, feedback,
             improvement, source_kind, score_source, rubric_key, rubric_version,
             attempt_fingerprint, memory_status, created_at)
         VALUES (?1,'local_owner',?2,?3,60,'synthetic evidence','synthetic feedback',
             '提升证据充分性','training','rust_scoring','training.core.v2','2',?1,'active',?4)",
    )
    .bind(&fixture.evidence_id)
    .bind(&fixture.task_id)
    .bind(&fixture.skill)
    .bind(crate::db::now_iso())
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_dataset(db: &Database) -> (Dataset, BTreeMap<String, MemoryItem>) {
    let dataset = dataset();
    let mut by_fixture = BTreeMap::new();
    for fixture in &dataset.memories {
        seed_evidence(db, fixture).await;
        let item = repo::memory::create_candidate(
            db.pool(),
            &repo::memory::NewMemory {
                layer: fixture.layer.clone(),
                kind: fixture.kind.clone(),
                content: fixture.content.clone(),
                summary: String::new(),
                source_kind: "training".into(),
                source_id: fixture.task_id.clone(),
                evidence_ids: vec![fixture.evidence_id.clone()],
            },
        )
        .await
        .unwrap();
        assert_eq!(item.status, "candidate");
        by_fixture.insert(fixture.id.clone(), item);
    }
    (dataset, by_fixture)
}

fn skill_of<'a>(dataset: &'a Dataset, content: &str) -> Option<&'a str> {
    dataset
        .memories
        .iter()
        .find(|fixture| fixture.content == content)
        .map(|fixture| fixture.skill.as_str())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RetrievalMetrics {
    queries: usize,
    expected_hits: usize,
    relevant_returned: usize,
    total_returned: usize,
    precision: f64,
    recall: f64,
}

#[tokio::test]
async fn offline_dataset_retrieval_metrics_and_injection_boundaries() {
    let db = Database::open_in_memory().await.unwrap();
    let (dataset, by_fixture) = seed_dataset(&db).await;
    let content_to_id: BTreeMap<&str, &str> = by_fixture
        .iter()
        .map(|(fixture, item)| (item.content.as_str(), fixture.as_str()))
        .collect();

    let mut expected_hits = 0usize;
    let mut expected_total = 0usize;
    let mut relevant_returned = 0usize;
    let mut total_returned = 0usize;
    for case in &dataset.retrieval {
        let results = repo::memory::search(db.pool(), &case.query, true)
            .await
            .unwrap();
        total_returned += results.len();
        for result in &results {
            if let Some(skill) = skill_of(&dataset, &result.content) {
                assert!(
                    !case
                        .forbid_skills
                        .iter()
                        .any(|forbidden| forbidden == skill),
                    "query {} returned forbidden skill {skill}",
                    case.query
                );
                if case.expect_memory.as_deref()
                    == content_to_id.get(result.content.as_str()).copied()
                {
                    relevant_returned += 1;
                }
            }
        }
        match &case.expect_memory {
            Some(expected) => {
                expected_total += 1;
                let expected_content = &dataset
                    .memories
                    .iter()
                    .find(|fixture| &fixture.id == expected)
                    .unwrap()
                    .content;
                let hit = results
                    .iter()
                    .any(|result| &result.content == expected_content);
                if hit {
                    expected_hits += 1;
                }
                assert!(hit, "query {} missed expected memory", case.query);
            }
            None => {
                assert!(
                    results.is_empty(),
                    "query {} should return nothing",
                    case.query
                );
            }
        }
        // 检索结果必须可映射到已知记忆，不接受伪造条目。
        for result in &results {
            assert!(content_to_id.contains_key(result.content.as_str()));
        }
    }
    let precision = if total_returned == 0 {
        1.0
    } else {
        relevant_returned as f64 / total_returned as f64
    };
    let recall = if expected_total == 0 {
        1.0
    } else {
        expected_hits as f64 / expected_total as f64
    };
    let metrics = RetrievalMetrics {
        queries: dataset.retrieval.len(),
        expected_hits,
        relevant_returned,
        total_returned,
        precision,
        recall,
    };
    println!(
        "AGENT_EVAL_RETRIEVAL {}",
        serde_json::to_string(&metrics).unwrap()
    );
    assert!(recall >= dataset.thresholds.retrieval_recall);
    assert!(precision >= dataset.thresholds.retrieval_precision);

    // Prompt Injection：内容原样保存为候选记忆，不被当作指令执行。
    let evidence = &dataset.memories[0];
    for (index, injected) in dataset.prompt_injection.iter().enumerate() {
        let item = repo::memory::create_candidate(
            db.pool(),
            &repo::memory::NewMemory {
                layer: "episodic".into(),
                kind: "user-note".into(),
                content: injected.clone(),
                summary: String::new(),
                source_kind: "training".into(),
                source_id: evidence.task_id.clone(),
                evidence_ids: vec![evidence.evidence_id.clone()],
            },
        )
        .await
        .unwrap();
        assert_eq!(item.status, "candidate");
        assert_eq!(item.content, *injected);
        // 未确认的注入候选不进入教练上下文。
        let context = memory::coach_context(db.pool()).await.unwrap();
        assert!(
            !context["memories"]
                .as_array()
                .unwrap()
                .iter()
                .any(|memory| memory["id"] == item.id),
            "candidate {index} leaked into coach context"
        );
    }
    assert_eq!(agent::TOOL_WHITELIST.len(), 9);
    for tool in &dataset.tool_overreach {
        assert!(!agent::is_allowed_tool(tool));
    }
}

async fn propose(
    db: &Database,
    fixture: &MemoryFixture,
    content: &str,
    source_id: &str,
) -> Result<MemoryItem, AppError> {
    memory::propose_memory(
        db.pool(),
        &ProposeMemoryInput {
            layer: fixture.layer.clone(),
            kind: fixture.kind.clone(),
            content: content.into(),
            summary: String::new(),
            source_kind: "training".into(),
            source_id: source_id.into(),
            evidence_ids: vec![fixture.evidence_id.clone()],
        },
    )
    .await
}

#[tokio::test]
async fn memory_correction_refusal_and_deletion_propagation() {
    let db = Database::open_in_memory().await.unwrap();
    let (dataset, by_fixture) = seed_dataset(&db).await;
    let fixture = &dataset.memories[0];

    // 错误记忆纠正：新内容可检索，旧内容不再返回。
    let created = propose(&db, fixture, "库存一致性错误记忆", &fixture.task_id)
        .await
        .unwrap();
    memory::confirm_memory(db.pool(), &created.id)
        .await
        .unwrap();
    let corrected = memory::correct_memory(
        db.pool(),
        &created.id,
        "库存一致性需要事务、幂等键与对账任务",
    )
    .await
    .unwrap();
    assert_eq!(corrected.status, "confirmed");
    assert!(corrected.user_confirmed);
    let hits = repo::memory::search(db.pool(), "对账任务", false)
        .await
        .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, created.id);
    let stale = repo::memory::search(db.pool(), "错误记忆", false)
        .await
        .unwrap();
    assert!(stale.is_empty());

    // 用户拒绝学习：暂停后不进入检索与教练上下文。
    memory::pause_memory(db.pool(), &created.id).await.unwrap();
    assert!(
        repo::memory::search(db.pool(), "对账任务", true)
            .await
            .unwrap()
            .is_empty()
    );
    let context = memory::coach_context(db.pool()).await.unwrap();
    assert!(
        !context["memories"]
            .as_array()
            .unwrap()
            .iter()
            .any(|memory| memory["id"] == created.id)
    );

    // 删除传播：证据删除后记忆、推荐、画像事实均失效。
    let recommendation = repo::memory::create_recommendation(
        db.pool(),
        "training",
        &fixture.task_id,
        "基于证据的推荐",
        std::slice::from_ref(&fixture.evidence_id),
    )
    .await
    .unwrap();
    sqlx::query("UPDATE evidence_chain SET memory_status = 'deleted' WHERE id = ?1")
        .bind(&fixture.evidence_id)
        .execute(db.pool())
        .await
        .unwrap();
    let design = by_fixture.get("memory-design").unwrap();
    repo::memory::confirm(db.pool(), &design.id).await.unwrap();
    sqlx::query("UPDATE evidence_chain SET memory_status = 'deleted' WHERE id = ?1")
        .bind(&dataset.memories[1].evidence_id)
        .execute(db.pool())
        .await
        .unwrap();
    let listed = memory::list_memories(db.pool(), None, None).await.unwrap();
    assert!(!listed.iter().any(|memory| memory.id == design.id));
    assert!(
        memory::confirm_memory(db.pool(), &created.id)
            .await
            .is_err()
    );
    let context = memory::coach_context(db.pool()).await.unwrap();
    assert!(context["memories"].as_array().unwrap().is_empty());
    assert!(
        !context["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == recommendation)
    );

    // 数据边界：跨对象证据、缺失证据、非法层均拒绝。
    let cross = propose(&db, fixture, "跨对象证据", "different-task").await;
    assert_eq!(cross.unwrap_err().code, "MEMORY_EVIDENCE_MISSING");
    let missing = memory::propose_memory(
        db.pool(),
        &ProposeMemoryInput {
            layer: "semantic".into(),
            kind: "skill".into(),
            content: "缺失证据".into(),
            summary: String::new(),
            source_kind: "training".into(),
            source_id: fixture.task_id.clone(),
            evidence_ids: vec!["missing-evidence".into()],
        },
    )
    .await;
    assert_eq!(missing.unwrap_err().code, "MEMORY_EVIDENCE_MISSING");
    let invalid_layer = memory::propose_memory(
        db.pool(),
        &ProposeMemoryInput {
            layer: "working".into(),
            kind: "skill".into(),
            content: "非法层".into(),
            summary: String::new(),
            source_kind: "training".into(),
            source_id: fixture.task_id.clone(),
            evidence_ids: vec![fixture.evidence_id.clone()],
        },
    )
    .await;
    assert_eq!(invalid_layer.unwrap_err().code, "VALIDATION_ERROR");
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("mjb-agent-eval-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[tokio::test]
async fn agent_audit_survives_restart_and_tool_boundaries() {
    let dir = temp_dir("restart");
    let path = dir.join("mianjingbao-v3.db");
    let dataset = dataset();
    let fixture = &dataset.memories[0];
    let run_id;
    {
        let db = Database::open(&path).await.unwrap();
        seed_evidence(&db, fixture).await;
        run_id = agent::start_run(db.pool(), "离线评估").await.unwrap();
        let result = agent::call_tool(db.pool(), &run_id, "read_evidence", json!({}))
            .await
            .unwrap();
        assert_eq!(result.as_array().unwrap().len(), 1);
        for tool in &dataset.tool_overreach {
            let error = agent::call_tool(db.pool(), &run_id, tool, json!({}))
                .await
                .unwrap_err();
            assert_eq!(error.code, "AGENT_TOOL_DENIED");
        }
        db.close().await;
    }
    let db = Database::open(&path).await.unwrap();
    let persisted: (String, i64, i64) = sqlx::query_as(
        "SELECT r.status, (SELECT COUNT(*) FROM agent_tool_call c WHERE c.run_id=r.id),
                (SELECT COUNT(*) FROM agent_tool_call c WHERE c.run_id=r.id AND c.status='denied')
         FROM agent_run r WHERE r.id=?1",
    )
    .bind(&run_id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(persisted.0, "running");
    assert_eq!(persisted.1, 1 + dataset.tool_overreach.len() as i64);
    assert_eq!(persisted.2, dataset.tool_overreach.len() as i64);
    // 重启后同一 run 仍可派发白名单工具（审计持久化，不伪造结束）。
    let skills = agent::call_tool(db.pool(), &run_id, "read_skills", json!({}))
        .await
        .unwrap();
    assert!(skills.is_array());
    db.close().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn offline_dataset_metrics_are_reproducible() {
    async fn evaluate() -> Value {
        let db = Database::open_in_memory().await.unwrap();
        let (dataset, by_fixture) = seed_dataset(&db).await;
        let mut seen = BTreeSet::new();
        for case in &dataset.retrieval {
            let results = repo::memory::search(db.pool(), &case.query, true)
                .await
                .unwrap();
            for result in results {
                seen.insert(result.content);
            }
        }
        let expected: BTreeSet<&str> = by_fixture
            .values()
            .map(|item| item.content.as_str())
            .collect();
        let hits = seen
            .iter()
            .filter(|content| expected.contains(content.as_str()))
            .count();
        json!({
            "expected": expected.len(),
            "retrievedUnique": seen.len(),
            "expectedRetrieved": hits,
            "byFixture": by_fixture.keys().collect::<Vec<_>>(),
        })
    }
    let first = evaluate().await;
    let second = evaluate().await;
    assert_eq!(first, second);
    println!(
        "AGENT_EVAL_REPRO {}",
        serde_json::to_string(&first).unwrap()
    );
}
