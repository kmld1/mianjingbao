CREATE TABLE report_revision (
  document_id TEXT NOT NULL REFERENCES report_document(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (document_id, revision)
);

INSERT INTO report_revision
  SELECT id, revision, title, markdown, updated_at FROM report_document;

CREATE TRIGGER report_revision_insert AFTER INSERT ON report_document
BEGIN
  INSERT INTO report_revision VALUES (NEW.id, NEW.revision, NEW.title, NEW.markdown, NEW.updated_at);
END;

CREATE TRIGGER report_revision_update AFTER UPDATE OF revision ON report_document
WHEN OLD.revision <> NEW.revision
BEGIN
  INSERT INTO report_revision VALUES (NEW.id, NEW.revision, NEW.title, NEW.markdown, NEW.updated_at);
END;

CREATE TABLE training_evaluation_provenance (
  task_id TEXT PRIMARY KEY REFERENCES training_task(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES local_owner(id),
  request_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL REFERENCES evidence_chain(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT,
  prompt_version TEXT NOT NULL,
  prompt_sha256 TEXT NOT NULL,
  rubric_key TEXT NOT NULL,
  rubric_version TEXT NOT NULL,
  parameters_json TEXT NOT NULL CHECK (json_valid(parameters_json)),
  answer_fingerprint TEXT NOT NULL,
  UNIQUE(owner_id, request_id)
);

CREATE TABLE agent_tool_evidence (
  call_id TEXT NOT NULL REFERENCES agent_tool_call(id) ON DELETE CASCADE,
  evidence_id TEXT NOT NULL REFERENCES evidence_chain(id) ON DELETE CASCADE,
  PRIMARY KEY (call_id, evidence_id)
);

ALTER TABLE recommendation ADD COLUMN agent_run_id TEXT REFERENCES agent_run(id);
