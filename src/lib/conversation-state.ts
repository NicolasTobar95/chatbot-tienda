/**
 * Conversation state — what the bot already knows about this conversation.
 *
 *   loadState / saveState   read and write `chat_sessions.conversation_state`
 *   mergeState              combines the saved state with the new data (pure)
 *   advanceStage            changes the stage (pure)
 *
 * Merging keeps earlier answers: lists are joined without repeats, objects are
 * combined and simple values are replaced. The cart is always replaced, because
 * merging it brought back products the customer had removed.
 */

import type { Intent } from "@/lib/intent";

/** The persisted per-session state shape. */
export interface ConversationState {
  intent: Intent | null;
  state: Record<string, unknown>;
  stage: string;
}

/** Empty baseline — a brand-new or reset session. */
export const DEFAULT_STATE: ConversationState = {
  intent: null,
  state: {},
  stage: "NEW",
};

/**
 * Merge two states. PURE — never mutates `existing` or `patch`.
 *
 * Rules for the `state` record:
 *   - **array** value in patch ⇒ concatenate with existing, de-duplicate,
 *     existing entries keep their order and win on conflict.
 *   - **object** value in patch ⇒ shallow-merge onto existing (patch keys
 *     win on scalar collision, but nested arrays/objects still get the merge
 *     treatment recursively).
 *   - **scalar** value in patch ⇒ replace the existing key.
 * `intent` and `stage` are top-level replace-when-provided fields.
 */
export function mergeState(
  existing: ConversationState,
  patch: Partial<ConversationState>,
): ConversationState {
  const nextState = mergeRecord(existing.state, patch.state ?? {});
  // El carrito se REEMPLAZA. Concatenarlo duplicaba la línea al cambiar la cantidad
  // y hacía reaparecer los productos quitados.
  if (patch.state && "cart" in patch.state) nextState.cart = patch.state.cart;

  return {
    intent: patch.intent !== undefined ? patch.intent : existing.intent,
    state: nextState,
    stage: patch.stage !== undefined ? patch.stage : existing.stage,
  };
}

/**
 * Shallow-merge two records with the array-concat/de-dup and object-merge
 * semantics described on `mergeState`. Returns a NEW object.
 */
function mergeRecord(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };

  for (const [key, patchValue] of Object.entries(patch)) {
    const baseValue = result[key];
    if (Array.isArray(patchValue) && Array.isArray(baseValue)) {
      // Existing entries first (priority), then new unique entries appended.
      const merged: unknown[] = [...baseValue];
      for (const item of patchValue) {
        if (!merged.some((x) => deepEqual(x, item))) {
          merged.push(item);
        }
      }
      result[key] = merged;
    } else if (
      isPlainObject(patchValue) &&
      isPlainObject(baseValue)
    ) {
      // Recursive shallow merge for nested objects.
      result[key] = mergeRecord(
        baseValue as Record<string, unknown>,
        patchValue as Record<string, unknown>,
      );
    } else {
      // Scalar (incl. primitives, null) or type mismatch ⇒ replace.
      result[key] = patchValue;
    }
  }

  return result;
}

/** Structural equality for array de-duplication (handles primitives + objects). */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  ) {
    return false;
  }
  const ak = Object.keys(a as Record<string, unknown>);
  const bk = Object.keys(b as Record<string, unknown>);
  if (ak.length !== bk.length) return false;
  return ak.every((k) =>
    deepEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
    ),
  );
}

/** True for plain objects (not arrays, not class instances, not null). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

/**
 * Return a NEW state with `stage` set (and everything else preserved).
 * PURE — does not mutate the input.
 */
export function advanceStage(
  state: ConversationState,
  stage: string,
): ConversationState {
  return { ...state, stage };
}

// ---------------------------------------------------------------------------
// Supabase client shape — minimal subset we depend on.
// ---------------------------------------------------------------------------

/** Narrow structural type for the `from('chat_sessions')` read chain. */
interface StateSelectChain {
  select: (cols: string) => {
    eq: (col: string, val: unknown) => {
      maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
    };
  };
}

/** Narrow structural type for the `from('chat_sessions')` write chain. */
interface StateUpdateChain {
  update: (payload: { conversation_state: ConversationState }) => {
    eq: (col: string, val: unknown) => Promise<{ data: unknown; error: unknown }>;
  };
}

/** Supabase-like client accepted by `loadState` / `saveState`. */
export type StateSupabaseLike = {
  from: (table: string) => StateSelectChain & StateUpdateChain;
};

/**
 * Load the persisted conversation state for a session.
 *
 * Reads `conversation_state` from `chat_sessions` filtered by `session_id`.
 * Parses the JSON; on missing row, parse error, or any DB error, returns
 * `DEFAULT_STATE` (non-fatal — the request proceeds with a blank slate).
 */
export async function loadState(
  supabase: StateSupabaseLike,
  sessionId: string,
): Promise<ConversationState> {
  try {
    const { data, error } = await supabase
      .from("chat_sessions")
      .select("conversation_state")
      .eq("session_id", sessionId)
      .maybeSingle();
    if (error) return DEFAULT_STATE;
    const raw = (data as { conversation_state?: unknown } | null)
      ?.conversation_state;
    if (!raw) return DEFAULT_STATE;
    return normalizeState(raw);
  } catch {
    return DEFAULT_STATE;
  }
}

/**
 * Coerce an arbitrary parsed JSON value into a valid `ConversationState`.
 * Missing/garbage fields fall back to their `DEFAULT_STATE` equivalents so a
 * corrupt or partial column never crashes the request.
 */
function normalizeState(raw: unknown): ConversationState {
  if (typeof raw !== "object" || raw === null) return DEFAULT_STATE;
  const obj = raw as Record<string, unknown>;
  const intent = obj.intent as Intent | null | undefined;
  const state =
    obj.state && typeof obj.state === "object" && !Array.isArray(obj.state)
      ? (obj.state as Record<string, unknown>)
      : {};
  const stage =
    typeof obj.stage === "string" && obj.stage.length > 0
      ? obj.stage
      : DEFAULT_STATE.stage;
  return {
    intent: intent ?? null,
    state,
    stage,
  };
}

/**
 * Persist a state patch for a session.
 *
 * Loads the current state, merges the patch via `mergeState`, writes the
 * merged column back (service-role client → bypasses RLS), and returns the
 * merged state. Any DB error is thrown so the caller can decide whether to
 * treat persistence as fatal (the API route wraps this in try/catch and
 * treats it as non-fatal).
 */
export async function saveState(
  supabase: StateSupabaseLike,
  sessionId: string,
  patch: Partial<ConversationState>,
): Promise<ConversationState> {
  const current = await loadState(supabase, sessionId);
  const merged = mergeState(current, patch);
  const { error } = await supabase
    .from("chat_sessions")
    .update({ conversation_state: merged })
    .eq("session_id", sessionId);
  if (error) {
    throw error instanceof Error
      ? error
      : new Error(`Failed to persist conversation_state: ${String(error)}`);
  }
  return merged;
}
