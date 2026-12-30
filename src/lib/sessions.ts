/**
 * Session helpers — cookie, conversation and message storage.
 *
 *   getOrCreateSession   finds the conversation of the request or creates one
 *   appendMessage        saves a message through the `append_message` RPC
 *   listSessions, renameSession, setSessionPinned   the sidebar
 *
 * An archived conversation is never revived: the next request gets a new one.
 *
 * The Supabase parameter is typed with only the methods used here, so the tests
 * can pass a small mock.
 */

import type { AstroCookies } from "astro";

// -----------------------------------------------------------------------------
// Public types
// -----------------------------------------------------------------------------

/**
 * Minimal subset of the Supabase client surface we depend on.
 *
 * `getServerSupabase()` returns a `SupabaseClient` from
 * `@supabase/supabase-js`; we type the parameter as `any` here so the
 * real client (whose `.rpc()` returns a `PostgrestFilterBuilder` —
 * chainable AND thenable) and our test mocks (whose `.rpc()` returns a
 * plain `Promise`) are both accepted without a structural-type mismatch.
 *
 * We narrow internally: the only shape this module depends on is
 * `{ data: unknown; error: unknown }` on the resolved value.
 */
export type SupabaseLike = any;

/**
 * Row returned by the `append_message` RPC. Mirrors the
 * `public.chat_messages` table shape (migration 0004).
 */
export interface AppendMessageResult {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  tokens: number | null;
  created_at: string;
}

// -----------------------------------------------------------------------------
// Cookie name + lifetime constants
// -----------------------------------------------------------------------------

/** Name of the session cookie. */
export const SESSION_COOKIE_NAME = "chat_session_id";

/** Cookie lifetime: 30 days. */
export const SESSION_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * Options applied to every `Set-Cookie` for the session id.
 *
 * - `httpOnly`: true — the cookie is not readable from JavaScript. The
 *   server is the only consumer; the client only echoes it back in
 *   `Cookie:` request headers.
 * - `sameSite: "lax"` — top-level GET navigations carry the cookie
 *   (so a user clicking a link from email lands in their session) but
 *   cross-site POSTs do not (basic CSRF mitigation).
 * - `path: "/"` — the cookie is sent on every Astro route.
 * - `secure: false` in dev (HTTP localhost), `true` in production
 *   builds. The chat route's `getOrCreateSession` flips this on when
 *   `import.meta.env.PROD === true`.
 *
 * `sameSite` and `httpOnly` are enforced at type level via
 * `CookieSetOptions` (Astro types).
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
};

// -----------------------------------------------------------------------------
// getOrCreateSession
// -----------------------------------------------------------------------------

/**
 * Resolve the current session id, creating one if none exists.
 *
 * Resolution order (secure, minimal-change):
 *   1. (Optional) An explicit `session_id` from the request body, but ONLY
 *      after an ownership check: the candidate `chat_sessions` row must
 *      exist AND its `device_id` must match the request `deviceId` (or both
 *      are anonymous). A non-existent body id is treated as a brand-new
 *      conversation and INSERTed — so the sidebar's "Nuevo chat" creates a
 *      real session. A body id whose `device_id` mismatches the request is
 *      REJECTED (security: a client must never read another device's
 *      session history).
 *   2. The `chat_session_id` cookie — preferred when no valid explicit
 *      selection was made (default-identity contract; survives reloads).
 *   3. A freshly-minted UUID v4 (anonymous first-visit).
 *
 * Archived cookies
 * Before reusing a cookie-supplied id (the fallback path), the helper
 * probes `archived_at` on the candidate row. If the row exists AND
 * `archived_at IS NOT NULL`, the cookie is discarded and a fresh UUID is
 * minted. The archived row stays untouched. A body-supplied id that
 * survives the ownership check is used as-is (switch) with no archived
 * probe — the cookie remains the persistent identity for later requests.
 *
 * The cookie is set unconditionally so the resolved id (switched, reused,
 * or minted) becomes sticky for subsequent requests. The Supabase
 * `chat_sessions` row is INSERTed ONLY when minting/creating a new id —
 * reusing an active cookie or a verified same-device body value trusts the
 * row already exists (avoids a redundant/duplicate write).
 *
 * @param cookies       Astro's cookie jar (per-request).
 * @param bodySessionId Optional `session_id` from the request body.
 * @param supabase      Supabase client with `from('chat_sessions')` +
 *                      `select('archived_at')` + insert.
 * @param deviceId      Stable browser UUID (from localStorage). Persisted
 *                      on the `chat_sessions.device_id` column when a new
 *                      row is minted so the sidebar can group conversations
 *                      by device (migration 0018). `null` leaves the column
 *                      NULL (legacy / privacy-mode clients).
 * @param title         Optional sidebar title derived from the first user
 *                      message. Written only on a fresh insert; NULL rows
 *                      fall back to 'Chat sin título' in the RPC.
 * @returns             The resolved session id (non-empty string).
 */
