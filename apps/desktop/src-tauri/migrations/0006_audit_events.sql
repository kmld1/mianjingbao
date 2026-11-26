-- F51 持久化审计：只追加事件、工具拒绝/错误码，以及异常终止的运行收敛。
-- 事件只保存标识、状态与计数，不保存 API Key、密码、完整 Prompt 或记忆正文。

ALTER TABLE agent_tool_call ADD COLUMN denial_code TEXT;
ALTER TABLE agent_tool_call ADD COLUMN error_code TEXT;

CREATE TABLE audit_event (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT NOT NULL,
  kind         TEXT NOT NULL,
  subject_kind TEXT NOT NULL DEFAULT '',
  subject_id   TEXT NOT NULL DEFAULT '',
  detail_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_audit_owner_created ON audit_event(owner_id, created_at DESC);
CREATE INDEX idx_audit_kind_created ON audit_event(owner_id, kind, created_at DESC);
CREATE INDEX idx_audit_subject ON audit_event(owner_id, subject_kind, subject_id);

-- 记忆变更：只记录层级、类型、状态和证据数量，不记录正文。
CREATE TRIGGER audit_memory_insert AFTER INSERT ON memory_item
BEGIN
  INSERT INTO audit_event(id, owner_id, kind, subject_kind, subject_id, detail_json, created_at)
  VALUES (
    lower(hex(randomblob(16))), NEW.owner_id, 'memory.proposed', 'memory', NEW.id,
    json_object(
      'layer', NEW.layer,
      'kind', NEW.kind,
      'status', NEW.status,
      'sourceKind', NEW.source_kind,
      'evidenceCount', NEW.evidence_count
    ),
    NEW.created_at
  );
END;

CREATE TRIGGER audit_memory_status AFTER UPDATE OF status ON memory_item
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO audit_event(id, owner_id, kind, subject_kind, subject_id, detail_json, created_at)
  VALUES (
    lower(hex(randomblob(16))), NEW.owner_id, 'memory.status_changed', 'memory', NEW.id,
    json_object(
      'layer', NEW.layer,
      'kind', NEW.kind,
      'from', OLD.status,
      'to', NEW.status
    ),
    NEW.updated_at
  );
END;

-- Agent 运行：开始与结束状态进入同一时间线，便于识别异常终止。
CREATE TRIGGER audit_agent_run_insert AFTER INSERT ON agent_run
BEGIN
  INSERT INTO audit_event(id, owner_id, kind, subject_kind, subject_id, detail_json, created_at)
  VALUES (
    lower(hex(randomblob(16))), NEW.owner_id, 'agent.run_started', 'agent_run', NEW.id,
    json_object(
      'status', NEW.status,
      'providerId', NEW.model_provider_id,
      'model', NEW.model_name
    ),
    NEW.created_at
  );
END;

CREATE TRIGGER audit_agent_run_status AFTER UPDATE OF status ON agent_run
WHEN OLD.status <> NEW.status
BEGIN
  INSERT INTO audit_event(id, owner_id, kind, subject_kind, subject_id, detail_json, created_at)
  VALUES (
    lower(hex(randomblob(16))), NEW.owner_id, 'agent.run_finished', 'agent_run', NEW.id,
    json_object('from', OLD.status, 'to', NEW.status),
    COALESCE(NEW.completed_at, strftime('%Y-%m-%dT%H:%M:%f+00:00', 'now'))
  );
END;