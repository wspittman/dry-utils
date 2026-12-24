import type { GoogleGenAIInteraction, Interactions } from "@google/genai";
import assert from "node:assert/strict";
import type { CompletionResponse } from "../src/types.ts";
import { proseSchema } from "../src/zodUtils.ts";

type Completion = CompletionResponse<unknown>;

const usage = {
  total_input_tokens: 500,
  total_tool_use_tokens: 200,
  total_cached_tokens: 100,
  total_output_tokens: 250,
  total_thought_tokens: 50,
  total_tokens: 750,
};
const defaultResponse = createResponse("response", { content: "complete" });
export class ClientError extends Error {
  override name = "ClientError";
}
const createErr = (code: number) =>
  Object.assign(new ClientError("Interaction error"), { status: code });

export const ResponseThrownTemplates: Record<string, [ClientError, string]> = {
  error: [createErr(500), "Gemini Non-Backoff Error"],
};

export const ResponseErrorTemplates: Record<
  string,
  [GoogleGenAIInteraction, string]
> = {
  noCall: [
    { ...defaultResponse, steps: [], status: "completed" },
    "No function call in response",
  ],
  refusal: [
    { ...defaultResponse, status: "failed", errors: [{ message: "blocked" }] },
    "Interaction failed: blocked",
  ],
  emptyFunction: [
    createResponse("", {}),
    "Function call returned, but name is empty",
  ],
};
export const ResponseTemplates: Record<string, GoogleGenAIInteraction> = {
  default: defaultResponse,
  toolCall: createResponse("my_tool", { content: "tool call content" }),
};
export const RateLimitTemplate: [ClientError, string, GoogleGenAIInteraction] =
  [createErr(429), "Gemini Back Off Limit Exceeded", defaultResponse];

/**
 * Validate the error response from the API
 * @param actual The actual response from the API
 * @param expected The expected error message
 */
export function validateAPIError(actual: Completion, expected: string): void {
  assert.equal(actual.thread, undefined, "thread");
  assert.equal(actual.content, undefined, "content");
  assert.equal(actual.toolCalls, undefined, "toolCalls");
  assert.equal(actual.error, expected, "error");
}

/**
 * Validate the successful response from the API
 * @param actual The actual response from the API
 * @param used The parsed response that was used to generate the response
 * @param contentOverride An optional override for the expected content
 */
export function validateAPIResponse(
  actual: Completion,
  used: GoogleGenAIInteraction,
  contentOverride?: unknown,
): void {
  const expected = simpleCompletionResponse(used);

  assert.deepEqual(actual.thread, expected.thread, "thread");
  assert.deepEqual(
    actual.content,
    contentOverride ?? expected.content,
    "content",
  );
  assert.deepEqual(actual.toolCalls, expected.toolCalls, "toolCalls");
  assert.equal(actual.error, expected.error, "error");
}

function simpleCompletionResponse({
  steps,
}: GoogleGenAIInteraction): Completion {
  const {
    name,
    arguments: args,
    id,
  } = steps[0] as Interactions.FunctionCallStep;
  return {
    thread: [
      {
        type: "system_input",
        content: [{ type: "text", text: "system prompt" }],
      },
      { type: "user_input", content: [{ type: "text", text: "user input" }] },
      name === "response"
        ? {
            type: "model_output",
            content: [{ type: "text", text: JSON.stringify(args) }],
          }
        : { type: "function_call", id, name, arguments: args },
    ],
    content: name === "response" ? proseSchema.parse(args) : undefined,
    toolCalls: name === "response" ? undefined : [{ name, args }],
  };
}
function createResponse(
  name: string,
  args: Record<string, unknown>,
): GoogleGenAIInteraction {
  return {
    id: "interaction",
    status: "requires_action",
    usage,
    steps: [{ type: "function_call", id: "call", name, arguments: args }],
  };
}