export async function getOrCreateSession(
  cookies: AstroCookies,
  bodySessionId: string | undefined,
  supabase: SupabaseLike,
  deviceId: string | null = null,
  title: string | null = null,
): Promise<string> {
  const cookieValue = cookies.get(SESSION_COOKIE_NAME)?.value;
  const cookieCandidate =
    cookieValue && cookieValue.length > 0 ? cookieValue : undefined;

  // --------------------------------------------------------------------------
  // 1. Explicit, ownership-verified body session_id → switch or create.
  //
  // The body is an explicit per-request hint from the sidebar (a selected
  // conversation, or a freshly-minted "Nuevo chat" id). It is only honored
  // after an ownership check: the candidate row must exist AND its
  // `device_id` must match the request's `deviceId` (or both must be
  // anonymous/null). This prevents one device from reading another device's
  // conversation history — a client can only ever switch into its own
  // sessions. A non-existent body id is treated as a brand-new conversation
  // and INSERTed, so "Nuevo chat" creates a real session instead of only
  // resetting the local thread.
  // --------------------------------------------------------------------------
  let resolvedSessionId: string | undefined;
  let isNew = false;
  let reusedCookie = false;

  if (bodySessionId && bodySessionId.length > 0) {
    const row = await lookupSessionDevice(supabase, bodySessionId);
    if (row === null) {
      // Freshly minted client id ("Nuevo chat"): create the real row.
      resolvedSessionId = bodySessionId;
      isNew = true;
    } else {
      const rowDevice = normalizeDeviceId(row.device_id ?? null);
      const requestDevice = normalizeDeviceId(deviceId);
      if (rowDevice === requestDevice) {
        // Same device (or both anonymous) → switch to this conversation.
        resolvedSessionId = bodySessionId;
      }
      // Mismatched device_id → REJECT the switch; fall through to the
      // cookie-preferred / mint fallback below. We never expose another
      // device's session to this request.
    }
  }

  // --------------------------------------------------------------------------
  // 2. Fallback: cookie (with archived_at probe) → else mint a fresh UUID.
  //    This preserves the default-identity contract: when the body carries
  //    no explicit selection, the persistent HttpOnly cookie wins, and the
  //    archived conversation is never reused.
  // --------------------------------------------------------------------------
  if (!resolvedSessionId) {
    if (cookieCandidate) {
      const archived = await isArchived(supabase, cookieCandidate);
      if (archived === true) {
        resolvedSessionId = crypto.randomUUID();
        isNew = true;
      } else {
        resolvedSessionId = cookieCandidate;
        reusedCookie = true;
      }
    } else {
      resolvedSessionId = crypto.randomUUID();
      isNew = true;
    }
  }

  // After the branches above `resolvedSessionId` is guaranteed non-empty.
  const finalSessionId: string = resolvedSessionId as string;

  // Cookie is always set so the resolved id becomes sticky for subsequent
  // requests (even when reusing an existing cookie/body value, this
  // refreshes the Max-Age window).
  //
  // `secure: true` in production. We check both `import.meta.env.PROD`
  // (Astro/Vite's build-mode flag) and `process.env.NODE_ENV` (what CI /
  // Vitest can stub). They agree in practice: an Astro build sets
  // `NODE_ENV=production` AND `import.meta.env.PROD=true`. Using both
  // keeps the test suite stable without requiring a real build.
  const isProd =
    import.meta.env.PROD === true ||
    process.env.NODE_ENV === "production";
  cookies.set(SESSION_COOKIE_NAME, finalSessionId, {
    ...SESSION_COOKIE_OPTIONS,
    secure: isProd,
  });

  if (isNew) {
    // INSERT only on a fresh mint/create. Reusing an active cookie OR a
    // verified same-device body value assumes the parent row already
    // exists; a duplicate insert would hit the UNIQUE constraint.
    const { error } = await supabase.from("chat_sessions").insert({
      session_id: finalSessionId,
      messages_jsonb: [],
      device_id: deviceId,
      title: title,
    });
    if (error) {
      throw error instanceof Error
        ? error
        : new Error(`Failed to create chat_sessions row: ${String(error)}`);
    }
  }

  // when reusing an existing cookie session, link it to this
  // browser's device_id so the sidebar shows it even if it was created
  // before device tracking (a send also backfills, not just the list).
  if (reusedCookie && deviceId) {
    await backfillSessionDevice(supabase, finalSessionId, deviceId);
  }

  return finalSessionId;
}

