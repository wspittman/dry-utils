import {
  EmbedContentResponse,
  GoogleGenAI,
  type GoogleGenAIInteraction,
  type Interactions,
} from "@google/genai";
import { setTimeout } from "node:timers/promises";
import type { ZodType } from "zod";
import { diag } from "./diagnostics.ts";
import {
  completionToResponse,
  createMessages,
  embeddingToResponse,
  toolToGeminiTool,
} from "./shaping.ts";
import type {
  Bag,
  CompletionOptions,
  CompletionResponse,
  Context,
  EmbeddingOptions,
  EmbeddingResponse,
  ReasoningEffort,
  Tool,
} from "./types.ts";
import { proseSchema } from "./zodUtils.ts";

const MAX_RETRIES = 3;
const INITIAL_BACKOFF = 1000;
const DEFAULT_MODEL = "gemini-2.5-flash-lite";
const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";

// #region Completion

/**
 * Makes a Gemini prose completion request.
 * Includes automatic retries with exponential backoff for rate limiting.
 * @param action The name of the action for logging purposes.
 * @param thread An initial system prompt or native Interactions steps, including any media or tool results. Pass the returned thread to continue.
 * @param input The input for generating the completion
 * @param options Optional object containing context and tool definitions
 * @returns The prose or requested tools with updated history, or an error.
 */
export async function proseCompletion(
  action: string,
  thread: Interactions.Step[] | string,
  input: string | object,
  options?: CompletionOptions,
): Promise<CompletionResponse<string>> {
  const { content, ...rest } = await jsonCompletion(
    action,
    thread,
    input,
    proseSchema,
    options,
  );

  if (content) {
    return { ...rest, content: content["content"] ?? undefined };
  }

  return rest;
}

/**
 * Makes a Gemini json completion request.
 * Includes automatic retries with exponential backoff for rate limiting.
 * @param action The name of the action for logging purposes.
 * @param thread An initial system prompt or native Interactions steps, including any media or tool results. Pass the returned thread to continue.
 * @param input The input for generating the completion
 * @param schema The Zod schema for the completion response
 * @param options Optional object containing context and tool definitions
 * @returns The validated content or requested tools with updated history, or an error.
 */
export async function jsonCompletion<T extends object>(
  action: string,
  thread: Interactions.Step[] | string,
  input: string | object,
  schema: ZodType<T>,
  {
    context,
    tools,
    model = DEFAULT_MODEL,
    reasoningEffort,
  }: CompletionOptions = {},
): Promise<CompletionResponse<T>> {
  // Start thread from initial developer prompt
  if (typeof thread === "string") {
    thread = thread
      ? [{ type: "system_input", content: [{ type: "text", text: thread }] }]
      : [];
  }

  // Ensure input is a string
  if (typeof input !== "string") {
    input = JSON.stringify(input);
  }

  return await apiCompletion(
    model,
    action,
    thread,
    input,
    schema,
    context ?? [],
    tools ?? [],
    reasoningEffort,
  );
}

async function apiCompletion<T extends object>(
  model: string,
  action: string,
  thread: Interactions.Step[],
  input: string,
  schema: ZodType<T>,
  context: Context[],
  tools: Tool[],
  reasoningEffort?: ReasoningEffort,
): Promise<CompletionResponse<T>> {
  let attempt = 0;
  const newThread = createMessages(thread, input, context);
  // Only lift a plain opening instruction. Other system steps can change tools.
  const first = newThread[0];
  const prompt =
    first?.type === "system_input" &&
    !first.added_tools &&
    !first.removed_tools &&
    first.content?.length === 1
      ? first.content[0]
      : undefined;
  const instruction =
    prompt?.type === "text" && !prompt.annotations ? prompt.text : undefined;

  // Force a choice between the structured response and caller-provided tools.
  tools = [
    ...tools,
    {
      name: "response",
      description: "A standard response to the user query. Use as a default.",
      parameters: schema,
    },
  ];

  const body = {
    stream: false,
    model,
    store: false,
    input: instruction === undefined ? newThread : newThread.slice(1),
    system_instruction: instruction,
    tools: tools.map(toolToGeminiTool),
    generation_config: { tool_choice: "any", thinking_level: reasoningEffort },
  } satisfies Interactions.CreateModelInteractionParamsNonStreaming;
  while (true) {
    try {
      const start = Date.now();
      const completion = await getClient().interactions.create(body);
      const duration = Date.now() - start;

      const response = completionToResponse(completion, newThread, schema);
      logLLMAction(
        action,
        model,
        input,
        context,
        duration,
        completion,
        response,
      );
      return response;
    } catch (error) {
      const response = errorToResponse(error, attempt);
      if (response) return response;

      await backoff(action, attempt);
      attempt++;
    }
  }
}

// #endregion

// #region Embedding

/**
 * Generates embeddings for the provided text input.
 * Includes automatic retries with exponential backoff for rate limiting.
 * @param action The name of the action for logging purposes.
 * @param input The text or list of texts to embed.
 * @param options Optional object containing the model name and dimensionality.
 * @returns An object containing embedding vectors or an error.
 */
export async function embed(
  action: string,
  input: string | string[],
  { model = DEFAULT_EMBEDDING_MODEL, dimensions }: EmbeddingOptions = {},
): Promise<EmbeddingResponse> {
  const inputs = Array.isArray(input) ? input : [input];
  const body = {
    model,
    contents: inputs,
    config: dimensions ? { outputDimensionality: dimensions } : undefined,
  };

  let attempt = 0;

  while (true) {
    try {
      const start = Date.now();
      const embeddingResponse = await getClient().models.embedContent(body);
      const duration = Date.now() - start;

      const result = embeddingToResponse(embeddingResponse);
      logEmbedAction(
        action,
        model,
        inputs,
        duration,
        embeddingResponse,
        result,
      );
      return result;
    } catch (error) {
      const response = errorToResponse(error, attempt);
      if (response) return response;

      await backoff(action, attempt);
      attempt++;
    }
  }
}

