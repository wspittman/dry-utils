import type { Interactions } from "@google/genai";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { beforeEach, describe, mock, test } from "node:test";
import type { CompletionResponse, EmbeddingResponse } from "../src/types.ts";
import {
  ParamTemplates,
  validateAPIParams,
  type CompletionParams,
} from "./completionParams.ts";
import {
  EmbedParamTemplates,
  validateEmbedAPIParams,
  type EmbedParams,
} from "./embedParams.ts";
import {
  EmbedErrorTemplates,
  EmbedRateLimitTemplate,
  EmbedResponseTemplates,
  EmbedThrownTemplates,
  validateEmbedError,
  validateEmbedResponse,
} from "./embedResponse.ts";
import {
  RateLimitTemplate,
  ResponseErrorTemplates,
  ResponseTemplates,
  ResponseThrownTemplates,
  validateAPIError,
  validateAPIResponse,
} from "./generateResponse.ts";

const require = createRequire(import.meta.url);
const timers =
  require("node:timers/promises") as typeof import("node:timers/promises");
const originalSetTimeout = timers.setTimeout;
timers.setTimeout = (async (_delay: number, value: unknown) =>
  value) as typeof timers.setTimeout;

test.after(() => {
  timers.setTimeout = originalSetTimeout;
});

const { embed, jsonCompletion, proseCompletion, subscribeGeminiLogging } =
  await import("../src/index.ts");

const { MockGeminiClient } = await import("./mockGeminiClient.ts");

const DEBUG = false;
const debugFn = (x: unknown) => console.dir(x, { depth: null });

function proseCall(
  params: CompletionParams,
): Promise<CompletionResponse<string>> {
  const { action, thread, input, context, tools, model, reasoningEffort } =
    params;

  return proseCompletion(action, thread, input, {
    context,
    tools,
    model,
    reasoningEffort,
  });
}

function jsonCall(
  params: CompletionParams,
): Promise<CompletionResponse<unknown>> {
  const {
    action,
    thread,
    input,
    schema,
    context,
    tools,
    model,
    reasoningEffort,
  } = params;

  return jsonCompletion(action, thread, input, schema, {
    context,
    tools,
    model,
    reasoningEffort,
  });
}

function embedCall(params: EmbedParams): Promise<EmbeddingResponse> {
  const { action, input, model, dimensions } = params;

  return embed(action, input, { model, dimensions });
}

