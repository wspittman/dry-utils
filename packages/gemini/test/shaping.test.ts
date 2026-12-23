import assert from "node:assert/strict";
import { suite, test } from "node:test";
import { toInteractionSteps } from "../src/shaping.ts";

suite("toInteractionSteps", () => {
  const calls = {
    role: "model",
    parts: [
      { functionCall: { name: "weather", id: "a", args: { city: "Seattle" } } },
      { functionCall: { name: "time", id: "t" } },
      { functionCall: { name: "weather", id: "b", args: { city: "London" } } },
    ],
  };

  function replay(ids: (string | undefined)[]) {
    return toInteractionSteps([
      calls,
      {
        role: "user",
        parts: ids.map((id) => ({ functionResponse: { name: "weather", id } })),
      },
    ])
      .filter((step) => step.type === "function_result")
      .map((step) => step.call_id);
  }

  test("Matches ID-less results in call order for the same name", () => {
    assert.deepEqual(replay([undefined, undefined]), ["a", "b"]);
  });

  test("Skips calls already answered by explicit ID", () => {
    assert.deepEqual(replay(["b", undefined]), ["b", "a"]);
    assert.deepEqual(replay(["a", undefined]), ["a", "b"]);
  });

  test("Rejects an extra ID-less result for an exhausted tool", () => {
    assert.throws(
      () => replay([undefined, undefined, undefined]),
      /Missing function call ID/,
    );
  });
});
