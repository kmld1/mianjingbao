-- Keep the existing evidence, memory and training records authoritative.
-- Preferences and recommendations are scoped to one preparation case by default.
CREATE TABLE coach_settings (
  owner_id TEXT PRIMARY KEY REFERENCES local_owner(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  active_case TEXT REFERENCES preparation_case(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL DEFAULT 0
);
-- A tool run never follows the user into another role. Legacy unassigned
-- evidence stays available only before a personalized context exists.
CREATE VIEW coach_tool_scope AS
 SELECT coalesce(p.id,'') AS case_id
 FROM coach_settings s JOIN preparation_case p ON p.id=s.active_case AND p.owner_id=s.owner_id
 WHERE s.owner_id='local_owner' AND s.enabled=1 AND p.deleted_at IS NULL
 UNION ALL SELECT '' WHERE NOT EXISTS (SELECT 1 FROM coach_settings WHERE owner_id='local_owner');
CREATE TRIGGER coach_end_unscoped_run AFTER INSERT ON coach_settings
BEGIN
 UPDATE agent_run SET status='cancelled',completed_at=STRFTIME('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE owner_id=NEW.owner_id AND status='running';
END;
CREATE TRIGGER coach_end_stale_run AFTER UPDATE OF revision ON coach_settings WHEN OLD.revision<>NEW.revision
BEGIN
 UPDATE agent_run SET status='cancelled',completed_at=STRFTIME('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE owner_id=NEW.owner_id AND status='running';
END;
CREATE TABLE coach_preferences (
  case_id TEXT PRIMARY KEY REFERENCES preparation_case(id) ON DELETE CASCADE,
  preferences TEXT NOT NULL CHECK(json_valid(preferences)),
  updated_at TEXT NOT NULL
);
CREATE TABLE coach_method (
  case_id TEXT NOT NULL REFERENCES preparation_case(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK(method IN ('outline','example')),
  version INTEGER NOT NULL CHECK(version IN (1,2)),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(case_id,method)
);
CREATE TABLE coach_practice (
  task_id TEXT PRIMARY KEY REFERENCES training_task(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('report','outcome','evidence','debrief')),
  quote TEXT NOT NULL,
  evidence_id TEXT REFERENCES evidence_chain(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK(method IN ('outline','example')),
  version INTEGER NOT NULL CHECK(version IN (1,2)),
  feedback INTEGER NOT NULL DEFAULT 0 CHECK(feedback BETWEEN -1 AND 1),
  due_at TEXT NOT NULL,
  valid INTEGER NOT NULL DEFAULT 1 CHECK(valid IN (0,1)),
  event_key TEXT NOT NULL
);
CREATE UNIQUE INDEX coach_active_practice ON coach_practice(event_key) WHERE valid=1;
CREATE INDEX coach_practice_evidence ON coach_practice(evidence_id);
CREATE INDEX coach_practice_source ON coach_practice(source_kind,source_id);

-- The same live text must be used for retrieval and for authorizing a quote.
-- A corrected answer can never acquire its previous evaluation as new evidence.
CREATE VIEW coach_live_evidence AS
 SELECT e.*,e.rowid AS source_order,
   coalesce(nullif(trim(e.user_note),''),CASE WHEN m.status='confirmed' AND m.user_confirmed=1
     THEN nullif(trim(m.content),'') END,e.answer_excerpt) AS current_answer
 FROM evidence_chain e
 LEFT JOIN memory_item m ON m.id=coalesce((SELECT id FROM memory_item WHERE id='answer:'||e.id),
    (SELECT l.id FROM memory_item l WHERE l.source_kind='evidence' AND l.kind='answer' AND l.source_id=e.id
     AND l.owner_id=e.owner_id ORDER BY l.updated_at DESC,l.rowid DESC LIMIT 1)) AND m.owner_id=e.owner_id
 WHERE e.memory_status='active' AND (m.id IS NULL OR
   (m.deleted_at IS NULL AND m.status IN ('candidate','confirmed')))
   AND NOT EXISTS(SELECT 1 FROM coach_practice p WHERE p.task_id=e.task_id AND p.valid=0);

CREATE TABLE provider_grant (
  provider_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('analysis','interview','training','assets','coach','history')),
  PRIMARY KEY(provider_id,endpoint,purpose)
);
CREATE INDEX coach_legacy_answer ON memory_item(source_kind,kind,source_id,owner_id,updated_at DESC);
CREATE INDEX coach_answer_source ON evidence_chain(owner_id,case_id,trim(answer_excerpt));
CREATE INDEX coach_evidence_scope ON evidence_chain(owner_id,case_id,memory_status,created_at DESC);
CREATE INDEX coach_task_scope ON training_task(case_id,status,updated_at DESC);
CREATE INDEX coach_session_scope ON interview_session(case_id,status,updated_at DESC);

-- No second copy of conversation history. An answer and its candidate commit together.
-- The stable source id doubles as a rejection marker on reprocessing.
CREATE TRIGGER coach_observe AFTER INSERT ON evidence_chain
WHEN NEW.memory_status='active' AND NEW.case_id<>'' AND NEW.source_kind IN ('interview','training')
 AND length(trim(NEW.answer_excerpt))>0 AND EXISTS (
 SELECT 1 FROM coach_settings c JOIN preparation_case p ON p.id=NEW.case_id
 WHERE c.owner_id=NEW.owner_id AND c.enabled=1 AND p.owner_id=NEW.owner_id AND p.deleted_at IS NULL)
BEGIN
 INSERT INTO memory_item(id,owner_id,layer,kind,content,summary,source_kind,source_id,
   evidence_ids_json,evidence_count,confidence,status,user_confirmed,created_at,updated_at)
 SELECT 'answer:'||NEW.id,NEW.owner_id,'episodic','answer',NEW.answer_excerpt,'','evidence',NEW.id,
   json_array(NEW.id),1,0.0,'candidate',0,NEW.created_at,NEW.created_at
 WHERE NOT EXISTS (
   SELECT 1 FROM evidence_chain old WHERE old.case_id=NEW.case_id AND old.owner_id=NEW.owner_id
     AND old.id<>NEW.id AND trim(old.answer_excerpt)=trim(NEW.answer_excerpt))
 ON CONFLICT(id) DO NOTHING;
END;

-- Invalidate derived work without altering submitted answers, scores or original reports.
CREATE TRIGGER coach_skip_practice AFTER UPDATE OF status ON training_task
WHEN NEW.status IN ('skipped','aborted')
BEGIN
 UPDATE coach_practice SET valid=0 WHERE task_id=NEW.id AND valid=1;
END;
CREATE TRIGGER coach_retire AFTER UPDATE OF valid ON coach_practice
WHEN OLD.valid=1 AND NEW.valid=0
BEGIN
 UPDATE training_task SET status='skipped' WHERE id=NEW.task_id AND status IN ('pending','active');
 UPDATE coach_practice SET quote='' WHERE task_id=NEW.task_id;
END;

-- Keep the declined source as a tombstone and retire all dependent transfers.
-- UNION also terminates on malformed cycles in an imported graph.
CREATE VIEW coach_dependencies AS
 WITH RECURSIVE origins(evidence_id,task_id) AS (
   SELECT evidence_id,task_id FROM coach_practice WHERE evidence_id IS NOT NULL AND valid=1
   UNION
   SELECT e.id,p.task_id FROM coach_practice p JOIN training_task t ON t.id=p.task_id JOIN evidence_chain e ON e.task_id=t.parent_task_id
    WHERE p.valid=1 AND e.source_kind='training'
   UNION
   SELECT origins.evidence_id,t.id FROM origins JOIN training_task t ON t.parent_task_id=origins.task_id
    JOIN coach_practice p ON p.task_id=t.id WHERE p.valid=1
 )
 SELECT * FROM origins;

CREATE TRIGGER coach_memory_revision AFTER UPDATE OF status,content ON memory_item
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=NEW.owner_id;
 UPDATE recommendation SET status='deleted',updated_at=NEW.updated_at WHERE owner_id=NEW.owner_id
 AND EXISTS (SELECT 1 FROM json_each(recommendation.evidence_ids_json) r
 JOIN json_each(NEW.evidence_ids_json) m ON r.value=m.value);
 UPDATE coach_practice SET valid=0 WHERE valid=1
 AND (NEW.content<>OLD.content OR NEW.status IN ('expired','deleted','disputed'))
 AND task_id IN (SELECT task_id FROM coach_dependencies WHERE evidence_id IN
   (SELECT value FROM json_each(NEW.evidence_ids_json)));
END;
CREATE TRIGGER coach_evidence_revision AFTER UPDATE OF memory_status,user_note ON evidence_chain
WHEN OLD.memory_status IS NOT NEW.memory_status OR OLD.user_note IS NOT NEW.user_note
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=NEW.owner_id;
 UPDATE coach_practice SET valid=0 WHERE task_id IN
   (SELECT task_id FROM coach_dependencies WHERE evidence_id=NEW.id);
 UPDATE recommendation SET status='deleted' WHERE owner_id=NEW.owner_id
 AND NEW.id IN (SELECT value FROM json_each(recommendation.evidence_ids_json));
END;
CREATE TRIGGER coach_report_revision AFTER UPDATE OF revision,deleted_at ON report_document
WHEN OLD.revision IS NOT NEW.revision OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='report' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_report_removed BEFORE DELETE ON report_document
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='report' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_debrief_revision AFTER UPDATE OF summary,detail_json,role,company ON failure_debrief
WHEN OLD.summary IS NOT NEW.summary OR OLD.detail_json IS NOT NEW.detail_json OR OLD.role IS NOT NEW.role OR OLD.company IS NOT NEW.company
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='debrief' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_debrief_removed BEFORE DELETE ON failure_debrief
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='debrief' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_outcome_revision AFTER UPDATE OF summary,detail_json,role,company,deleted_at ON interview_outcome
WHEN OLD.summary IS NOT NEW.summary OR OLD.detail_json IS NOT NEW.detail_json OR OLD.role IS NOT NEW.role OR OLD.company IS NOT NEW.company OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='outcome' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_outcome_removed BEFORE DELETE ON interview_outcome
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
 UPDATE coach_practice SET valid=0 WHERE source_kind='outcome' AND source_id=OLD.id;
END;
CREATE TRIGGER coach_reset_grants AFTER UPDATE OF value ON app_config
WHEN NEW.key LIKE 'ai.provider.%' AND NEW.value<>OLD.value
BEGIN
 DELETE FROM provider_grant WHERE 'ai.provider.'||provider_id=NEW.key;
END;

-- A resume citation is the user-selected sentence and the exact version it came from.
CREATE TABLE coach_citation (
  memory_id TEXT PRIMARY KEY REFERENCES memory_item(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL REFERENCES preparation_case(id) ON DELETE CASCADE,
  resume_id TEXT NOT NULL REFERENCES resume(id) ON DELETE CASCADE,
  resume_version TEXT NOT NULL,
  quote TEXT NOT NULL
);
CREATE TRIGGER coach_forget_citation AFTER UPDATE OF deleted_at ON memory_item WHEN NEW.deleted_at IS NOT NULL
BEGIN
 DELETE FROM coach_citation WHERE memory_id=NEW.id;
END;
CREATE TRIGGER coach_resume_revision AFTER UPDATE OF content,deleted_at ON resume
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=NEW.owner_id;
 UPDATE memory_item SET status='expired',user_confirmed=0 WHERE id IN
  (SELECT memory_id FROM coach_citation WHERE resume_id=NEW.id) AND deleted_at IS NULL;
END;
CREATE TRIGGER coach_memory_insert AFTER INSERT ON memory_item
BEGIN
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=NEW.owner_id;
END;
CREATE TRIGGER coach_delete_evidence BEFORE DELETE ON evidence_chain
BEGIN
 UPDATE coach_practice SET valid=0 WHERE task_id IN
   (SELECT task_id FROM coach_dependencies WHERE evidence_id=OLD.id);
 UPDATE coach_settings SET revision=revision+1 WHERE owner_id=OLD.owner_id;
END;
-- A crash either leaves the draft intact or commits the answer and consumes
-- exactly its draft. Never clear unrelated edits or a concurrent new draft.
CREATE TRIGGER consume_interview_draft AFTER UPDATE OF answer ON interview_round
WHEN NEW.answer<>''
BEGIN
  DELETE FROM draft WHERE kind='interview' AND entity_id=NEW.id
    AND owner_id=(SELECT owner_id FROM interview_session WHERE id=NEW.session_id)
    AND trim(json_extract(content_json,'$.answer'))=trim(NEW.answer);
END;
CREATE TRIGGER consume_training_draft AFTER UPDATE OF status ON training_task
WHEN NEW.status='completed' AND NEW.answer_text<>''
BEGIN
  DELETE FROM draft WHERE kind='training' AND entity_id=NEW.id
    AND owner_id=NEW.owner_id AND trim(json_extract(content_json,'$.answer'))=trim(NEW.answer_text);
END;
