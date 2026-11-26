-- F27–F33 / F43 / F47–F51 旧能力迁移：保留旧字段 JSON，并提供可编辑的关键字段。
-- 只做前向兼容新增；旧数据通过 legacy_archive 投影，不原地接管旧库。

CREATE TABLE career_goal (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  target_role   TEXT NOT NULL,
  target_company TEXT NOT NULL DEFAULT '',
  target_industry TEXT NOT NULL DEFAULT '',
  deadline      TEXT,
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'completed', 'paused', 'archived')),
  notes         TEXT NOT NULL DEFAULT '',
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_career_goal_owner ON career_goal(owner_id, status, created_at DESC);

CREATE TABLE career_strategy (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  goal_id         TEXT NOT NULL DEFAULT '',
  competitiveness INTEGER NOT NULL DEFAULT 0 CHECK (competitiveness BETWEEN 0 AND 100),
  strategy_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(strategy_json)),
  legacy_source   TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (owner_id)
);

CREATE TABLE sprint_plan (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  company       TEXT NOT NULL,
  role          TEXT NOT NULL,
  summary       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'active', 'completed', 'archived')),
  plan_json     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(plan_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_sprint_owner ON sprint_plan(owner_id, status, updated_at DESC);

CREATE TABLE interview_outcome (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  company       TEXT NOT NULL,
  role          TEXT NOT NULL,
  round         TEXT NOT NULL DEFAULT '',
  outcome       TEXT NOT NULL DEFAULT 'pending',
  summary       TEXT NOT NULL DEFAULT '',
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_outcome_owner ON interview_outcome(owner_id, created_at DESC);

CREATE TABLE failure_debrief (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  company       TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT '',
  round         TEXT NOT NULL DEFAULT '',
  result        TEXT NOT NULL DEFAULT 'rejected',
  summary       TEXT NOT NULL DEFAULT '',
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_debrief_owner ON failure_debrief(owner_id, created_at DESC);

CREATE TABLE role_task (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  role_key      TEXT NOT NULL DEFAULT '',
  task_type     TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL,
  difficulty    TEXT NOT NULL DEFAULT 'medium',
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_role_task_owner ON role_task(owner_id, role_key, updated_at DESC);

CREATE TABLE role_task_result (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  role_task_id  TEXT NOT NULL,
  total_score   INTEGER NOT NULL DEFAULT 0 CHECK (total_score BETWEEN 0 AND 100),
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_role_task_result_owner ON role_task_result(owner_id, created_at DESC);

CREATE TABLE company_profile (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  company_name  TEXT NOT NULL,
  industry      TEXT NOT NULL DEFAULT '',
  credibility   TEXT NOT NULL DEFAULT 'unverified',
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_company_profile_owner ON company_profile(owner_id, company_name);

CREATE TABLE star_story (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  situation     TEXT NOT NULL DEFAULT '',
  task          TEXT NOT NULL DEFAULT '',
  action        TEXT NOT NULL DEFAULT '',
  result        TEXT NOT NULL DEFAULT '',
  tags_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  source        TEXT NOT NULL DEFAULT 'manual',
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_star_story_owner ON star_story(owner_id, updated_at DESC);

CREATE TABLE offer_readiness_snapshot (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  total_score   INTEGER NOT NULL DEFAULT 0 CHECK (total_score BETWEEN 0 AND 100),
  level         TEXT NOT NULL DEFAULT 'developing',
  detail_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  legacy_source TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_readiness_owner ON offer_readiness_snapshot(owner_id, created_at DESC);

CREATE TABLE legacy_local_import (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  file_name    TEXT NOT NULL DEFAULT '',
  sha256       TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  imported_at  TEXT NOT NULL,
  UNIQUE (owner_id, kind, sha256)
);
CREATE INDEX idx_legacy_local_owner ON legacy_local_import(owner_id, kind, imported_at DESC);