/**
 * Probe `archived_at` on a cookie-supplied session id.
 *
 * Returns:
 *   - `true`  — row exists AND `archived_at IS NOT NULL`. The caller MUST
 *               discard the cookie and mint a fresh id.
 *   - `false` — either no row (cookie points at a ghost) or row exists
 *               with `archived_at IS NULL`. Either way the cookie is safe
 *               to reuse. We treat "no row" as "not archived" so a cookie
 *               for a session that was deleted under us doesn't lock the
 *               user out.
 *
 * Implementation detail: the probe uses `.maybeSingle()` so a missing row
 * resolves to `{ data: null, error: null }` instead of an error. The
 * chain reads `archived_at` only — narrow projection to keep the query
 * cheap on the hot path.
 */
/**
 * Normalize a `device_id` into a canonical form for equality checks.
 *
 * Both `null` and `""` (empty string) are treated as "anonymous" so a
 * session row with a NULL/empty `device_id` and a request that omitted
 * `device_id` are considered the same owner. This lets legacy / privacy-
 * mode clients still switch between their own anonymous conversations.
 */
function normalizeDeviceId(deviceId: string | null | undefined): string | null {
  return deviceId && deviceId.length > 0 ? deviceId : null;
}

/** Row shape returned by the ownership probe in `lookupSessionDevice`. */
interface SessionDeviceRow {
  device_id?: string | null;
}

/**
 * Probe `chat_sessions` for the existence + ownership of a candidate
 * `session_id` (the explicit body selection).
 *
 * Returns:
 *   - `null`  — no row exists for that `session_id`. The caller should
 *               treat the id as a brand-new conversation and INSERT it.
 *   - a row   — the row exists; the caller compares `device_id` against the
 *               request's `deviceId` to decide whether to switch.
 *   - throws  — on a DB error (propagated so the route maps it to 500).
 *
 * Uses `.maybeSingle()` so a missing row resolves to `{ data: null }`
 * rather than an error. `device_id` is in the projection so the caller can
 * enforce the same-device ownership check without a second query.
 */
async function lookupSessionDevice(
  supabase: SupabaseLike,
  sessionId: string,
): Promise<SessionDeviceRow | null> {
  const result = await supabase
    .from("chat_sessions")
    .select("device_id")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (result?.error) {
    throw result.error instanceof Error
      ? result.error
      : new Error(`Failed to lookup chat_sessions row: ${String(result.error)}`);
  }
  return (result?.data ?? null) as SessionDeviceRow | null;
}

async function isArchived(
  supabase: SupabaseLike,
  sessionId: string,
): Promise<boolean> {
  const result = await supabase
    .from("chat_sessions")
    .select("archived_at")
    .eq("session_id", sessionId)
    .maybeSingle();
  const row = (result?.data ?? null) as { archived_at?: string | null } | null;
  if (!row) return false;
  return row.archived_at != null;
}

/**
 * Backfill `chat_sessions.device_id` for a session whose stored device
 * differs from (or is NULL vs) the browser's current `deviceId`.
 *
 * Conversations created before the device id existed have
 * `device_id = NULL`, so `list_user_sessions` (which filters by device)
 * never returns them — including the CURRENT conversation referenced by the
 * `chat_session_id` cookie. Linking the cookie session to this browser's
 * `device_id` makes it show up in the sidebar. The cookie belongs to this
 * browser, so adopting the device_id is correct.
 *
 * Safe: a missing row (ghost session) is a no-op; an already-matching
 * device_id is a no-op. Uses `.maybeSingle()` for the read probe.
 */
