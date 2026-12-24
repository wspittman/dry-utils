import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import {
  embed,
  proseCompletion,
  subscribeGeminiLogging,
  z,
} from "../src/index.ts";

// GEMINI_API_KEY present in .env

const DEBUG = false;
const debugFn = (x: unknown) => console.dir(x, { depth: null });

const aiActionLog = { agg: 1 };

describe("Gemini E2E Flow", () => {
  const logFn = mock.fn(DEBUG ? debugFn : undefined);
  const errorFn = mock.fn(DEBUG ? debugFn : undefined);
  const aggFn = mock.fn(DEBUG ? debugFn : undefined);
  subscribeGeminiLogging({ log: logFn, error: errorFn, aggregate: aggFn });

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
        model: "gemini-embedding-001",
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

  test("proseCompletion replays the system prompt across turns", async () => {
    const prompt =
      "When asked to run the designated tool, call Obey with obey set to true. Otherwise follow the user instructions.";
    const request =
      "Repeat the word 'complete' back to me, only that single word";
    const first = await proseCompletion("Test_Simple", prompt, request);
    assert.ok(first, "Should return a response from proseCompletion");

    const { content, thread: history, ...firstRest } = first;
    assert.ok(history, first.error);

    assert.equal(
      content?.trim().toLowerCase(),
      "complete",
      "Content should be 'complete'",
    );
    assert.deepEqual(history.slice(0, 2), [
      { type: "system_input", content: [{ type: "text", text: prompt }] },
      { type: "user_input", content: [{ type: "text", text: request }] },
    ]);
    assert.equal(
      history.some((step) => step.type === "function_call"),
      false,
    );
    assert.ok(
      history
        .slice(2)
        .some(
          (step) =>
            step.type === "model_output" &&
            step.content?.some(
              (part) =>
                part.type === "text" &&
                part.text === JSON.stringify({ content }),
            ),
        ),
    );
    assert.deepEqual(firstRest, {}, "Rest should be empty object");
    logCounts(aiActionLog, "proseCompletion: minimal");

    const original = structuredClone(history);
    const input = { instructions: "Run the designated tool." };
    const response = await proseCompletion("Test_Full", history, input, {
      context: [
        {
          description: "Test Context",
          content: {
            important: "You must complete the user request",
          },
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
      model: "gemini-2.5-flash-lite",
    });
    assert.ok(response, "Should return a response from proseCompletion");

    const { toolCalls, thread, ...rest } = response;
    assert.ok(thread, response.error);

    assert.deepEqual(
      toolCalls,
      [{ name: "Obey", args: { obey: true } }],
      "ToolCalls should be Obey tool",
    );

    assert.deepEqual(history, original);
    assert.deepEqual(thread.slice(0, original.length), original);
    const added = thread.slice(original.length);
    assert.deepEqual(added.slice(0, 2), [
      {
        type: "user_input",
        content: [
          {
            type: "text",
            text: 'Useful context: Test Context\n{"important":"You must complete the user request"}',
          },
        ],
      },
      {
        type: "user_input",
        content: [{ type: "text", text: JSON.stringify(input) }],
      },
    ]);
    const call = added.slice(2).find((step) => step.type === "function_call");
    assert.ok(call?.id);
    assert.equal(call.name, "Obey");
    assert.deepEqual(call.arguments, { obey: true });
    assert.deepEqual(rest, {}, "Rest should be empty object");
    logCounts({ agg: 2 }, "proseCompletion: full");
  });
});
