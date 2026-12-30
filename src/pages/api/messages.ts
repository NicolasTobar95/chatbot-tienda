/**
 * GET /api/messages — load a past conversation's message history.
 *
 * Feature: selecting a past conversation in the sidebar must show its full
 * history instead of just the greeting. This is the thin read boundary the
 * `ChatConversation` component calls on mount to seed the thread.
 *
 * Security (ownership)
 * --------------------
 * A client can only read a session's history if it proves ownership:
 *   - the session row's `device_id` matches the request `device_id`, OR
 *   - the requested `session_id` equals the `chat_session_id` cookie
 *     (the browser's own current session).
 * Any other case returns `{ messages: [] }` so a cross-device read never
 * leaks history.
 *
 * Response shape:
 *   { messages: { id: string; role: "user" | "assistant"; content: string;
 *                 created_at?: string }[] }
 */

import type { APIRoute } from "astro";
import { getServerSupabase } from "@/lib/supabase";
import { loadRecentMessages } from "@/lib/context";
import {
  loadState,
  type StateSupabaseLike,
} from "@/lib/conversation-state";
import { normalizeCart } from "@/lib/schemas";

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
  const sessionId = ctx.url.searchParams.get("session_id") ?? "";
  const deviceId = ctx.url.searchParams.get("device_id") ?? "";

  // No session id → nothing to load. Keep the client on the greeting.
  if (!sessionId) {
    return jsonResponse({ messages: [] }, { status: 200 });
  }

  const supabase = getServerSupabase();

  try {
    // Ownership probe: does this session belong to this device (or is it
    // the browser's own current session cookie)?
    const result = await supabase
      .from("chat_sessions")
      .select("device_id")
      .eq("session_id", sessionId)
      .maybeSingle();
    const row = (result?.data ?? null) as { device_id?: string | null } | null;
    const cookieSessionId = ctx.cookies.get("chat_session_id")?.value;
    const allowed =
      row?.device_id === deviceId || sessionId === cookieSessionId;

    if (!allowed) {
      // Not the owner — return [] (never leak another device's history).
      return jsonResponse({ messages: [] }, { status: 200 });
    }

    const rows = await loadRecentMessages(
      supabase as unknown as Parameters<typeof loadRecentMessages>[0],
      sessionId,
    );
    const messages = rows.map((r) => ({
      id: String(r.id),
      role: r.role,
      content: r.content,
      created_at: r.created_at,
    }));

    // Load the persisted per-conversation cart so the client can restore the
    // CartPanel when a past conversation is reopened. `loadState` is
    // non-fatal — it falls back to `DEFAULT_STATE` (empty cart) on error.
    const state = await loadState(
      supabase as unknown as StateSupabaseLike,
      sessionId,
    );
    const cart = normalizeCart(state?.state.cart ?? []);

    return jsonResponse({ messages, cart }, { status: 200 });
  } catch (err) {
    console.error("[api/messages] load failed:", err);
    return jsonResponse({ messages: [] }, { status: 200 });
  }
};