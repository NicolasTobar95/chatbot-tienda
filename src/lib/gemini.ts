/**
 * Language model used by the chat. Server-only: it holds the Gemini key.
 *
 * In demo mode it returns the simulated model of `@/demo/modelo`, which asks for
 * the same tools, so the rest of the code does not know the difference.
 */

import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import { env } from "@/lib/env";
import { modoDemo } from "@/demo/activo";
import { crearModeloDemo } from "@/demo/modelo";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/gemini (server) must NEVER be imported from a browser-reachable " +
      "module. The Google Generative AI API key would leak into the client bundle.",
  );
}

/** One provider for every request. */
export const googleProvider = createGoogleGenerativeAI({
  apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
});

/** Changing the model is a one-line change, here. */
export const geminiModel: Exclude<LanguageModel, string> = modoDemo()
  ? crearModeloDemo()
  : googleProvider("gemini-3.5-flash-lite");

/** Limit per answer: enough for a short reply, and stops a runaway one. */
export const MAX_TOKENS = 2048;
