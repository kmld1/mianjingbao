-- MJB-NEXT G2 全文检索（SQLx migration 0002）
-- Tokenizer：trigram（SQLite >= 3.34），对中文子串检索友好。
-- search 服务对少于 3 字符的查询使用参数化 LIKE 回退，不拼接 SQL。
-- 触发器随基表写入/更新/软删除同步；查询端仍按 deleted_at/status 过滤。

CREATE VIRTUAL TABLE resume_fts USING fts5(
  resume_id UNINDEXED,
  title,
  content,
  tokenize = 'trigram'
);

CREATE TRIGGER resume_fts_ai AFTER INSERT ON resume BEGIN
  INSERT INTO resume_fts(resume_id, title, content)
  SELECT new.id, new.title, new.content WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER resume_fts_au AFTER UPDATE ON resume BEGIN
  DELETE FROM resume_fts WHERE resume_id = old.id;
  INSERT INTO resume_fts(resume_id, title, content)
  SELECT new.id, new.title, new.content WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER resume_fts_ad AFTER DELETE ON resume BEGIN
  DELETE FROM resume_fts WHERE resume_id = old.id;
END;

CREATE VIRTUAL TABLE jd_fts USING fts5(
  jd_id UNINDEXED,
  company,
  position,
  content,
  tokenize = 'trigram'
);

CREATE TRIGGER jd_fts_ai AFTER INSERT ON job_description BEGIN
  INSERT INTO jd_fts(jd_id, company, position, content)
  SELECT new.id, new.company, new.position, new.content WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER jd_fts_au AFTER UPDATE ON job_description BEGIN
  DELETE FROM jd_fts WHERE jd_id = old.id;
  INSERT INTO jd_fts(jd_id, company, position, content)
  SELECT new.id, new.company, new.position, new.content WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER jd_fts_ad AFTER DELETE ON job_description BEGIN
  DELETE FROM jd_fts WHERE jd_id = old.id;
END;

CREATE VIRTUAL TABLE analysis_fts USING fts5(
  analysis_id UNINDEXED,
  summary,
  transcript,
  per_question_json,
  tokenize = 'trigram'
);

CREATE TRIGGER analysis_fts_ai AFTER INSERT ON analysis BEGIN
  INSERT INTO analysis_fts(analysis_id, summary, transcript, per_question_json)
  SELECT new.id, new.summary, new.transcript, new.per_question_json
  WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER analysis_fts_au AFTER UPDATE ON analysis BEGIN
  DELETE FROM analysis_fts WHERE analysis_id = old.id;
  INSERT INTO analysis_fts(analysis_id, summary, transcript, per_question_json)
  SELECT new.id, new.summary, new.transcript, new.per_question_json
  WHERE new.deleted_at IS NULL;
END;

CREATE TRIGGER analysis_fts_ad AFTER DELETE ON analysis BEGIN
  DELETE FROM analysis_fts WHERE analysis_id = old.id;
END;

CREATE VIRTUAL TABLE report_fts USING fts5(
  document_id UNINDEXED,
  title,
  markdown,
  tokenize = 'trigram'
);

CREATE TRIGGER report_fts_ai AFTER INSERT ON report_document BEGIN
  INSERT INTO report_fts(document_id, title, markdown)
  SELECT new.id, new.title, new.markdown
  WHERE new.status = 'active' AND new.deleted_at IS NULL;
END;

CREATE TRIGGER report_fts_au AFTER UPDATE ON report_document BEGIN
  DELETE FROM report_fts WHERE document_id = old.id;
  INSERT INTO report_fts(document_id, title, markdown)
  SELECT new.id, new.title, new.markdown
  WHERE new.status = 'active' AND new.deleted_at IS NULL;
END;

CREATE TRIGGER report_fts_ad AFTER DELETE ON report_document BEGIN
  DELETE FROM report_fts WHERE document_id = old.id;
END;

CREATE VIRTUAL TABLE evidence_fts USING fts5(
  evidence_id UNINDEXED,
  question_text,
  answer_excerpt,
  evidence,
  feedback,
  tokenize = 'trigram'
);

CREATE TRIGGER evidence_fts_ai AFTER INSERT ON evidence_chain BEGIN
  INSERT INTO evidence_fts(evidence_id, question_text, answer_excerpt, evidence, feedback)
  SELECT new.id, COALESCE(new.question_text, ''), COALESCE(new.answer_excerpt, ''),
         new.evidence, new.feedback
  WHERE new.memory_status <> 'deleted';
END;

CREATE TRIGGER evidence_fts_au AFTER UPDATE ON evidence_chain BEGIN
  DELETE FROM evidence_fts WHERE evidence_id = old.id;
  INSERT INTO evidence_fts(evidence_id, question_text, answer_excerpt, evidence, feedback)
  SELECT new.id, COALESCE(new.question_text, ''), COALESCE(new.answer_excerpt, ''),
         new.evidence, new.feedback
  WHERE new.memory_status <> 'deleted';
END;

CREATE TRIGGER evidence_fts_ad AFTER DELETE ON evidence_chain BEGIN
  DELETE FROM evidence_fts WHERE evidence_id = old.id;
END;

CREATE VIRTUAL TABLE memory_fts USING fts5(
  memory_id UNINDEXED,
  content,
  summary,
  tokenize = 'trigram'
);

CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory_item BEGIN
  INSERT INTO memory_fts(memory_id, content, summary)
  SELECT new.id, new.content, new.summary
  WHERE new.status IN ('candidate', 'confirmed') AND new.deleted_at IS NULL;
END;

CREATE TRIGGER memory_fts_au AFTER UPDATE ON memory_item BEGIN
  DELETE FROM memory_fts WHERE memory_id = old.id;
  INSERT INTO memory_fts(memory_id, content, summary)
  SELECT new.id, new.content, new.summary
  WHERE new.status IN ('candidate', 'confirmed') AND new.deleted_at IS NULL;
END;

CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory_item BEGIN
  DELETE FROM memory_fts WHERE memory_id = old.id;
END;

CREATE VIRTUAL TABLE history_fts USING fts5(
  history_id UNINDEXED,
  title,
  summary,
  detail_json,
  tokenize = 'trigram'
);

CREATE TRIGGER history_fts_ai AFTER INSERT ON history_record BEGIN
  INSERT INTO history_fts(history_id, title, summary, detail_json)
  VALUES (new.id, new.title, new.summary, new.detail_json);
END;

CREATE TRIGGER history_fts_au AFTER UPDATE ON history_record BEGIN
  DELETE FROM history_fts WHERE history_id = old.id;
  INSERT INTO history_fts(history_id, title, summary, detail_json)
  VALUES (new.id, new.title, new.summary, new.detail_json);
END;

CREATE TRIGGER history_fts_ad AFTER DELETE ON history_record BEGIN
  DELETE FROM history_fts WHERE history_id = old.id;
END;