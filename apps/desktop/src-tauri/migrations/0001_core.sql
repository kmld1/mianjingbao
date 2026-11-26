-- MJB-NEXT G2 核心数据层（SQLx migration 0001）
-- 约束：
--   * 单本地所有者 local_owner；旧 userId 只作 legacy_user_id 溯源。
--   * 时间统一 TEXT UTC ISO-8601（YYYY-MM-DDTHH:MM:SS.sss+00:00）。
--   * JSON 列使用 json_valid() CHECK；新写入必须由 Rust 服务保证合法 JSON。
--   * 布尔使用 0/1 并带 CHECK。
--   * 概率类字段不进入本 schema（OfferReadiness.probability / passProbability 仅归档）。

CREATE TABLE library_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE local_owner (
  id             TEXT PRIMARY KEY,
  legacy_user_id TEXT,
  display_name   TEXT,
  locale         TEXT NOT NULL DEFAULT 'zh-CN',
  theme          TEXT NOT NULL DEFAULT 'system',
  created_at     TEXT NOT NULL
);

CREATE TABLE resume (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_resume_owner_updated ON resume(owner_id, updated_at DESC);
CREATE INDEX idx_resume_owner_deleted ON resume(owner_id, deleted_at);

CREATE TABLE job_description (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  company    TEXT NOT NULL,
  position   TEXT NOT NULL,
  location   TEXT,
  category   TEXT NOT NULL DEFAULT 'general',
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_jd_owner_updated ON job_description(owner_id, updated_at DESC);
CREATE INDEX idx_jd_owner_deleted ON job_description(owner_id, deleted_at);
CREATE INDEX idx_jd_company ON job_description(company);

CREATE TABLE preparation_case (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  resume_id          TEXT REFERENCES resume(id) ON DELETE SET NULL,
  jd_id              TEXT REFERENCES job_description(id) ON DELETE SET NULL,
  company            TEXT NOT NULL DEFAULT '',
  role               TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'active',
  current_stage      TEXT NOT NULL DEFAULT 'analysis',
  latest_analysis_id TEXT NOT NULL DEFAULT '',
  current_task_id    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  deleted_at         TEXT
);
CREATE INDEX idx_case_owner_updated ON preparation_case(owner_id, updated_at DESC);
CREATE INDEX idx_case_owner_deleted ON preparation_case(owner_id, deleted_at);

CREATE TABLE analysis (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  resume_id            TEXT REFERENCES resume(id) ON DELETE SET NULL,
  jd_id                TEXT REFERENCES job_description(id) ON DELETE SET NULL,
  case_id              TEXT REFERENCES preparation_case(id) ON DELETE SET NULL,
  overall_score        INTEGER NOT NULL CHECK (overall_score BETWEEN 0 AND 100),
  score_source         TEXT NOT NULL DEFAULT 'rust_scoring'
                       CHECK (score_source IN ('rust_scoring', 'legacy_ai')),
  scoring_engine_version TEXT NOT NULL DEFAULT 'analysis.v1',
  rubric_key           TEXT NOT NULL DEFAULT 'analysis.match.v1',
  rubric_version       TEXT NOT NULL DEFAULT '1',
  summary              TEXT NOT NULL,
  transcript           TEXT NOT NULL DEFAULT '',
  next_best_action     TEXT NOT NULL DEFAULT '',
  strengths_json       TEXT NOT NULL CHECK (json_valid(strengths_json)),
  weaknesses_json      TEXT NOT NULL CHECK (json_valid(weaknesses_json)),
  suggestions_json     TEXT NOT NULL CHECK (json_valid(suggestions_json)),
  per_question_json    TEXT NOT NULL CHECK (json_valid(per_question_json)),
  drill_plan_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(drill_plan_json)),
  model_provider_id    TEXT NOT NULL DEFAULT '',
  model_name           TEXT NOT NULL DEFAULT '',
  prompt_version       TEXT NOT NULL DEFAULT '',
  output_status        TEXT NOT NULL DEFAULT 'complete'
                       CHECK (output_status IN ('complete', 'truncated', 'invalid')),
  legacy_extra_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(legacy_extra_json)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  deleted_at           TEXT
);
CREATE INDEX idx_analysis_owner_created ON analysis(owner_id, created_at DESC);
CREATE INDEX idx_analysis_owner_deleted ON analysis(owner_id, deleted_at);
CREATE INDEX idx_analysis_case ON analysis(case_id);
CREATE INDEX idx_analysis_resume ON analysis(resume_id);
CREATE INDEX idx_analysis_jd ON analysis(jd_id);

CREATE TABLE analysis_dimension (
  analysis_id TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  dimension   TEXT NOT NULL,
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  weight      REAL NOT NULL CHECK (weight >= 0.0 AND weight <= 1.0),
  evidence    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (analysis_id, dimension)
);

CREATE TABLE interview_question (
  id                    TEXT PRIMARY KEY,
  owner_id              TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  jd_id                 TEXT REFERENCES job_description(id) ON DELETE SET NULL,
  category              TEXT NOT NULL,
  question              TEXT NOT NULL,
  intent                TEXT NOT NULL DEFAULT '',
  answer_framework      TEXT NOT NULL DEFAULT '',
  follow_up_dirs_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(follow_up_dirs_json)),
  hints_json            TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(hints_json)),
  scoring_criteria_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scoring_criteria_json)),
  visible               INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  status                TEXT NOT NULL DEFAULT 'published',
  created_at            TEXT NOT NULL
);
CREATE INDEX idx_question_owner_category ON interview_question(owner_id, category);

