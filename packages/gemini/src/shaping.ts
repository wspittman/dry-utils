import type {
  EmbedContentResponse,
  Interactions,
  GoogleGenAIInteraction,
} from "@google/genai";
import type { ZodType } from "zod";
import type {
  Bag,
  CompletionResponse,
  Context,
  EmbeddingResponse,
  Tool,
} from "./types.ts";
import { toJSONSchema } from "./zodUtils.ts";

export function toolToGeminiTool({
  name,
  description,
  parameters,
}: Tool): Interactions.Function {
  return {
    type: "function",
    name,
    description,
    parameters: parameters ? (toJSONSchema(parameters) as Bag) : undefined,
  };
}

/** Append context and the current input without modifying earlier turns. */
export function createMessages(
  thread: Interactions.Step[],
  input: string,
  context: Context[],
): Interactions.Step[] {
  const userInput = (text: string): Interactions.UserInputStep => ({
    type: "user_input",
    content: [{ type: "text", text }],
  });
  return [
    ...thread,
    ...context.map(({ description, content }) =>
      userInput(
        "Useful context: " + description + "\n" + JSON.stringify(content),
      ),
    ),
    userInput(input),
  ];
}

/** Keep native steps while resolving the wrapper's response tool locally. */
export function completionToResponse<T>(
  completion: GoogleGenAIInteraction,
  thread: Interactions.Step[],
  schema: ZodType<T>,
): CompletionResponse<T> {
  const { status, errors, steps } = completion;
  if (status !== "completed" && status !== "requires_action") {
    const message = errors?.[0]?.message;
    return { error: "Interaction " + status + (message ? ": " + message : "") };
  }
  const calls = steps.filter((step) => step.type === "function_call");
  const first = calls[0];
  if (!first) return { error: "No function call in response" };
  if (calls.some((call) => !call.name))
    return { error: "Function call returned, but name is empty" };
  const nextThread = [
    ...thread,
    ...steps.map((step): Interactions.Step =>
      step.type === "function_call" && step.name === "response"
        ? {
            type: "model_output",
            content: [{ type: "text", text: JSON.stringify(step.arguments) }],
          }
        : step,
    ),
  ];
  const tools = calls.filter((call) => call.name !== "response");
  if (!tools.length)
    return { content: schema.parse(first.arguments), thread: nextThread };
  return {
    toolCalls: tools.map(({ name, arguments: args }) => ({ name, args })),
    thread: nextThread,
  };
}

export function embeddingToResponse({
  embeddings,
}: EmbedContentResponse): EmbeddingResponse {
  if (!embeddings || embeddings.length === 0) {
    return { error: "Gemini Embedding Empty Response" };
  }

  return { embeddings: embeddings?.map((entry) => entry.values ?? []) };
}
