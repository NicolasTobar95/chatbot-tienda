/**
 * POST /api/chat — HTTP boundary of the chat.
 *
 *   parse and validate → session → prepareTurn → model + tools → stream
 *
 * The work lives in two modules: `@/lib/gateway` (what happens before and
 * after the model call) and `@/lib/store-agent` (the tools the model can use).
 *
 * Request:  { messages: [{ role, content }], session_id?, device_id? }
 * Response: `text/event-stream` in the AI SDK UI message protocol: the text as
 *           it is written, plus one `data-*` part per tool result, which the
 *           interface draws as a card.
 *
 * Errors: before streaming starts, a JSON body with its HTTP status (400, 500
 * or 503). Once the stream is open the status is already 200, so model errors,
 * rate limits included, travel inside the stream as an `error` part.
 */

import type { APIRoute } from "astro";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  type UIMessage,
  type UIMessageStreamWriter,
} from "ai";
import { ConfigurationError } from "@/lib/env";
import { streamErrorMessage } from "@/lib/chat-errors";
import {
  persistAssistantTurn,
  persistUserTurn,
  prepareTurn,
  type PreparedTurn,
} from "@/lib/gateway";
import { geminiModel, MAX_TOKENS } from "@/lib/gemini";
import { ChatRequestSchema, normalizeCart } from "@/lib/schemas";
import { getOrCreateSession } from "@/lib/sessions";
import { buildStoreAgentTools } from "@/lib/store-agent";
import { getServerSupabase } from "@/lib/supabase";

export const prerender = false;

/** Low, so the answers stick to the data returned by the tools. */
const TEMPERATURE = 0.3;

/** Retries of the SDK when the provider is saturated or fails temporarily. */
const MAX_RETRIES = 1;

/** Limit of model steps (tool calls plus final text) in one turn. */
const MAX_STEPS = 6;

/** Length of the conversation title shown in the sidebar. */
const MAX_TITLE_LENGTH = 80;

function jsonResponse(body: unknown, init: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...init.headers,
    },
  });
}

/** Converts the simple `{ role, content }` messages to the SDK format. */
export function normalizeToUIMessages(
  wireMessages: Array<{ role: string; content: string; parts?: unknown }>,
): UIMessage[] {
  return wireMessages.map((m) => ({
    id: crypto.randomUUID(),
    role: m.role as UIMessage["role"],
    parts: Array.isArray(m.parts)
      ? (m.parts as UIMessage["parts"])
      : [{ type: "text", text: m.content }],
  }));
}

export const POST: APIRoute = async ({ request, cookies }) => {
  const logPrefix = `[api/chat:${crypto.randomUUID().slice(0, 8)}]`;

  // 1. Parse and validate the request.
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonResponse(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 },
    );
  }
  const parsed = ChatRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResponse(
      { error: "invalid_request", issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { messages, session_id, device_id } = parsed.data;
  const deviceId = device_id ?? null;
  const userTexts = messages.filter((m) => m.role === "user").map((m) => m.content);
  const latestUserText = userTexts.at(-1) ?? "";

  // 2. Find or create the conversation and prepare the turn.
  const supabase = getServerSupabase();
  let sessionId: string;
  let turn: PreparedTurn;
  try {
    sessionId = await getOrCreateSession(
      cookies,
      session_id,
      supabase,
      deviceId,
      userTexts[0]?.trim().slice(0, MAX_TITLE_LENGTH) || null,
    );
    turn = await prepareTurn({ supabase, sessionId, deviceId, latestUserText, logPrefix });
  } catch (err) {
    console.error(`${logPrefix} could not prepare the turn:`, err);
    return jsonResponse(
      { error: "internal_error", message: "Failed to prepare the conversation." },
      { status: 500 },
    );
  }
  const { systemPrompt, turnState, detectedIntent } = turn;
  await persistUserTurn({ supabase, sessionId, latestUserText, logPrefix });

  // 3. Call the model. The tools need the writer of the response stream, which
  //    does not exist yet, so they receive a getter. The SDK runs the tools
  //    while the stream is being read, and by then `writer` is already set.
  let writer: UIMessageStreamWriter | undefined;
  let cartChanged = false;
  let modelStream: ReturnType<typeof streamText>;
  try {
    modelStream = streamText({
      model: geminiModel,
      system: systemPrompt,
      messages: convertToModelMessages(normalizeToUIMessages(messages)),
      maxOutputTokens: MAX_TOKENS,
      temperature: TEMPERATURE,
      maxRetries: MAX_RETRIES,
      abortSignal: request.signal,
      // A greeting must not trigger a catalog search: no tools for GENERAL.
      tools:
        detectedIntent === "GENERAL"
          ? {}
          : buildStoreAgentTools({
              supabase,
              sessionId,
              deviceId,
              logPrefix,
              getWriter: () => writer,
              getCart: () => normalizeCart(turnState.state.cart),
              setCart: (cart) => {
                turnState.state.cart = cart;
                cartChanged = true;
              },
            }),
      // Keep going until the model writes text: stopping right after a tool
      // call would leave the customer without an answer.
      stopWhen: ({ steps }) =>
        steps.length >= MAX_STEPS || Boolean(steps.at(-1)?.text.trim()),
      onError: ({ error }) => console.error(`${logPrefix} model error:`, error),
    });
  } catch (err) {
    console.error(`${logPrefix} could not call the model:`, err);
    return err instanceof ConfigurationError
      ? jsonResponse({ error: "configuration_error", message: err.message }, { status: 503 })
      : jsonResponse({ error: "internal_error" }, { status: 500 });
  }

  // 4. Send the text and the tool cards in one stream, and save the turn when
  //    it ends.
  return createUIMessageStreamResponse({
    stream: createUIMessageStream({
      execute: (stream) => {
        writer = stream.writer; // before `merge`, which starts running the tools
        writer.merge(modelStream.toUIMessageStream({ onError: streamErrorMessage }));
      },
      onError: streamErrorMessage,
      onFinish: ({ responseMessage }) =>
        persistAssistantTurn({
          supabase,
          sessionId,
          turnState,
          cartChanged,
          responseMessage,
          logPrefix,
        }),
    }),
  });
};

export const GET: APIRoute = async () =>
  jsonResponse(
    {
      error: "method_not_allowed",
      message: "Use POST /api/chat with a ChatRequest-shaped JSON body.",
    },
    { status: 405, headers: { allow: "POST" } },
  );