CREATE TABLE interview_session (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  case_id          TEXT NOT NULL DEFAULT '',
  target_role      TEXT NOT NULL DEFAULT '',
  jd_summary       TEXT NOT NULL DEFAULT '',
  mode             TEXT NOT NULL DEFAULT 'technical',
  status           TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'paused', 'completed', 'aborted')),
  current_round    INTEGER NOT NULL DEFAULT 0 CHECK (current_round >= 0),
  total_rounds     INTEGER NOT NULL DEFAULT 6 CHECK (total_rounds BETWEEN 1 AND 20),
  overall_score    INTEGER CHECK (overall_score BETWEEN 0 AND 100),
  score_source     TEXT NOT NULL DEFAULT 'rust_scoring',
  rubric_key       TEXT NOT NULL DEFAULT 'interview.v1',
  rubric_version   TEXT NOT NULL DEFAULT '1',
  evidence_group_id TEXT UNIQUE,
  operation_id     TEXT UNIQUE,
  history_record_id TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_session_owner_created ON interview_session(owner_id, created_at DESC);
CREATE INDEX idx_session_status ON interview_session(status);

CREATE TABLE interview_round (
  id                 TEXT PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES interview_session(id) ON DELETE CASCADE,
  round_index        INTEGER NOT NULL CHECK (round_index >= 0),
  question           TEXT NOT NULL,
  answer             TEXT NOT NULL DEFAULT '',
  follow_up_question TEXT NOT NULL DEFAULT '',
  follow_up_type     TEXT NOT NULL DEFAULT 'none',
  follow_up_reason   TEXT NOT NULL DEFAULT '',
  score              INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  feedback           TEXT NOT NULL DEFAULT '',
  improvement_tip    TEXT NOT NULL DEFAULT '',
  dimensions_json    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(dimensions_json)),
  output_status      TEXT NOT NULL DEFAULT 'complete'
                     CHECK (output_status IN ('complete', 'truncated', 'invalid')),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (session_id, round_index)
);
CREATE INDEX idx_round_session ON interview_round(session_id, round_index);

