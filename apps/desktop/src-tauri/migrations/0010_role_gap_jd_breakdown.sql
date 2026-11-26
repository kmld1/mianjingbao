-- F33 岗位差距与 JD 拆解：持久化 AI 参考结果与完整溯源；不写入正式分数。

CREATE TABLE role_gap_analysis (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  resume_id     TEXT NOT NULL DEFAULT '',
  jd_id         TEXT NOT NULL DEFAULT '',
  resume_sha256 TEXT NOT NULL DEFAULT '',
  jd_sha256     TEXT NOT NULL DEFAULT '',
  result_json   TEXT NOT NULL CHECK (json_valid(result_json)),
  source_type   TEXT NOT NULL DEFAULT 'ai_generated',
  confidence    TEXT NOT NULL DEFAULT 'medium',
  provider_id   TEXT NOT NULL,
  model_id      TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  prompt_sha256 TEXT NOT NULL,
  request_id    TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_role_gap_request ON role_gap_analysis(owner_id, request_id);
CREATE INDEX idx_role_gap_owner ON role_gap_analysis(owner_id, created_at DESC);

CREATE TABLE jd_breakdown (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  jd_id          TEXT NOT NULL DEFAULT '',
  jd_sha256      TEXT NOT NULL,
  jd_excerpt     TEXT NOT NULL DEFAULT '',
  result_json    TEXT NOT NULL CHECK (json_valid(result_json)),
  source_type    TEXT NOT NULL DEFAULT 'ai_generated',
  confidence     TEXT NOT NULL DEFAULT 'medium',
  provider_id    TEXT NOT NULL,
  model_id       TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  prompt_sha256  TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_jd_breakdown_request ON jd_breakdown(owner_id, request_id);
CREATE INDEX idx_jd_breakdown_owner ON jd_breakdown(owner_id, created_at DESC);