import type {
  EmbedContentParameters,
  EmbedContentResponse,
  Interactions,
  GoogleGenAIInteraction,
} from "@google/genai";
import { mock } from "node:test";
import { setTestClient } from "../src/gemini.ts";
import { EmbedResponseTemplates } from "./embedResponse.ts";
import { ClientError, ResponseTemplates } from "./generateResponse.ts";

/**
 * A mock of the Gemini client for testing
 */
export class MockGeminiClient {
  private mockCreate;
  private mockEmbed;

  /**
   * Mocks the `interactions.create` method
   */
  constructor() {
    this.mockCreate = mock.fn<
      (
        params: Interactions.CreateModelInteractionParamsNonStreaming,
      ) => Promise<GoogleGenAIInteraction>
    >(() => Promise.resolve(ResponseTemplates["default"]!));

    this.mockEmbed = mock.fn<
      (params: EmbedContentParameters) => Promise<EmbedContentResponse>
    >(() => Promise.resolve(EmbedResponseTemplates["default"]!));

    setTestClient({
      interactions: { create: this.mockCreate },
      models: {
        embedContent: this.mockEmbed,
      },
    });
  }

  /**
   * @returns The number of times the mock has been called
   */
  getCallCount(): number {
    return this.mockCreate.mock.callCount();
  }

  /**
   * @returns The number of times the embed mock has been called
   */
  getEmbedCallCount(): number {
    return this.mockEmbed.mock.callCount();
  }

  /**
   * @returns The parameters of the last call to the mock
   */
  getLastCall(): Interactions.CreateModelInteractionParamsNonStreaming {
    return this.mockCreate.mock.calls.at(-1)!.arguments[0];
  }

  /**
   * @returns The parameters of the last call to the embed mock
   */
  getLastEmbedCall(): EmbedContentParameters {
    const { model, contents, config } = this.mockEmbed.mock.calls.at(-1)
      ?.arguments[0] as EmbedContentParameters;
    return { model, contents, config };
  }

  /**
   * Resets the call history of the mock
   */
  resetCalls(): void {
    this.mockCreate.mock.resetCalls();
    this.mockEmbed.mock.resetCalls();
  }

  /**
   * Mocks a single successful response
   * @param response The response to return
   */
  mockResponseOnce(response: GoogleGenAIInteraction): void {
    this.mockCreate.mock.mockImplementationOnce(() =>
      Promise.resolve(response),
    );
  }

  /**
   * Mocks a single successful embed response
   * @param response The response to return
   */
  mockEmbedResponseOnce(response: EmbedContentResponse): void {
    this.mockEmbed.mock.mockImplementationOnce(() => Promise.resolve(response));
  }

  /**
   * Mocks a single error response
   * @param error The error to throw
   */
  mockErrorOnce(error: ClientError): void {
    this.mockCreate.mock.mockImplementationOnce(() => Promise.reject(error));
  }

  /**
   * Mocks a single error embed response
   * @param error The error to throw
   */
  mockEmbedErrorOnce(error: ClientError): void {
    this.mockEmbed.mock.mockImplementationOnce(() => Promise.reject(error));
  }

  /**
   * Mocks a sequence of responses or errors
   * @param responses The responses or errors to return in order
   */
  mockMany(responses: (ClientError | GoogleGenAIInteraction)[]): void {
    for (let i = 0; i < responses.length; i++) {
      const response = responses[i]!;
      this.mockCreate.mock.mockImplementationOnce(
        () =>
          response instanceof ClientError
            ? Promise.reject(response)
            : Promise.resolve(response),
        i,
      );
    }
  }

  /**
   * Mocks a sequence of embed responses or errors
   * @param responses The responses or errors to return in order
   */
  mockEmbedMany(responses: (ClientError | EmbedContentResponse)[]): void {
    for (let i = 0; i < responses.length; i++) {
      const response = responses[i]!;
      this.mockEmbed.mock.mockImplementationOnce(
        () =>
          response instanceof ClientError
            ? Promise.reject(response)
            : Promise.resolve(response),
        i,
      );
    }
  }
}
