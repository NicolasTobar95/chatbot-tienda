/**
 * Conversation gateway — everything that happens around the model call in one
 * chat turn:
 *
 *   prepareTurn          history + saved state + intent → system prompt
 *   persistUserTurn      saves the customer's message before streaming
 *   persistAssistantTurn saves the state and the reply after streaming
 *
 * Failure policy: whatever is not essential to answer must not stop the
 * answer. A failed history, state or intent step falls back to a safe default
 * and is logged. Only `assembleContext` errors propagate, because without a
 * system prompt the bot must not reply; the route maps them to a 500.
 *
 * Server-only (it reaches the service-role client through its imports).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { UIMessage } from "ai";
import { assembleContext } from "@/lib/context";
import { appendMessage, loadRecentMessages } from "@/lib/sessions";
import {
  advanceStage,
  DEFAULT_STATE,
  loadState,
  mergeState,
  saveState,
  type ConversationState,
  type StateSupabaseLike,
} from "@/lib/conversation-state";
import { classifyIntent, type Intent } from "@/lib/intent";

/** Messages loaded for the context window. Matches `MAX_RECENT_MESSAGES`. */
const HISTORY_LIMIT = 20;

/** Everything the route needs to call the model. */
export interface PreparedTurn {
  systemPrompt: string;
  detectedIntent: Intent;
  /** Saved state merged with what this message added. */
  turnState: ConversationState;
}

export interface PrepareTurnInput {
  supabase: SupabaseClient;
  sessionId: string;
  deviceId: string | null;
  /** Text of the customer's latest message ("" when there is none). */
  latestUserText: string;
  logPrefix: string;
}

/**
 * Conversation stage for each intent, or `null` to keep the current one. The
 * stage only frames the prompt; no logic depends on it.
 */
function stageForIntent(intent: Intent): string | null {
  switch (intent) {
    case "PRODUCT_SEARCH":
    case "PRODUCT_RECOMMENDATION":
      return "BUSCANDO";
    case "PC_BUILD":
      return "ARMADO";
    case "ORDER_STATUS":
    case "ORDER_DETAILS":
    case "RETURN_REQUEST":
      return "PEDIDO";
    case "SHIPPING_INFO":
    case "POLICY":
      return "INFO";
    case "ESCALATION":
      return "ESCALANDO";
    default:
      return null;
  }
}

/** Runs a non-essential step: on failure, logs it and returns the fallback. */
async function orElse<T>(
  step: () => Promise<T>,
  fallback: T,
  message: string,
): Promise<T> {
  try {
    return await step();
  } catch (err) {
    console.error(message, err);
    return fallback;
  }
}

export async function prepareTurn({
  supabase,
  sessionId,
  deviceId,
  latestUserText,
  logPrefix,
}: PrepareTurnInput): Promise<PreparedTurn> {
  const recentMessages = await orElse(
    () => loadRecentMessages(supabase, sessionId, HISTORY_LIMIT),
    [],
    `${logPrefix} could not load the history:`,
  );
  const savedState = await orElse(
    () => loadState(supabase as unknown as StateSupabaseLike, sessionId),
    DEFAULT_STATE,
    `${logPrefix} could not load the conversation state:`,
  );
  const classified = await orElse<Awaited<ReturnType<typeof classifyIntent>>>(
    () => classifyIntent(latestUserText, recentMessages.map((m) => m.content)),
    { intent: "GENERAL", requirements: {} },
    `${logPrefix} could not classify the intent:`,
  );

  // Merge instead of replace: a budget given earlier survives a later message
  // that only mentions the brand.
  let turnState = mergeState(savedState, {
    intent: classified.intent,
    state: classified.requirements ?? {},
  });
  const stage = stageForIntent(classified.intent);
  if (stage) turnState = advanceStage(turnState, stage);

  const systemPrompt = await assembleContext(
    supabase,
    deviceId,
    recentMessages,
    classified.intent,
    turnState,
  );

  return { systemPrompt, detectedIntent: classified.intent, turnState };
}

export interface PersistUserTurnInput {
  supabase: SupabaseClient;
  sessionId: string;
  /** Text of the customer's latest message ("" when there is none). */
  latestUserText: string;
  logPrefix: string;
}

/** Saves the customer's message before the stream starts. Best-effort. */
export async function persistUserTurn({
  supabase,
  sessionId,
  latestUserText,
  logPrefix,
}: PersistUserTurnInput): Promise<void> {
  if (!latestUserText) return;
  try {
    await appendMessage(supabase, sessionId, "user", latestUserText, null);
  } catch (err) {
    console.error(`${logPrefix} could not save the user message:`, err);
  }
}

/**
 * Removes the `[PROD:<id>]` markers of products that no tool returned in this
 * turn. The model sometimes makes up an id, and reopening the conversation
 * showed the card of a different product (a motherboard described as RAM).
 */
export function dropUnknownProductMarkers(
  text: string,
  parts: Array<{ type: string; data?: unknown }>,
): string {
  const known = new Set<number>();
  for (const part of parts) {
    if (!part.type.startsWith("data-")) continue;
    const data = part.data as { products?: unknown; product?: unknown } | undefined;
    const items = Array.isArray(data?.products) ? data.products : [data?.product];
    for (const item of items) {
      const id = (item as { id?: unknown } | null | undefined)?.id;
      if (typeof id === "number") known.add(id);
    }
  }
  return text.replace(/\[PROD:(\d+)\]\s?/g, (marker, id) =>
    known.has(Number(id)) ? marker : "",
  );
}

export interface PersistAssistantTurnInput {
  supabase: SupabaseClient;
  sessionId: string;
  turnState: ConversationState;
  /**
   * True when one of the bot's tools changed the cart in this turn. Otherwise
   * the cart is not saved, so it cannot overwrite what the customer changed
   * with the buttons while the bot was answering.
   */
  cartChanged?: boolean;
  responseMessage: Pick<UIMessage, "parts">;
  logPrefix: string;
}

/**
 * Saves the conversation state and the reply once the stream finishes.
 * Best-effort: the customer already has the answer on screen.
 */
export async function persistAssistantTurn({
  supabase,
  sessionId,
  turnState,
  cartChanged = false,
  responseMessage,
  logPrefix,
}: PersistAssistantTurnInput): Promise<void> {
  try {
    const { cart, ...stateWithoutCart } = turnState.state;
    await saveState(supabase as unknown as StateSupabaseLike, sessionId, {
      intent: turnState.intent,
      state: cartChanged ? { ...stateWithoutCart, cart } : stateWithoutCart,
      stage: turnState.stage,
    });
  } catch (err) {
    console.error(`${logPrefix} could not save the conversation state:`, err);
  }

  try {
    const text = dropUnknownProductMarkers(
      responseMessage.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .join(""),
      responseMessage.parts,
    );
    if (text) await appendMessage(supabase, sessionId, "assistant", text, null);
  } catch (err) {
    console.error(`${logPrefix} could not save the reply:`, err);
  }
}