// #endregion

// #region Client

let _client: GoogleGenAI;
export function getClient(): GoogleGenAI {
  if (!_client) {
    _client = new GoogleGenAI({
      apiKey: process.env["GEMINI_API_KEY"],
      // 12/15/26: "Function calling is not enabled for api version v1. Use api version v1beta instead."
      apiVersion: "v1beta",
    });
  }

  return _client;
}

/**
 * For testing purposes only.
 * Sets the client to a mock or test client.
 */
export function setTestClient(client: unknown): void {
  _client = client as GoogleGenAI;
}

// #endregion

// #region Errors

function errorToResponse(
  error: unknown,
  attempt: number,
): { error: string } | undefined {
  const errorType = getErrorType(error);

  if (errorType === "Too Long") {
    diag.error("Context Too Long", error);
    return { error: "Gemini Context Too Long" };
  }

  if (errorType !== "429") {
    diag.error("Non-Backoff Error", error);
    return { error: "Gemini Non-Backoff Error" };
  }

  if (attempt >= MAX_RETRIES) {
    diag.error("Back Off Limit Exceeded", error);
    return { error: "Gemini Back Off Limit Exceeded" };
  }

  // Retry
  return;
}

function getErrorType(error: unknown): "429" | "Too Long" | "Other" {
  if (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
  ) {
    return error.status === 429 ? "429" : "Other";
  }
  if (error instanceof Error && error.name === "ClientError") {
    try {
      const embeddedMessage = error.message.slice(error.message.indexOf("{"));
      const parsed = JSON.parse(embeddedMessage) as {
        error: {
          code: number;
          message: string;
          status: string;
        };
      };
      const { code } = parsed.error;

      if (code === 429) return "429";
    } catch (e) {
      diag.error("Error Parsing ClientError", e);
    }
  }
  return "Other";
}
async function backoff(action: string, attempt: number) {
  diag.log(action, `backoff attempt ${attempt}`);
  const backoff = INITIAL_BACKOFF * Math.pow(2, attempt);
  const jitter = Math.random() * 0.1 * backoff;
  return setTimeout(backoff + jitter, true);
}

// #endregion

// #region Telemetry

function logLLMAction<T>(
  action: string,
  model: string,
  input: string,
  context: Context[],
  duration: number,
  apiResponse: GoogleGenAIInteraction,
  response?: CompletionResponse<T>,
) {
  try {
    if (!apiResponse?.usage) return;

    const blob: Bag = {
      action,
      model,
      input,
      context,
      duration,
      apiResponse,
      response,
    };

    const {
      total_cached_tokens: cachedContentTokenCount,
      total_output_tokens: candidatesTokenCount,
      total_input_tokens: promptTokenCount,
      total_thought_tokens: thoughtsTokenCount,
      total_tool_use_tokens: toolUsePromptTokenCount,
      total_tokens: totalTokenCount,
    } = apiResponse.usage;
    const dense: Bag = {
      name: action,
      model,
      contextCount: context.length,
      in: input.length > 100 ? input.slice(0, 97) + "..." : input,
      tokens: totalTokenCount,
      inTokens: promptTokenCount,
      outTokens: candidatesTokenCount,
      ms: duration,
    };

    if (thoughtsTokenCount) {
      dense["thoughtTokens"] = thoughtsTokenCount;
    }

    if (toolUsePromptTokenCount) {
      dense["toolTokens"] = toolUsePromptTokenCount;
    }

    if (cachedContentTokenCount) {
      dense["cacheTokens"] = cachedContentTokenCount;
    }

    if (
      apiResponse.status !== "completed" &&
      apiResponse.status !== "requires_action"
    ) {
      dense["finishReason"] = apiResponse.status;
    }

    if (response) {
      const { thread: _, ...rest } = response;
      dense["out"] = rest;
    }

    const metrics = createMetrics(dense, [
      "tokens",
      "inTokens",
      "outTokens",
      "cacheTokens",
      "thoughtTokens",
      "toolTokens",
      "ms",
    ]);

    diag.aggregate(action, blob, dense, metrics);
  } catch (error) {
    diag.error("LogLLMAction", error);
  }
}

function logEmbedAction(
  action: string,
  model: string,
  inputs: string[],
  duration: number,
  apiResponse: EmbedContentResponse,
  response: EmbeddingResponse,
) {
  try {
    const blob: Bag = {
      action,
      model,
      inputs,
      duration,
      apiResponse,
      response,
    };

    let preview = `${inputs.length} items: `;
    for (const item of inputs) {
      if (preview.length > 100) break;
      preview += `[${item}] | `;
    }

    const dense: Bag = {
      name: action,
      model,
      in: preview.length > 100 ? preview.slice(0, 97) + "..." : preview,
      count: (response.embeddings ?? []).length,
      ms: duration,
    };

    const metrics = createMetrics(dense, ["ms"]);

    diag.aggregate(action, blob, dense, metrics);
  } catch (error) {
    diag.error("LogEmbedAction", error);
  }
}

function createMetrics(dense: Bag, keys: string[]): Record<string, number> {
  const metrics: Record<string, number> = {};
  keys.forEach((x) => {
    if (typeof dense[x] === "number") {
      metrics[x] = dense[x];
    }
  });
  return metrics;
}

// #endregion