CREATE TABLE training_task (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  type            TEXT NOT NULL DEFAULT 'practice',
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'active', 'completed', 'skipped', 'aborted')),
  target_weakness TEXT NOT NULL DEFAULT '',
  pre_score       INTEGER NOT NULL DEFAULT 0 CHECK (pre_score BETWEEN 0 AND 100),
  post_score      INTEGER NOT NULL DEFAULT 0 CHECK (post_score BETWEEN 0 AND 100),
  skill_key       TEXT NOT NULL DEFAULT '',
  question_kind   TEXT NOT NULL DEFAULT '',
  question_text   TEXT NOT NULL DEFAULT '',
  rubric_key      TEXT NOT NULL DEFAULT 'training.v2',
  rubric_version  TEXT NOT NULL DEFAULT '2',
  parent_task_id  TEXT NOT NULL DEFAULT '',
  case_id         TEXT REFERENCES preparation_case(id) ON DELETE SET NULL,
  analysis_id     TEXT,
  difficulty      TEXT NOT NULL DEFAULT 'medium',
  priority        TEXT NOT NULL DEFAULT 'medium',
  feedback        TEXT NOT NULL DEFAULT '',
  next_action     TEXT NOT NULL DEFAULT '',
  tasks_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tasks_json)),
  completed_at    TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_training_owner_created ON training_task(owner_id, created_at DESC);
CREATE INDEX idx_training_owner_status ON training_task(owner_id, status, created_at);
CREATE INDEX idx_training_owner_skill ON training_task(owner_id, skill_key);

CREATE TABLE evidence_group (
  group_id     TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL
);

CREATE TABLE evidence_chain (
  id                   TEXT PRIMARY KEY,
  owner_id             TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  case_id              TEXT NOT NULL DEFAULT '',
  task_id              TEXT NOT NULL,
  evidence_group_id    TEXT REFERENCES evidence_group(group_id) ON DELETE SET NULL,
  dimension            TEXT NOT NULL DEFAULT '',
  score                INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  evidence             TEXT NOT NULL DEFAULT '',
  feedback             TEXT NOT NULL DEFAULT '',
  improvement          TEXT NOT NULL DEFAULT '',
  question_fingerprint TEXT,
  attempt_fingerprint  TEXT,
  attempt_kind         TEXT,
  source_kind          TEXT,
  score_source         TEXT,
  rubric_key           TEXT,
  rubric_version       TEXT,
  rubric_breakdown_json TEXT CHECK (rubric_breakdown_json IS NULL OR json_valid(rubric_breakdown_json)),
  question_text        TEXT,
  answer_excerpt       TEXT,
  question_difficulty  TEXT,
  scorer_provider_id   TEXT,
  scorer_model         TEXT,
  operation_id         TEXT,
  memory_status        TEXT NOT NULL DEFAULT 'active'
                       CHECK (memory_status IN ('active', 'corrected', 'excluded', 'deleted')),
  user_corrected_at    TEXT,
  user_note            TEXT NOT NULL DEFAULT '',
  created_at           TEXT NOT NULL,
  UNIQUE (owner_id, task_id, attempt_fingerprint)
);
CREATE INDEX idx_evidence_owner_created ON evidence_chain(owner_id, created_at DESC);
CREATE INDEX idx_evidence_owner_status ON evidence_chain(owner_id, memory_status, created_at);
CREATE INDEX idx_evidence_task ON evidence_chain(task_id);
CREATE INDEX idx_evidence_group ON evidence_chain(evidence_group_id);

CREATE TABLE skill_profile (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  skill_key      TEXT NOT NULL,
  score          INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  level          TEXT NOT NULL DEFAULT 'developing',
  evidence_count INTEGER NOT NULL DEFAULT 0 CHECK (evidence_count >= 0),
  updated_at     TEXT NOT NULL,
  UNIQUE (owner_id, skill_key)
);

CREATE TABLE mission (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  title      TEXT NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  completion INTEGER NOT NULL DEFAULT 0 CHECK (completion BETWEEN 0 AND 100),
  meta_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_id, date)
);