describe("AI: Gemini", () => {
  const geminiMock = new MockGeminiClient();
  const logFn = mock.fn(DEBUG ? debugFn : undefined);
  const errFn = mock.fn(DEBUG ? debugFn : undefined);
  const aggFn = mock.fn(DEBUG ? debugFn : undefined);
  subscribeGeminiLogging({ log: logFn, error: errFn, aggregate: aggFn });

  const errLog = { error: 1, generate: 1 };
  const defaultLog = { agg: 1, generate: 1 };
  const errEmbedLog = { error: 1, embed: 1 };
  const defaultEmbedLog = { agg: 1, embed: 1 };

  function clearCounts() {
    logFn.mock.resetCalls();
    errFn.mock.resetCalls();
    aggFn.mock.resetCalls();
    geminiMock.resetCalls();
  }

  beforeEach(clearCounts);

  function callCounts({
    log = 0,
    error = 0,
    agg = 0,
    generate = 0,
    embed = 0,
  }) {
    assert.equal(logFn.mock.callCount(), log, "logFn count");
    assert.equal(errFn.mock.callCount(), error, "errFn count");
    assert.equal(aggFn.mock.callCount(), agg, "aggFn count");
    assert.equal(geminiMock.getCallCount(), generate, "generate count");
    assert.equal(geminiMock.getEmbedCallCount(), embed, "embed count");
  }

  function getLastAggregate() {
    return aggFn.mock.calls.at(-1)?.arguments[0] as {
      blob: Record<string, unknown>;
      dense: Record<string, unknown>;
    };
  }

  Object.entries(ParamTemplates).forEach(([name, params]) => {
    test(`Params: ${name}`, async () => {
      await jsonCall(params);

      callCounts(defaultLog);
      validateAPIParams(geminiMock.getLastCall(), params);
    });
  });

  Object.entries(ResponseThrownTemplates).forEach(
    ([name, [error, expected]]) => {
      test(`Response Thrown: ${name}`, async () => {
        geminiMock.mockErrorOnce(error);
        const result = await jsonCall(ParamTemplates["default"]!);

        callCounts(errLog);
        validateAPIError(result, expected);
      });
    },
  );

  Object.entries(ResponseErrorTemplates).forEach(
    ([name, [response, expected]]) => {
      test(`Response Error: ${name}`, async () => {
        geminiMock.mockResponseOnce(response);
        const result = await jsonCall(ParamTemplates["default"]!);

        callCounts(defaultLog);
        validateAPIError(result, expected);
      });
    },
  );

  Object.entries(ResponseTemplates).forEach(([name, response]) => {
    test(`Response: ${name}`, async () => {
      geminiMock.mockResponseOnce(response);
      const result = await jsonCall(ParamTemplates["default"]!);

      callCounts(defaultLog);
      validateAPIResponse(result, response);
    });
  });

  for (const call of [jsonCall, proseCall]) {
    test(
      call.name +
        " replays native media and structured replies without mutating history",
      async () => {
        const thread: Interactions.Step[] = [
          {
            type: "user_input",
            content: [
              { type: "text", text: "Look" },
              { type: "image", mime_type: "image/png", data: "YQ==" },
            ],
          },
          {
            type: "user_input",
            content: [
              {
                type: "video",
                uri: "gs://bucket/clip",
                mime_type: "video/mp4",
              },
            ],
          },
        ];
        const original = structuredClone(thread);
        const params = ParamTemplates["default"]!;
        const first = await call({ ...params, thread });
        assert.deepEqual(thread, original);
        const expected = [
          ...original,
          {
            type: "user_input",
            content: [{ type: "text", text: "user input" }],
          },
          {
            type: "model_output",
            content: [{ type: "text", text: '{"content":"complete"}' }],
          },
        ];
        assert.deepEqual(first.thread, expected);
        await call({ ...params, thread: first.thread!, input: "next" });
        assert.deepEqual(geminiMock.getLastCall().input, [
          ...expected,
          { type: "user_input", content: [{ type: "text", text: "next" }] },
        ]);
        assert.deepEqual(first.thread, expected);
      },
    );
  }

  test("Preserves system steps that also update tools", async () => {
    const thread: Interactions.Step[] = [
      {
        type: "system_input",
        content: [{ type: "text", text: "Update" }],
        removed_tools: [],
      },
    ];
    await jsonCall({ ...ParamTemplates["default"]!, thread });
    assert.equal(geminiMock.getLastCall().system_instruction, undefined);
    assert.deepEqual(geminiMock.getLastCall().input, [
      ...thread,
      { type: "user_input", content: [{ type: "text", text: "user input" }] },
    ]);
  });

  test("Replays parallel calls, thought signatures and explicit results in order", async () => {
    const params = ParamTemplates["default"]!;
    const steps: Interactions.Step[] = [
      { type: "function_call", id: "a", name: "lookup", arguments: { key: 1 } },
      { type: "thought", signature: "opaque" },
      { type: "function_call", id: "b", name: "lookup", arguments: { key: 2 } },
    ];
    geminiMock.mockResponseOnce({ ...ResponseTemplates["default"]!, steps });
    const { thread } = await jsonCall(params);
    assert.ok(thread);
    const results: Interactions.Step[] = ["b", "a"].map((call_id) => ({
      type: "function_result",
      call_id,
      name: "lookup",
      result: { value: call_id },
    }));
    await jsonCall({ ...params, thread: [...thread, ...results] });
    const input = {
      type: "user_input",
      content: [{ type: "text", text: "user input" }],
    };
    assert.equal(geminiMock.getLastCall().system_instruction, "system prompt");
    assert.deepEqual(geminiMock.getLastCall().input, [
      input,
      ...steps,
      ...results,
      input,
    ]);
  });

  test("Prose Completion", async () => {
    geminiMock.mockResponseOnce(ResponseTemplates["default"]!);
    const result = await proseCall(ParamTemplates["default"]!);

    callCounts(defaultLog);
    validateAPIResponse(result, ResponseTemplates["default"]!, "complete");
  });

  test("jsonCompletion preserves thread entries for empty thread", async () => {
    geminiMock.mockResponseOnce(ResponseTemplates["default"]!);
    const result = await jsonCall(ParamTemplates["threadArrayEmpty"]!);

    callCounts(defaultLog);
    assert.ok(result.thread, "thread should be defined");
    assert.deepEqual(
      result.thread.map((step) => step.type),
      ["user_input", "model_output"],
    );
  });

  test("Aggregate logs include completion model and context", async () => {
    await jsonCall(ParamTemplates["contextTwo"]!);

    callCounts(defaultLog);
    const aggregate = getLastAggregate();
    assert.equal(aggregate.blob["model"], "gemini-2.5-flash-lite");
    assert.deepEqual(aggregate.blob["context"], [
      { description: "desc1", content: { a: 1 } },
      { description: "desc2", content: { b: 2 } },
    ]);
    assert.equal(aggregate.dense["model"], "gemini-2.5-flash-lite");
    assert.equal(aggregate.dense["contextCount"], 2);
    assert.equal(aggregate.dense["tokens"], 750);
  });

  test("Response Rate Limit", async () => {
    const [error, expected] = RateLimitTemplate;
    geminiMock.mockMany([error, error, error, error]);
    const result = await jsonCall(ParamTemplates["default"]!);
    callCounts({ log: 3, error: 1, generate: 4 });
    validateAPIError(result, expected);
  });

  test("Response Rate Limit Transient", async () => {
    const [error, _, response] = RateLimitTemplate;
    geminiMock.mockMany([error, error, error, response]);
    const result = await jsonCall(ParamTemplates["default"]!);
    callCounts({ log: 3, agg: 1, generate: 4 });
    validateAPIResponse(result, response);
  });

  Object.entries(EmbedParamTemplates).forEach(([name, params]) => {
    test(`Embed Params: ${name}`, async () => {
      geminiMock.mockEmbedResponseOnce(EmbedResponseTemplates["default"]!);
      await embedCall(params);

      callCounts(defaultEmbedLog);
      validateEmbedAPIParams(geminiMock.getLastEmbedCall(), params);
    });
  });

  Object.entries(EmbedResponseTemplates).forEach(([name, response]) => {
    test(`Embed Response: ${name}`, async () => {
      geminiMock.mockEmbedResponseOnce(response);
      const result = await embedCall(EmbedParamTemplates["default"]!);

      callCounts(defaultEmbedLog);
      validateEmbedResponse(result, response);
    });
  });

  Object.entries(EmbedErrorTemplates).forEach(
    ([name, [response, expected]]) => {
      test(`Embed Response Error: ${name}`, async () => {
        geminiMock.mockEmbedResponseOnce(response);
        const result = await embedCall(EmbedParamTemplates["default"]!);
        callCounts(defaultEmbedLog);
        validateEmbedError(result, expected);
      });
    },
  );

  Object.entries(EmbedThrownTemplates).forEach(([name, [error, expected]]) => {
    test(`Embed Response Thrown: ${name}`, async () => {
      geminiMock.mockEmbedErrorOnce(error);
      const result = await embedCall(EmbedParamTemplates["default"]!);
      callCounts(errEmbedLog);
      validateEmbedError(result, expected);
    });
  });

  test("Embed Rate Limit", async () => {
    const [error, expected] = EmbedRateLimitTemplate;
    geminiMock.mockEmbedMany([error, error, error, error]);
    const result = await embedCall(EmbedParamTemplates["default"]!);
    callCounts({ log: 3, error: 1, embed: 4 });
    validateEmbedError(result, expected);
  });

  test("Embed Rate Limit Transient", async () => {
    const [error, _, response] = EmbedRateLimitTemplate;
    geminiMock.mockEmbedMany([error, error, error, response]);
    const result = await embedCall(EmbedParamTemplates["default"]!);
    callCounts({ log: 3, agg: 1, embed: 4 });
    validateEmbedResponse(result, response);
  });

  test("Aggregate logs include embedding model", async () => {
    geminiMock.mockEmbedResponseOnce(EmbedResponseTemplates["default"]!);
    await embedCall(EmbedParamTemplates["customModel"]!);

    callCounts(defaultEmbedLog);
    const aggregate = getLastAggregate();
    assert.equal(aggregate.blob["model"], "gemini-embedding-001-custom");
    assert.equal(aggregate.dense["model"], "gemini-embedding-001-custom");
  });
});
