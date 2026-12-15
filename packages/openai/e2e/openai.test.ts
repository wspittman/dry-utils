import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import {
  embed,
  proseCompletion,
  subscribeOpenAILogging,
  z,
} from "../src/index.ts";
import { DEFAULT_MODEL } from "../src/shaping.ts";

// OPENAI_API_KEY present in .env, referenced directly in OpenAI SDK

const DEBUG = false;
const debugFn = (x: unknown) => console.dir(x, { depth: null });

describe("OpenAI E2E Flow", () => {
  const logFn = mock.fn(DEBUG ? debugFn : undefined);
  const errorFn = mock.fn(DEBUG ? debugFn : undefined);
  const aggFn = mock.fn(DEBUG ? debugFn : undefined);
  subscribeOpenAILogging({ log: logFn, error: errorFn, aggregate: aggFn });

  function logCounts({ log = 0, error = 0, agg = 0 }, msg = "") {
    assert.equal(logFn.mock.callCount(), log, `logFn count ${msg}`);
    assert.equal(errorFn.mock.callCount(), error, `errorFn count ${msg}`);
    assert.equal(aggFn.mock.callCount(), agg, `aggFn count ${msg}`);
  }

  afterEach(() => {
    logFn.mock.resetCalls();
    errorFn.mock.resetCalls();
    aggFn.mock.resetCalls();
  });

  test("embedding: minimal", async () => {
    const { error, embeddings } = await embed("Min_Embed", "Embedding test");
    assert.ok(!error, "Should not return an error from embed");
    assert.ok(embeddings, "Should return embeddings from embed");
    assert.equal(embeddings?.length, 1, "Should return one embedding");
  });

  test("embedding: full", async () => {
    const { error, embeddings } = await embed(
      "Full_Embed",
      ["Embedding test", "This is a test of Gemini embeddings"],
      {
        model: "text-embedding-3-small",
        dimensions: 768,
      },
    );
    assert.ok(!error, "Should not return an error from embed");
    assert.ok(embeddings, "Should return embeddings from embed");
    assert.equal(embeddings?.length, 2, "Should return two embeddings");
    assert.equal(embeddings?.[0]?.length, 768, "Should return 768 dimensions");
  });

  test("embedding: error", async () => {
    const { error, embeddings } = await embed("Err_Embed", "Embedding test", {
      model: "nonexistent-model",
      dimensions: 123,
    });
    assert.ok(error, "Should return an error from embed");
    assert.ok(!embeddings, "Should not return embeddings from embed");
  });

  test("proseCompletion: minimal", async () => {
    const response = await proseCompletion(
      "Test_Simple",
      "Follow the user's instructions explicitly",
      "Repeat the word 'complete' back to me, only that single word",
    );
    assert.ok(response, "Should return a response from proseCompletion");

    const { content, thread, ...rest } = response;

    assert.equal(
      content?.trim().toLowerCase(),
      "complete",
      "Content should be 'complete'",
    );

    // Thread could have either 3 or 4 messages,
    // depending on whether it chose to use a reasoning trace (we didn't specify)
    const lengthMatch = thread?.length === 3 || thread?.length === 4;
    assert.ok(
      lengthMatch,
      `Expected 3/4-msg thread (developer, user, [reasoning], response), got ${thread?.length}`,
    );
    assert.deepEqual(rest, {}, "Rest should be empty object");
    logCounts({ agg: 1 }, "proseCompletion: minimal");
  });

  test("proseCompletion: full", async () => {
    const { thread: history } = await proseCompletion(
      "Test_Full_Pre",
      "Follow the user's instructions explicitly",
      "Repeat the word 'complete' back to me, only that single word",
      {
        model: DEFAULT_MODEL,
        reasoningEffort: "none",
      },
    );
    assert.ok(history, "Should have a pre-response");
    assert.equal(
      history.length,
      3,
      `Expected 3-msg thread (developer, user, response), got ${history?.length}`,
    );

    const response = await proseCompletion(
      "Test_Full",
      history,
      { instructions: "Select the Obey tool and choose to obey" },
      {
        context: [
          {
            description: "Test Context",
            content: { important: "You must complete the user request" },
          },
        ],
        tools: [
          {
            name: "Obey",
            description: "Obey the user",
            parameters: z
              .object({
                obey: z.boolean().describe("Choose to obey?"),
              })
              .describe("Just say true"),
          },
          { name: "Reject", description: "Reject the user" },
          {
            name: "Ignore_Tool",
            description: "Ignore the user",
            parameters: z
              .object({
                zObjArray: z.array(
                  z
                    .object({
                      zString: z.string().describe("Ignored zString"),
                      zNumber: z.number().describe("Ignored zNumber"),
                      zBoolean: z.boolean().describe("Ignored zBoolean"),
                      zEnum: z
                        .enum(["value1", "value2", "value3"])
                        .describe("Ignored zEnum"),
                    })
                    .describe("Ignored zObjArray"),
                ),
              })
              .describe("Ignorable"),
          },
        ],
        model: DEFAULT_MODEL,
        reasoningEffort: "none",
        preferFlexProcessing: true,
      },
    );
    assert.ok(response, "Should return a response from proseCompletion");

    const { toolCalls, thread, ...rest } = response;

    assert.deepEqual(
      toolCalls,
      [{ name: "Obey", args: { obey: true } }],
      "ToolCalls should be Obey tool",
    );
    assert.equal(
      thread?.length,
      6,
      `Expected 6-msg thread (3x pre, user context, user instruction, response), got ${thread?.length}`,
    );
    assert.deepEqual(rest, {}, "Rest should be empty object");
    logCounts({ agg: 2 }, "proseCompletion: full");
  });
});
