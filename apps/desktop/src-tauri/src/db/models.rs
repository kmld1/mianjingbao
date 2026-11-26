//! G2 数据层模型与 IPC 传输结构。
//!
//! 所有结构序列化为 camelCase，供 `packages/contracts` 与前端 IPC Client 使用。
//! 时间统一为 UTC ISO-8601 字符串；布尔在数据库中为 0/1，在 IPC 中为 bool。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Owner {
    pub id: String,
    pub display_name: Option<String>,
    pub locale: String,
    pub theme: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Resume {
    pub id: String,
    pub title: String,
    pub content: String,
    pub is_default: bool,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResumeSummary {
    pub id: String,
    pub title: String,
    pub is_default: bool,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JobDescription {
    pub id: String,
    pub company: String,
    pub position: String,
    pub location: Option<String>,
    pub category: String,
    pub content: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JobDescriptionSummary {
    pub id: String,
    pub company: String,
    pub position: String,
    pub location: Option<String>,
    pub category: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub excerpt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PreparationCase {
    pub id: String,
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub company: String,
    pub role: String,
    pub status: String,
    pub current_stage: String,
    pub latest_analysis_id: String,
    pub current_task_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisDimension {
    pub dimension: String,
    pub score: u8,
    pub weight: f64,
    pub evidence: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub id: String,
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub case_id: Option<String>,
    pub overall_score: u8,
    pub score_source: String,
    pub scoring_engine_version: String,
    pub rubric_key: String,
    pub rubric_version: String,
    pub summary: String,
    pub transcript: String,
    pub next_best_action: String,
    pub strengths: Vec<String>,
    pub weaknesses: Vec<String>,
    pub suggestions: Vec<String>,
    pub per_question: serde_json::Value,
    pub drill_plan: serde_json::Value,
    pub dimensions: Vec<AnalysisDimension>,
    pub model_provider_id: String,
    pub model_name: String,
    pub prompt_version: String,
    pub output_status: String,
    /// 旧版未映射字段的只读归档，避免迁移缩水。
    pub legacy_extra: serde_json::Value,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSummary {
    pub id: String,
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub overall_score: u8,
    pub score_source: String,
    pub summary: String,
    pub created_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: String,
    pub kind: String,
    pub entity_id: String,
    pub content: serde_json::Value,
    pub version: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportDocument {
    pub id: String,
    pub kind: String,
    pub source_id: String,
    pub title: String,
    pub file_name: String,
    pub markdown: String,
    pub revision: String,
    pub generated_revision: String,
    pub source_route: String,
    pub related_links: serde_json::Value,
    pub status: String,
    pub title_customized: bool,
    pub user_edited_at: Option<String>,
    pub deleted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub file_sha256: Option<String>,
    pub file_bytes: Option<i64>,
    pub external_modified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReportSummary {
    pub id: String,
    pub kind: String,
    pub source_id: String,
    pub title: String,
    pub status: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRecord {
    pub id: String,
    pub record_type: String,
    pub title: String,
    pub summary: String,
    pub score: u8,
    pub detail: serde_json::Value,
    pub analysis_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub kind: String,
    pub entity_id: String,
    pub title: String,
    pub excerpt: String,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InterviewSession {
    pub id: String,
    pub case_id: String,
    pub target_role: String,
    pub jd_summary: String,
    pub mode: String,
    pub status: String,
    pub current_round: i64,
    pub total_rounds: i64,
    pub overall_score: Option<u8>,
    pub score_source: String,
    pub rubric_key: String,
    pub rubric_version: String,
    pub evidence_group_id: Option<String>,
    pub operation_id: Option<String>,
    pub provider_id: String,
    pub model_id: String,
    pub question_prompt_version: String,
    pub evaluation_prompt_version: String,
    pub created_at: String,
    pub updated_at: String,
    pub rounds: Vec<InterviewRound>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InterviewRound {
    pub id: String,
    pub session_id: String,
    pub round_index: i64,
    pub question: String,
    pub answer: String,
    pub follow_up_question: String,
    pub follow_up_type: String,
    pub follow_up_reason: String,
    pub score: u8,
    pub feedback: String,
    pub improvement_tip: String,
    pub dimensions: serde_json::Value,
    pub output_status: String,
    pub provider_id: String,
    pub model_id: String,
    pub prompt_version: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrainingTask {
    pub id: String,
    pub title: String,
    pub task_type: String,
    pub status: String,
    pub target_weakness: String,
    pub pre_score: u8,
    pub post_score: u8,
    pub skill_key: String,
    pub question_kind: String,
    pub question_text: String,
    pub rubric_key: String,
    pub rubric_version: String,
    pub parent_task_id: String,
    pub case_id: Option<String>,
    pub role_task_id: String,
    pub difficulty: String,
    pub priority: String,
    pub feedback: String,
    pub next_action: String,
    pub answer_text: String,
    pub tasks: serde_json::Value,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceChain {
    pub id: String,
    pub case_id: String,
    pub task_id: String,
    pub evidence_group_id: Option<String>,
    pub dimension: String,
    pub score: u8,
    pub evidence: String,
    pub feedback: String,
    pub improvement: String,
    pub attempt_kind: Option<String>,
    pub memory_status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryItem {
    pub id: String,
    pub layer: String,
    pub kind: String,
    pub content: String,
    pub summary: String,
    pub source_kind: String,
    pub source_id: String,
    pub evidence_ids: Vec<String>,
    pub evidence_count: i64,
    pub confidence: f64,
    pub status: String,
    pub user_confirmed: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GrowthSnapshot {
    pub id: String,
    pub period: String,
    pub overall_score: Option<u8>,
    pub dimensions: serde_json::Value,
    pub evidence_count: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeaknessAssessment {
    pub id: String,
    pub skill_key: String,
    pub evidence_count: i64,
    pub score: Option<u8>,
    pub confidence: f64,
    pub status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStatus {
    pub status: String,
    pub library_id: Option<String>,
    pub library_name: Option<String>,
    pub library_directory: Option<String>,
    pub database_path: Option<String>,
    pub schema_version: i64,
    pub owner_id: Option<String>,
    pub counts: LibraryCounts,
    pub migration: Option<MigrationSummary>,
    pub source_diverged: bool,
    pub checked_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCounts {
    pub resumes: i64,
    pub job_descriptions: i64,
    pub analyses: i64,
    pub interviews: i64,
    pub training_tasks: i64,
    pub reports: i64,
    pub history: i64,
    pub evidence: i64,
    pub memories: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationSummary {
    pub source_path: String,
    pub source_sha256: String,
    pub imported_at: String,
    pub report: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub status: String,
    pub source_path: String,
    pub source_sha256: String,
    pub target_path: String,
    pub target_sha256: String,
    pub target_bytes: u64,
    pub elapsed_ms: u128,
    pub source_counts: serde_json::Value,
    pub imported_counts: serde_json::Value,
    pub target_counts: serde_json::Value,
    pub report_files: i64,
    pub fts_counts: serde_json::Value,
    pub integrity_check: String,
    pub foreign_key_violations: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectResolution {
    pub status: String,
    pub kind: String,
    pub entity_id: String,
    pub title: Option<String>,
    pub route: Option<String>,
    pub detail: Option<String>,
}

/* --------------------------------------------------------------- 写入输入 */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateResumeInput {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateResumeInput {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub is_default: bool,
    pub expected_updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateJobDescriptionInput {
    pub company: String,
    pub position: String,
    pub location: Option<String>,
    #[serde(default = "default_category")]
    pub category: String,
    pub content: String,
}

fn default_category() -> String {
    "general".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateJobDescriptionInput {
    pub id: String,
    pub company: String,
    pub position: String,
    pub location: Option<String>,
    #[serde(default = "default_category")]
    pub category: String,
    pub content: String,
    pub expected_updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCaseInput {
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub company: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackRecord {
    pub id: String,
    pub understood: bool,
    pub useful: bool,
    pub comment: String,
    pub status: String,
    pub severity: String,
    pub source_page: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitFeedbackInput {
    #[serde(default)]
    pub submission_id: Option<uuid::Uuid>,
    pub understood: bool,
    pub useful: bool,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub source_page: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCaseInput {
    pub id: String,
    pub resume_id: Option<String>,
    pub jd_id: Option<String>,
    pub company: String,
    pub role: String,
    pub status: String,
    pub current_stage: String,
    pub expected_updated_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDraftInput {
    pub kind: String,
    pub entity_id: String,
    pub content: serde_json::Value,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReportInput {
    pub id: String,
    pub title: Option<String>,
    pub markdown: Option<String>,
    pub expected_revision: String,
    #[serde(default)]
    pub adopt_external: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReportInput {
    pub id: String,
    pub expected_revision: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    #[serde(default)]
    pub include_deleted: bool,
    pub limit: Option<i64>,
}

/* ------------------------------------------------------------ F24 今日任务 */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MissionStep {
    pub id: String,
    pub mission_id: String,
    pub sort: i64,
    pub title: String,
    pub description: String,
    pub kind: String,
    pub task_id: String,
    pub status: String,
    pub meta: serde_json::Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mission {
    pub id: String,
    pub date: String,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub completion: u8,
    pub meta: serde_json::Value,
    pub created_at: String,
    pub updated_at: String,
    pub steps: Vec<MissionStep>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissionStepInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_mission_kind")]
    pub kind: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default = "default_mission_step_status")]
    pub status: String,
}

fn default_mission_kind() -> String {
    "training".into()
}

fn default_mission_step_status() -> String {
    "pending".into()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMissionInput {
    pub date: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub steps: Vec<MissionStepInput>,
}