export async function backfillSessionDevice(
  supabase: SupabaseLike,
  sessionId: string,
  deviceId: string,
): Promise<void> {
  if (!sessionId || sessionId.length === 0 || !deviceId) return;
  const result = await supabase
    .from("chat_sessions")
    .select("device_id")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (result?.error) {
    throw result.error instanceof Error
      ? result.error
      : new Error(
          `Failed to read chat_sessions device_id: ${String(result.error)}`,
        );
  }
  const row = (result?.data ?? null) as { device_id?: string | null } | null;
  if (!row) return;
  const stored = normalizeDeviceId(row.device_id ?? null);
  if (stored === deviceId) return;
  const { error: updateError } = await supabase
    .from("chat_sessions")
    .update({ device_id: deviceId })
    .eq("session_id", sessionId);
  if (updateError) {
    throw updateError instanceof Error
      ? updateError
      : new Error(
          `Failed to backfill chat_sessions device_id: ${String(updateError)}`,
        );
  }
}

// -----------------------------------------------------------------------------
// appendMessage
// -----------------------------------------------------------------------------

/**
 * Append a message to the conversation via the `append_message` RPC.
 *
 * Atomic dual-write (migration 0004):
 *   1. INSERT into `public.chat_messages`
 *   2. UPDATE `public.chat_sessions.messages_jsonb` to the last 20 rows
 *
 * RLS applies (SECURITY INVOKER); service-role callers bypass RLS via
 * `BYPASSRLS`. The API route uses the service-role key, so any session
 * id is writable.
 *
 * @param supabase  Supabase client (service-role).
 * @param sessionId The owning session id.
 * @param role      `'user' | 'assistant'`. CHECK-locked at the DB.
 * @param content   The message text. Non-empty by API contract.
 * @param tokens    Optional LLM token count (assistant messages only).
 * @returns         The inserted row from `public.chat_messages`.
 */
export async function appendMessage(
  supabase: SupabaseLike,
  sessionId: string,
  role: "user" | "assistant",
  content: string,
  tokens: number | null = null,
): Promise<AppendMessageResult> {
  const { data, error } = await supabase.rpc("append_message", {
    p_session_id: sessionId,
    p_role: role,
    p_content: content,
    p_tokens: tokens,
  });
  if (error) {
    throw error instanceof Error
      ? error
      : new Error(`append_message RPC failed: ${String(error)}`);
  }
  return data as AppendMessageResult;
}

// -----------------------------------------------------------------------------
// listSessions — sidebar conversation list (RPC: public.list_user_sessions)
// -----------------------------------------------------------------------------

/**
 * Narrow Supabase-like client for `listSessions`. Mirrors the
 * `EscalationsSupabaseLike` / `ProductsSupabaseLike` structural-type pattern:
 * we only depend on `.rpc(name, args)` resolving to
 * `{ data: Row[] | null; error: unknown }`, so a ~10-line mock satisfies the
 * contract in tests without the real `@supabase/supabase-js` builder chain.
 */
export interface ListSessionsSupabaseLike {
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: ListSessionRow[] | null; error: unknown }>;
}

/** Raw row returned by the `list_user_sessions` RPC. */
export interface ListSessionRow {
  session_id: string;
  title: string | null;
  updated_at: string;
  /** When the session was pinned (NULL = not pinned). Migration 0021. */
  pinned_at: string | null;
}

/** Normalized session summary the (future) sidebar consumes. */
export interface ListedSession {
  id: string;
  title: string;
  updatedAt: string;
  /** Whether the conversation is pinned to the "Fijados" section. */
  pinned: boolean;
}

/**
 * List a device's past conversations, most-recent-first.
 *
 * Calls the `list_user_sessions` SECURITY DEFINER RPC (migration 0018), which
 * filters `chat_sessions` by `device_id` and falls back to the Spanish
 * `'Chat sin título'` label for rows with a NULL/empty title. This client-side
 * guard re-applies the same fallback so the contract holds even if the RPC is
 * swapped or the row shape changes.
 *
 * @param supabase  Supabase client (service-role in the API route).
 * @param deviceId  Stable browser UUID from localStorage.
 * @returns         Sessions ordered by `pinned_at DESC NULLS LAST`,
 *                  then `updated_at DESC`; `[]` when none.
 */
