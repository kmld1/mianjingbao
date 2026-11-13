import assert from "node:assert/strict";
import { test } from "vitest";
import { validateOrchestrateInput } from "./orchestrate-input";

test("rejects an empty request body", () => {
  assert.deepEqual(validateOrchestrateInput(undefined), {
    error: "missing_fields",
    message: "缺少必要输入，请补充任务内容后再试。",
  });
});

test("rejects an empty object", () => {
  assert.deepEqual(validateOrchestrateInput({}), {
    error: "missing_fields",
    message: "缺少必要输入，请补充任务内容后再试。",
  });
});

test("rejects an empty messages array without other input", () => {
  assert.deepEqual(validateOrchestrateInput({ messages: [] }), {
    error: "missing_fields",
    message: "缺少必要输入，请补充任务内容后再试。",
  });
});

test("rejects a request without a core field", () => {
  assert.deepEqual(validateOrchestrateInput({ foo: "bar" }), {
    error: "missing_fields",
    message: "缺少必要输入，请补充任务内容后再试。",
  });
});

test("rejects a non-array messages field", () => {
  assert.deepEqual(validateOrchestrateInput({ messages: "hello" }), {
    error: "validation_error",
    message: "messages 必须是数组。",
  });
});

test("rejects a total input over the orchestrate limit", () => {
  assert.deepEqual(validateOrchestrateInput({ task: "a".repeat(8_001) }), {
    error: "input_too_long",
    message: "输入内容过长，请精简后再试。",
    limit: 8_000,
  });
});

test("accepts supported text input", () => {
  assert.equal(validateOrchestrateInput({
    task: "帮我基于这份简历和JD生成训练计划",
    resumeText: "3年前端开发经验",
    jobDescription: "招聘前端工程师",
  }), null);
});

test("accepts messages with non-empty content", () => {
  assert.equal(validateOrchestrateInput({
    messages: [{ role: "user", content: "请给出下一步建议" }],
    context: "当前 case 是前端工程师岗位",
  }), null);
});
