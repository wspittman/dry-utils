import type { Interactions } from "@google/genai";
import type { ZodType } from "zod";

export type Bag = Record<string, unknown>;
export type ReasoningEffort = "minimal" | "low" | "medium" | "high";

// #region Completion

export interface CompletionOptions {
  context?: Context[];
  tools?: Tool[];
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface Context {
  description: string;
  content: Bag;
}

export interface Tool {
  name: string;
  description: string;
  parameters?: ZodType<object>;
}

export interface CompletionResponse<T> {
  /**
   * Replayable Gemini history. Keep all steps, including thought signatures.
   * Append a function_result with the matching function_call ID for each pending tool.
   */
  thread?: Interactions.Step[];
  content?: T;
  toolCalls?: {
    name: string;
    args: Record<string, unknown>;
  }[];
  error?: string;
}

// #endregion

// #region Embedding

export interface EmbeddingOptions {
  model?: string;
  dimensions?: number;
}

export interface EmbeddingResponse {
  embeddings?: number[][];
  error?: string;
}

// #endregion