CREATE TABLE mission_step (
  id          TEXT PRIMARY KEY,
  mission_id  TEXT NOT NULL REFERENCES mission(id) ON DELETE CASCADE,
  sort        INTEGER NOT NULL DEFAULT 0,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'training',
  task_id     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'done', 'skipped')),
  meta_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json)),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_mission_step_mission ON mission_step(mission_id, sort);

CREATE TABLE report_document (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL,
  source_id          TEXT NOT NULL,
  title              TEXT NOT NULL,
  file_name          TEXT NOT NULL,
  markdown           TEXT NOT NULL,
  revision           TEXT NOT NULL DEFAULT '',
  generated_revision TEXT NOT NULL DEFAULT '',
  source_route       TEXT NOT NULL DEFAULT '',
  related_links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(related_links_json)),
  status             TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'deleted')),
  title_customized   INTEGER NOT NULL DEFAULT 0 CHECK (title_customized IN (0, 1)),
  user_edited_at     TEXT,
  deleted_at         TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (owner_id, kind, source_id)
);
CREATE INDEX idx_report_owner_status ON report_document(owner_id, status, created_at DESC);

CREATE TABLE report_file (
  document_id   TEXT PRIMARY KEY REFERENCES report_document(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  bytes         INTEGER NOT NULL CHECK (bytes >= 0),
  file_mtime    TEXT
);

CREATE TABLE history_record (
  id          TEXT PRIMARY KEY,
  owner_id    TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,
  summary     TEXT NOT NULL DEFAULT '',
  score       INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  analysis_id TEXT REFERENCES analysis(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_history_owner_created ON history_record(owner_id, created_at DESC);
CREATE INDEX idx_history_owner_type ON history_record(owner_id, type, created_at DESC);

CREATE TABLE ai_call_log (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL DEFAULT '',
  request_id        TEXT NOT NULL DEFAULT '',
  endpoint          TEXT NOT NULL DEFAULT '',
  task_type         TEXT NOT NULL,
  provider_id       TEXT NOT NULL,
  model             TEXT NOT NULL,
  model_tier        TEXT NOT NULL DEFAULT 'flash',
  is_fallback       INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1)),
  prompt_tokens     INTEGER CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens INTEGER CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  total_tokens      INTEGER CHECK (total_tokens IS NULL OR total_tokens >= 0),
  estimated_cost_cny REAL,
  usage_status      TEXT NOT NULL DEFAULT 'unavailable'
                    CHECK (usage_status IN ('complete', 'partial', 'unavailable', 'legacy_unknown')),
  cost_status       TEXT NOT NULL DEFAULT 'unknown'
                    CHECK (cost_status IN ('estimated', 'unknown')),
  request_count     INTEGER CHECK (request_count IS NULL OR request_count >= 0),
  latency_ms        INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  success           INTEGER NOT NULL DEFAULT 1 CHECK (success IN (0, 1)),
  error_code        TEXT NOT NULL DEFAULT '',
  route_reason      TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_ai_log_created ON ai_call_log(created_at DESC);
CREATE INDEX idx_ai_log_task ON ai_call_log(task_type, created_at DESC);

CREATE TABLE event_log (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL DEFAULT '',
  event      TEXT NOT NULL,
  meta_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_event_created ON event_log(created_at DESC);

CREATE TABLE app_config (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL CHECK (json_valid(value)),
  category   TEXT NOT NULL DEFAULT 'general',
  updated_at TEXT NOT NULL
);

CREATE TABLE feedback_record (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL DEFAULT '',
  understood INTEGER NOT NULL DEFAULT 0 CHECK (understood IN (0, 1)),
  useful     INTEGER NOT NULL DEFAULT 0 CHECK (useful IN (0, 1)),
  comment    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'open',
  severity   TEXT NOT NULL DEFAULT 'medium',
  source_page TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE draft (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  entity_id    TEXT NOT NULL DEFAULT '',
  content_json TEXT NOT NULL CHECK (json_valid(content_json)),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at   TEXT NOT NULL,
  UNIQUE (owner_id, kind, entity_id)
);
CREATE INDEX idx_draft_owner_updated ON draft(owner_id, updated_at DESC);

CREATE TABLE asset (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  bytes         INTEGER NOT NULL CHECK (bytes >= 0),
  created_at    TEXT NOT NULL
);

CREATE TABLE operation (
  operation_id TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  completed_at TEXT NOT NULL
);

CREATE TABLE migration_source_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  source_path   TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  imported_at   TEXT NOT NULL
);

CREATE TABLE legacy_archive (
  id         TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  row_id     TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  archived_at TEXT NOT NULL
);
CREATE INDEX idx_legacy_archive_table ON legacy_archive(table_name);

CREATE TABLE memory_item (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  layer             TEXT NOT NULL CHECK (layer IN ('episodic', 'semantic', 'procedural', 'profile')),
  kind              TEXT NOT NULL,
  content           TEXT NOT NULL,
  summary           TEXT NOT NULL DEFAULT '',
  source_kind       TEXT NOT NULL,
  source_id         TEXT NOT NULL DEFAULT '',
  evidence_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_ids_json)),
  evidence_count    INTEGER NOT NULL DEFAULT 0 CHECK (evidence_count >= 0),
  confidence        REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  status            TEXT NOT NULL DEFAULT 'candidate'
                    CHECK (status IN ('candidate', 'confirmed', 'disputed', 'expired', 'deleted')),
  user_confirmed    INTEGER NOT NULL DEFAULT 0 CHECK (user_confirmed IN (0, 1)),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  deleted_at        TEXT
);
CREATE INDEX idx_memory_owner_status ON memory_item(owner_id, status, updated_at DESC);
CREATE INDEX idx_memory_owner_layer ON memory_item(owner_id, layer);

CREATE TABLE profile_fact (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL,
  value             TEXT NOT NULL,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_ids_json)),
  confidence        REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  status            TEXT NOT NULL DEFAULT 'candidate'
                    CHECK (status IN ('candidate', 'confirmed', 'disputed', 'expired', 'deleted')),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  deleted_at        TEXT
);
CREATE INDEX idx_profile_fact_owner ON profile_fact(owner_id, status, kind);