export async function listSessions(
  supabase: ListSessionsSupabaseLike,
  deviceId: string,
): Promise<ListedSession[]> {
  const { data, error } = await supabase.rpc("list_user_sessions", {
    p_device_id: deviceId,
  });
  if (error) {
    throw error instanceof Error
      ? error
      : new Error(`list_user_sessions RPC failed: ${String(error)}`);
  }
  const rows = (data ?? []) as ListSessionRow[];
  return rows.map((row) => ({
    id: String(row.session_id),
    title:
      row.title && row.title.trim().length > 0 ? row.title : "Chat sin título",
    updatedAt: row.updated_at,
    pinned: row.pinned_at !== null && row.pinned_at !== undefined,
  }));
}

// -----------------------------------------------------------------------------
// renameSession / setSessionPinned — rename + pin/unpin a conversation
// -----------------------------------------------------------------------------

/**
 * Narrow Supabase-like client for the rename/pin write helpers. Same contract
 * as `ListSessionsSupabaseLike`, but the RPC resolves to a single boolean row
 * (the `rename_session` / `set_session_pinned` RPCs return `true` on a match)
 * rather than an array.
 */
export interface SessionWriteSupabaseLike {
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: boolean | null; error: unknown }>;
}

/**
 * Rename a conversation's title (migration 0021 `rename_session` RPC).
 *
 * The RPC is ownership-gated by `device_id` (its UPDATE has
 * `WHERE session_id = p_session_id AND device_id = p_device_id`), so this
 * returns `false` when the session does not exist OR belongs to another
 * device. Throws on a DB error (so the route maps it to 500).
 *
 * @param supabase  Supabase client (service-role in the API route).
 * @param sessionId The owning session id.
 * @param deviceId  Stable browser UUID from localStorage.
 * @param title     The new display title (already trimmed/non-empty by the
 *                  API route's zod validation).
 * @returns         `true` if a matching row was renamed, `false` otherwise.
 */
export async function renameSession(
  supabase: SessionWriteSupabaseLike,
  sessionId: string,
  deviceId: string,
  title: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("rename_session", {
    p_session_id: sessionId,
    p_title: title,
    p_device_id: deviceId,
  });
  if (error) {
    throw error instanceof Error
      ? error
      : new Error(`rename_session RPC failed: ${String(error)}`);
  }
  return data === true;
}

/**
 * Pin or unpin a conversation (migration 0021 `set_session_pinned` RPC).
 *
 * Same device_id ownership gate as `renameSession` — returns `false` when the
 * session does not exist or belongs to another device. Throws on a DB error.
 *
 * @param supabase  Supabase client (service-role in the API route).
 * @param sessionId The owning session id.
 * @param deviceId  Stable browser UUID from localStorage.
 * @param pinned    `true` stamps `pinned_at = now()`, `false` clears it.
 * @returns         `true` if a matching row was updated, `false` otherwise.
 */
export async function setSessionPinned(
  supabase: SessionWriteSupabaseLike,
  sessionId: string,
  deviceId: string,
  pinned: boolean,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("set_session_pinned", {
    p_session_id: sessionId,
    p_pinned: pinned,
    p_device_id: deviceId,
  });
  if (error) {
    throw error instanceof Error
      ? error
      : new Error(`set_session_pinned RPC failed: ${String(error)}`);
  }
  return data === true;
}

// -----------------------------------------------------------------------------
// loadRecentMessages — re-export from @/lib/context
// -----------------------------------------------------------------------------

/**
 * Re-export of `loadRecentMessages` from `@/lib/context`. The chat route
 * imports all three context helpers from `@/lib/sessions` (this module)
 * so its import list is short. Re-exporting (not re-implementing) means
 * the loader's contract lives in one place; a future change to the
 * query shape is a single-file edit — and direct re-export preserves
 * function identity (so `loadRecentMessages` here IS the same function
 * object as `loadRecentMessages` in `@/lib/context`, not a wrapper).
 */
export { loadRecentMessages } from "@/lib/context";
