/**
 * Model errors reach the customer as an `error` part of the stream.
 *
 * Uses the real AI SDK with a model that always fails: `streamText` does not
 * throw these errors, so a mock that throws would test something that never
 * happens.
 */

import { APICallError, createUIMessageStream, streamText, type LanguageModel } from "ai";
import { describe, expect, it } from "vitest";
import {
  GENERIC_ERROR,
  RATE_LIMITED_ERROR,
  streamErrorMessage,
} from "@/lib/chat-errors";

async function errorShownFor(statusCode: number) {
  let calls = 0;
  const model = {
    specificationVersion: "v2",
    provider: "prueba",
    modelId: "siempre-falla",
    supportedUrls: {},
    doStream: async () => {
      calls += 1;
      throw new APICallError({
        message: "internal detail of the provider",
        url: "http://prueba.invalid",
        requestBodyValues: {},
        statusCode,
        responseHeaders: { "retry-after-ms": "1" },
      });
    },
  } as unknown as LanguageModel;
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      const result = streamText({ model, prompt: "Hola", maxRetries: 1, onError: () => {} });
      writer.merge(result.toUIMessageStream({ onError: streamErrorMessage }));
    },
  });
  let errorText: string | undefined;
  for await (const chunk of stream) {
    if (chunk.type === "error") errorText = chunk.errorText;
  }
  return { calls, errorText };
}

describe("model errors", () => {
  it("retries a 429 once and then says there is too much demand", async () => {
    expect(await errorShownFor(429)).toEqual({ calls: 2, errorText: RATE_LIMITED_ERROR });
  });

  it("does not retry a 400 and hides the provider's detail", async () => {
    expect(await errorShownFor(400)).toEqual({ calls: 1, errorText: GENERIC_ERROR });
  });

  it("gives the generic message for unknown errors", () => {
    expect(streamErrorMessage(new Error("boom"))).toBe(GENERIC_ERROR);
    expect(streamErrorMessage(undefined)).toBe(GENERIC_ERROR);
  });
});