CREATE TABLE weakness_assessment (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  skill_key      TEXT NOT NULL,
  evidence_count INTEGER NOT NULL DEFAULT 0 CHECK (evidence_count >= 0),
  score          INTEGER CHECK (score BETWEEN 0 AND 100),
  confidence     REAL NOT NULL DEFAULT 0 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  status         TEXT NOT NULL DEFAULT 'insufficient_evidence'
                 CHECK (status IN ('insufficient_evidence', 'active', 'resolved', 'deleted')),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  UNIQUE (owner_id, skill_key)
);

CREATE TABLE recommendation (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL,
  target_id         TEXT NOT NULL DEFAULT '',
  reason            TEXT NOT NULL,
  evidence_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_ids_json)),
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'dismissed', 'deleted')),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_recommendation_owner ON recommendation(owner_id, status, created_at DESC);

CREATE TABLE growth_snapshot (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  period         TEXT NOT NULL,
  overall_score  INTEGER CHECK (overall_score BETWEEN 0 AND 100),
  dimensions_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(dimensions_json)),
  evidence_count INTEGER NOT NULL DEFAULT 0 CHECK (evidence_count >= 0),
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_growth_owner_created ON growth_snapshot(owner_id, created_at DESC);

CREATE TABLE agent_run (
  id                TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  goal              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'running'
                    CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  model_provider_id TEXT NOT NULL DEFAULT '',
  model_name        TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  completed_at      TEXT
);

CREATE TABLE agent_tool_call (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES agent_run(id) ON DELETE CASCADE,
  tool_name   TEXT NOT NULL,
  args_json   TEXT NOT NULL CHECK (json_valid(args_json)),
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'denied', 'error')),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_agent_tool_run ON agent_tool_call(run_id, created_at);