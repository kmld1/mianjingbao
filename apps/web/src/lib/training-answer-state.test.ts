import { afterEach, describe, expect, test, vi } from "vitest";
import {
  answerStateReducer,
  getTrainingScoreQuestion,
  INITIAL_ANSWER_STATE,
  submitTrainingScore,
  type AnswerState,
  type ScoreResult,
  type TrainingScoreRetry,
} from "./training-answer-state";

const SAMPLE_RESULT: ScoreResult = {
  score: 82,
  rubricBreakdown: { accuracy: 80, structure: 85, depth: 82, clarity: 81 },
  feedback: "整体不错",
  evidence: "回答摘要",
  nextAction: "补充量化结果",
  coachFeedback: null,
};

function stateWithAnswer(answer: string): AnswerState {
  return answerStateReducer(INITIAL_ANSWER_STATE, { type: "SET_ANSWER", answer });
}

describe("answer preservation (Release Gate)", () => {
  test("AI timeout（SCORE_ERROR）后 answer 保持不变", () => {
    const typed = stateWithAnswer("我在项目里负责了调度模块的设计与实现");
    const afterError = answerStateReducer(typed, { type: "SCORE_ERROR", error: "timeout" });
    expect(afterError.answer).toBe("我在项目里负责了调度模块的设计与实现");
    expect(afterError.error).toBe("timeout");
    expect(afterError.loading).toBe(false);
  });

  test("AI invalid output（SCORE_ERROR）后 answer 保持不变", () => {
    const typed = stateWithAnswer("STAR 回答：情境是在上家公司……");
    const afterError = answerStateReducer(typed, { type: "SCORE_ERROR", error: "AI_OUTPUT_INVALID" });
    expect(afterError.answer).toBe("STAR 回答：情境是在上家公司……");
  });

  test("重新评分（SCORE_START）后 answer 与上次结果均保留，可继续编辑", () => {
    const scored = answerStateReducer(stateWithAnswer("第一版回答"), {
      type: "SCORE_SUCCESS",
      result: SAMPLE_RESULT,
    });
    const rescoring = answerStateReducer(scored, { type: "SCORE_START" });
    expect(rescoring.answer).toBe("第一版回答");
    expect(rescoring.result).toEqual(SAMPLE_RESULT);

    const edited = answerStateReducer(rescoring, { type: "SET_ANSWER", answer: "修改后的最新回答" });
    const rescoreError = answerStateReducer(edited, { type: "SCORE_ERROR", error: "network" });
    expect(rescoreError.answer).toBe("修改后的最新回答");
    expect(rescoreError.result).toEqual(SAMPLE_RESULT);
  });

  test("SCORE_SUCCESS 保留 answer 供继续编辑", () => {
    const typed = stateWithAnswer("完整回答内容……");
    const scored = answerStateReducer(typed, { type: "SCORE_SUCCESS", result: SAMPLE_RESULT });
    expect(scored.answer).toBe("完整回答内容……");
    expect(scored.result?.score).toBe(82);
  });

  test("RESET 清空全部（仅显式重置时）", () => {
    const scored = answerStateReducer(stateWithAnswer("内容"), {
      type: "SCORE_SUCCESS",
      result: SAMPLE_RESULT,
    });
    expect(answerStateReducer(scored, { type: "RESET" })).toEqual(INITIAL_ANSWER_STATE);
  });
});

describe("training score requests", () => {
  const input = {
    taskId: "task-1",
    question: "Describe the result you delivered.",
    questionId: "task-template:project_deep_dive",
    userAnswer: "I reduced the queue delay by 30%.",
    rescore: true,
  };

  afterEach(() => vi.unstubAllGlobals());

  function successfulScore() {
    return Response.json({ success: true, data: SAMPLE_RESULT });
  }

  function requestKey(fetchScore: ReturnType<typeof vi.fn>, index: number) {
    return new Headers(fetchScore.mock.calls[index][1].headers).get("x-idempotency-key");
  }

  test("keeps one request key for an uncertain retry and starts a new scoring operation after success", async () => {
    const fetchScore = vi.fn()
      .mockRejectedValueOnce(new Error("connection interrupted"))
      .mockImplementation(async () => successfulScore());
    vi.stubGlobal("fetch", fetchScore);
    const retry = { current: null as TrainingScoreRetry | null };

    await expect(submitTrainingScore(retry, input)).rejects.toThrow("connection interrupted");
    await submitTrainingScore(retry, { ...input, userAnswer: ` ${input.userAnswer} ` });
    await submitTrainingScore(retry, input);

    expect(requestKey(fetchScore, 0)).toBeTruthy();
    expect(requestKey(fetchScore, 1)).toBe(requestKey(fetchScore, 0));
    expect(requestKey(fetchScore, 2)).not.toBe(requestKey(fetchScore, 1));
    expect(JSON.parse(fetchScore.mock.calls[1][1].body)).toEqual(input);
  });

  test.each([
    { userAnswer: "I reduced the queue delay by 40%." },
    { question: "What was your own contribution?" },
    { rescore: false },
  ])("does not reuse a request key when the submission changes (%j)", async (changed) => {
    const fetchScore = vi.fn().mockRejectedValue(new Error("connection interrupted"));
    vi.stubGlobal("fetch", fetchScore);
    const retry = { current: null as TrainingScoreRetry | null };

    await expect(submitTrainingScore(retry, input)).rejects.toThrow();
    await expect(submitTrainingScore(retry, { ...input, ...changed })).rejects.toThrow();

    expect(requestKey(fetchScore, 1)).not.toBe(requestKey(fetchScore, 0));
  });

  test.each([
    [400, { success: false }],
    [409, { success: false, error: "training_score_request_conflict" }],
    [502, { success: false, errorCode: "model_error" }],
  ])("drops the request key after a confirmed rejection (HTTP %i)", async (status, response) => {
    const fetchScore = vi.fn()
      .mockResolvedValueOnce(Response.json(response, { status }))
      .mockImplementation(async () => successfulScore());
    vi.stubGlobal("fetch", fetchScore);
    const retry = { current: null as TrainingScoreRetry | null };

    await submitTrainingScore(retry, input);
    await submitTrainingScore(retry, input);

    expect(requestKey(fetchScore, 1)).not.toBe(requestKey(fetchScore, 0));
  });

  test("retains the request key while a committed result is being cached", async () => {
    const fetchScore = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: false, error: "training_score_already_applied" }, { status: 409 }))
      .mockImplementation(async () => successfulScore());
    vi.stubGlobal("fetch", fetchScore);
    const retry = { current: null as TrainingScoreRetry | null };

    await submitTrainingScore(retry, input);
    await submitTrainingScore(retry, input);

    expect(requestKey(fetchScore, 1)).toBe(requestKey(fetchScore, 0));
  });

  test("uses one built-in question identity across translations and no identity for fallback questions", () => {
    expect(getTrainingScoreQuestion("project_deep_dive", "Task title", () => "Describe your role.")).toEqual({
      question: "Describe your role.",
      questionId: "task-template:project_deep_dive",
    });
    expect(getTrainingScoreQuestion("project_deep_dive", "任务标题", () => "描述你的职责。")).toEqual({
      question: "描述你的职责。",
      questionId: "task-template:project_deep_dive",
    });
    expect(getTrainingScoreQuestion("custom", "Custom exercise", () => "Unused")).toEqual({ question: "Custom exercise" });
  });
});
