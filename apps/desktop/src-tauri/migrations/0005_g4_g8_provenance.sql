-- G4–G8 报告与生成依据：面试/训练来源、训练答案、自动训练生成依据。
-- 只做前向兼容新增；不修改既有列语义。

ALTER TABLE interview_session ADD COLUMN provider_id TEXT NOT NULL DEFAULT '';
ALTER TABLE interview_session ADD COLUMN model_id TEXT NOT NULL DEFAULT '';
ALTER TABLE interview_session ADD COLUMN question_prompt_version TEXT NOT NULL DEFAULT '';
ALTER TABLE interview_session ADD COLUMN evaluation_prompt_version TEXT NOT NULL DEFAULT '';

ALTER TABLE interview_round ADD COLUMN provider_id TEXT NOT NULL DEFAULT '';
ALTER TABLE interview_round ADD COLUMN model_id TEXT NOT NULL DEFAULT '';
ALTER TABLE interview_round ADD COLUMN prompt_version TEXT NOT NULL DEFAULT '';

ALTER TABLE training_task ADD COLUMN answer_text TEXT NOT NULL DEFAULT '';

CREATE TABLE training_generation (
  task_id     TEXT PRIMARY KEY REFERENCES training_task(id) ON DELETE CASCADE,
  owner_id    TEXT NOT NULL REFERENCES local_owner(id) ON DELETE CASCADE,
  skill_key   TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  basis_json  TEXT NOT NULL CHECK (json_valid(basis_json)),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_training_generation_owner ON training_generation(owner_id, created_at);
CREATE INDEX idx_training_generation_skill ON training_generation(owner_id, skill_key, source_id);