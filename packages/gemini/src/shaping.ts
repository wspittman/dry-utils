import type {
  Content,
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

/** Replay local history without leaving synthetic response calls awaiting tool results. */
export function toInteractionSteps(messages: Content[]): Interactions.Step[] {
  const steps: Interactions.Step[] = [];
  const pending: { id: string; name: string }[] = [];
  for (const { role, parts } of messages) {
    for (const { text, functionCall, functionResponse } of parts ?? []) {
      if (functionCall && functionCall.name !== "response") {
        const id = functionCall.id ?? String(steps.length);
        const name = functionCall.name!;
        pending.push({ id, name });
        steps.push({
          type: "function_call",
          id,
          name,
          arguments: functionCall.args ?? {},
        });
      } else if (functionResponse) {
        const index = pending.findIndex((call) =>
          functionResponse.id != null
            ? call.id === functionResponse.id
            : call.name === functionResponse.name,
        );
        const id = functionResponse.id ?? pending[index]?.id;
        if (!id) throw new Error("Missing function call ID");
        if (index !== -1) pending.splice(index, 1);
        steps.push({
          type: "function_result",
          call_id: id,
          name: functionResponse.name,
          result: functionResponse.response ?? {},
        });
      } else if (text !== undefined || functionCall) {
        steps.push({
          type: role === "model" ? "model_output" : "user_input",
          content: [
            {
              type: "text",
              text: text ?? JSON.stringify(functionCall?.args ?? {}),
            },
          ],
        });
      }
    }
  }
  return steps;
}

export function createMessages(
  thread: Content[],
  input: string,
  context: Context[],
): Content[] {
  return [
    ...thread,
    ...context.map(({ description, content }) =>
      createContent(
        `Useful context: ${description}\n${JSON.stringify(content)}`,
      ),
    ),
    createContent(input),
  ];
}

export function createContent(text: string, role: string = "user"): Content {
  return {
    role,
    parts: [{ text }],
  };
}

export function completionToResponse<T>(
  completion: GoogleGenAIInteraction,
  thread: Content[],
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
  const functionCalls = calls.map(({ id, name, arguments: args }) => ({
    id,
    name,
    args,
  }));
  const nextThread = [
    ...thread,
    {
      role: "model",
      parts: functionCalls.map((functionCall) => ({ functionCall })),
    },
  ];
  if (first.name === "response")
    return { content: schema.parse(first.arguments), thread: nextThread };
  return {
    toolCalls: functionCalls.map(({ name, args }) => ({ name, args })),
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
