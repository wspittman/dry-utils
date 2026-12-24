import assert from "node:assert/strict";
import { suite, test } from "node:test";
import { completionToResponse } from "../src/shaping.ts";
import { proseSchema } from "../src/zodUtils.ts";
import { ResponseTemplates } from "./generateResponse.ts";

suite("completionToResponse", () => {
  test("Keeps real calls pending when the response tool is also present", () => {
    const response = ResponseTemplates["default"]!;
    const tool = ResponseTemplates["toolCall"]!;
    const result = completionToResponse(
      { ...response, steps: [...response.steps, ...tool.steps] },
      [],
      proseSchema,
    );
    assert.deepEqual(result.toolCalls, [
      { name: "my_tool", args: { content: "tool call content" } },
    ]);
    assert.equal(result.content, undefined);
    assert.deepEqual(result.thread, [
      {
        type: "model_output",
        content: [{ type: "text", text: '{"content":"complete"}' }],
      },
      ...tool.steps,
    ]);
  });
});
