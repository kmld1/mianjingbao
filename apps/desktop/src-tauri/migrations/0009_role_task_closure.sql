-- F29 岗位任务闭合：内置题库一次性种子、软删除、专用评估留痕与训练任务关联。

ALTER TABLE role_task ADD COLUMN deleted_at TEXT;
ALTER TABLE role_task ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_role_task_owner_deleted ON role_task(owner_id, deleted_at);
CREATE INDEX idx_role_task_owner_builtin ON role_task(owner_id, builtin, role_key);

-- 一次性种子标记：每个资料库只初始化一次；用户删除后不再自动恢复。
CREATE TABLE role_task_seed_state (
  owner_id  TEXT PRIMARY KEY REFERENCES local_owner(id) ON DELETE CASCADE,
  seeded_at TEXT NOT NULL
);

-- 训练任务与岗位任务来源一一对应；通用训练评分不得处理岗位任务。
ALTER TABLE training_task ADD COLUMN role_task_id TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_training_owner_role_task ON training_task(owner_id, role_task_id);

-- 岗位任务专用评估溯源：Rubric、模型、Prompt、请求号与答案指纹。
ALTER TABLE role_task_result ADD COLUMN training_task_id TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN role_key TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN rubric_key TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN rubric_version TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN provider_id TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN model_id TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN prompt_version TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN prompt_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN request_id TEXT NOT NULL DEFAULT '';
ALTER TABLE role_task_result ADD COLUMN attempt_fingerprint TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX idx_role_task_result_request
  ON role_task_result(owner_id, request_id) WHERE request_id <> '';
CREATE INDEX idx_role_task_result_task
  ON role_task_result(owner_id, role_task_id, created_at DESC);