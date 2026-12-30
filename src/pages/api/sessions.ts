/**
 * GET /api/sessions — sidebar conversation list for a device.
 *
 * Thin read boundary that calls `listSessions` (from `@/lib/sessions`)
 * server-side using the service-role client, so the browser never sees a
 * Supabase anon key and the `list_user_sessions` SECURITY DEFINER RPC
 * (migration 0018) is the only read path. The client (`ChatShell`) calls
 * this with `?device_id=<localStorage uuid>` and renders the result in the
 * `Sidebar`.
 *
 * Response shape:
 *   { conversations: { id: string; title: string; updatedAt: string }[] }
 *
 * The `id` is the conversation's `session_id` (UUID) — the value the client
 * feeds straight into `useChat`'s id to switch the active conversation.
 */

import type { APIRoute } from "astro";
import { getServerSupabase } from "@/lib/supabase";
import {
  backfillSessionDevice,
  listSessions,
  renameSession,
  setSessionPinned,
  type SessionWriteSupabaseLike,
} from "@/lib/sessions";
import { SessionUpdateSchema } from "@/lib/schemas";

export const prerender = false;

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

export const GET: APIRoute = async (ctx) => {
  const deviceId = ctx.url.searchParams.get("device_id") ?? "";

  // No device → nothing to list. Returning [] keeps the sidebar empty
  // rather than erroring on an anonymous/legacy client.
  if (!deviceId) {
    return jsonResponse({ conversations: [] }, { status: 200 });
  }

  try {
    // `getServerSupabase()` returns the real `@supabase/supabase-js` client
    // whose `rpc()` yields a `PostgrestFilterBuilder` (a PromiseLike, not the
    // exact `Promise<{data,error}>` shape `listSessions` is typed against).
    // The builder resolves identically, so we narrow the call site.
    const supabase = getServerSupabase() as unknown as Parameters<
      typeof listSessions
    >[0];

    // backfill the current cookie session's device_id so a session
    // created before device tracking still shows in the sidebar. Uses the
    // service-role client so the UPDATE works regardless of RLS.
    const cookieSessionId = ctx.cookies.get("chat_session_id")?.value;
    if (cookieSessionId && cookieSessionId.length > 0) {
      await backfillSessionDevice(supabase, cookieSessionId, deviceId);
    }

    const conversations = await listSessions(supabase, deviceId);
    return jsonResponse({ conversations }, { status: 200 });
  } catch (err) {
    console.error("[api/sessions] list failed:", err);
    return jsonResponse(
      { error: "internal_error", message: "Failed to list sessions." },
      { status: 500 },
    );
  }
};

/**
 * PATCH /api/sessions — rename and/or pin/unpin a conversation.
 *
 * Body (`SessionUpdateSchema`): `{ session_id, device_id, title?, pinned? }`.
 * Both identity fields are required (`device_id` is the ownership gate the
 * RPCs enforce); `title` and `pinned` are optional and applied in order, so
 * a single request can rename, toggle pin, or do both.
 *
 * Result shape (documented in the header above):
 *   { ok: true, session: { id, title, pinned } }
 *
 * Decision on `pinned` when only `title` is sent: the response's `pinned`
 * reflects the pin state we applied/kept. When only a rename happened, we
 * re-read the row's current `pinned_at` via `listSessions` so the response
 * reports the true persisted state (not an assumption). This keeps the
 * client's optimistic update in sync without an extra dedicated fetch.
 */
export const PATCH: APIRoute = async (ctx) => {
  let body: unknown;
  try {
    body = await ctx.request.json();
  } catch {
    return jsonResponse({ error: "bad_request" }, { status: 400 });
  }

  const parsed = SessionUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "bad_request" }, { status: 400 });
  }

  const { session_id, device_id, title, pinned } = parsed.data;

  // Ownership: every write RPC requires a device id. Already guaranteed by
  // the schema, but an explicit guard documents the contract.
  if (!device_id) {
    return jsonResponse({ error: "bad_request" }, { status: 400 });
  }

  try {
    const supabase = getServerSupabase() as unknown as SessionWriteSupabaseLike;

    // Execute the partial updates in order (rename, then pin). Each RPC is
    // ownership-gated by `device_id`; a `false` result means no row matched
    // for this device → 404.
    if (title !== undefined) {
      const renamed = await renameSession(supabase, session_id, device_id, title);
      if (!renamed) {
        return jsonResponse({ error: "session_not_found" }, { status: 404 });
      }
    }
    if (pinned !== undefined) {
      const updated = await setSessionPinned(supabase, session_id, device_id, pinned);
      if (!updated) {
        return jsonResponse({ error: "session_not_found" }, { status: 404 });
      }
    }

    // Re-read the persisted row so the response always reflects the real
    // state — in particular, `pinned` when only a title was sent (the PATCH
    // leaves `pinned_at` at its previous value).
    // Se busca por id: la conversación editada no siempre es la primera de la lista.
    const sessions = await listSessions(
      supabase as unknown as Parameters<typeof listSessions>[0],
      device_id,
    );
    const listed = sessions.find((s) => s.id === session_id);

    if (!listed) {
      return jsonResponse({ error: "session_not_found" }, { status: 404 });
    }

    return jsonResponse(
      {
        ok: true,
        session: {
          id: listed.id,
          title: listed.title,
          pinned: listed.pinned,
        },
      },
      { status: 200 },
    );
  } catch (err) {
    console.error("[api/sessions] update failed:", err);
    return jsonResponse({ error: "internal_error" }, { status: 500 });
  }
};

/** Any other method is unsupported — advertise PATCH + GET. */
export const ALL: APIRoute = async () =>
  jsonResponse({ error: "method_not_allowed" }, {
    status: 405,
    headers: { allow: "PATCH, GET" },
  });
