-- ============================================================================
-- Migration: 0021_chat_rename_pin
-- Change:    rename-and-pin-chats
-- Task:      Allow the user to RENAME a conversation's title and PIN/UNPIN
--            chats, which appear in a "Fijados" section at the top of the
--            sidebar above the day groups.
--
-- Spec requirement
-- ----------------
--   Conversations live in `public.chat_sessions`, keyed by `device_id` (a
--   stable browser UUID in localStorage — NOT the rotating `session_id`).
--   The sidebar needs two per-conversation capabilities:
--     - rename: set a new display `title` (the `title` column already
--       exists from 0018; it was never editable until now).
--     - pin: flag a conversation so it floats to the top, under "Fijados",
--       and is not repeated in the day groups.
--
-- Schema addition (additive — mirrors 0018's additive discipline)
-- ----------------------------------------------------------------------------
--   `pinned_at` (timestamptz, nullable) is a natural pin flag: NULL = not
--   pinned, non-NULL timestamp = pinned. Using a timestamp (instead of a
--   boolean) records WHEN it was pinned, which lets the pinned section stay
--   in a stable order (most-recently-pinned first) via a DESC index.
--
--   NOTE: a freshly created chat (never pinned) has `pinned_at` NULL and
--   falls through to the normal `updated_at DESC` ordering — pinning is
--   strictly opt-in.
--
-- RPC convention
-- --------------
--   The write RPCs (`rename_session`, `set_session_pinned`) are SECURITY
--   INVOKER (default, like `append_message` in 0004): the API route's
--   client is service_role (BYPASSRLS), so the ONLY ownership boundary is
--   the `WHERE device_id = p_device_id` clause inside each function. A
--   client can never rename/pin a session that does not belong to its
--   `device_id`.
--
--   `list_user_sessions` is re-created SECURITY DEFINER to match its
--   0018 signature (return TABLE is part of the signature — a plain
--   CREATE OR REPLACE cannot add a column, so DROP + CREATE is required,
--   exactly as 0018 documents).
-- ============================================================================

-- 1. Add the pin flag (additive; legacy rows keep a NULL → unpinned).
ALTER TABLE public.chat_sessions
    ADD COLUMN IF NOT EXISTS pinned_at timestamptz NULL;

COMMENT ON COLUMN public.chat_sessions.pinned_at
    IS 'When the conversation was pinned (NULL = not pinned). Pinned chats float to a "Fijados" section at the top of the sidebar.';

-- 2. Index for the "pinned first, then recency" list ordering used by the
--    sidebar. Pinned chats sort to the top (most-recently-pinned first),
--    unpinned chats (NULL) sort last and fall through to `updated_at DESC`.
CREATE INDEX IF NOT EXISTS idx_chat_sessions_device_pinned
    ON public.chat_sessions (device_id, pinned_at DESC NULLS LAST);

-- 3. rename_session RPC — set a conversation's title for a device.
--
--    Ownership-gated by `device_id`: the UPDATE only touches a row whose
--    `device_id` matches the caller's, so one device can never rename
--    another device's chat. Returns true when a row matched (renamed),
--    false when the session does not exist / is not owned by this device.
CREATE OR REPLACE FUNCTION public.rename_session(
    p_session_id text,
    p_title      text,
    p_device_id  text
)
RETURNS boolean
LANGUAGE sql
AS $function$
    UPDATE public.chat_sessions
    SET title = p_title, updated_at = now()
    WHERE session_id = p_session_id
      AND device_id = p_device_id
    RETURNING true
$function$;

REVOKE EXECUTE ON FUNCTION public.rename_session(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rename_session(text, text, text) TO service_role;

-- 4. set_session_pinned RPC — pin/unpin a conversation for a device.
--
--    `p_pinned = true` stamps `pinned_at = now()`; `false` clears it back
--    to NULL. Same device_id ownership gate as rename_session. Returns true
--    when a row matched, false when the session does not exist / is not
--    owned by this device.
CREATE OR REPLACE FUNCTION public.set_session_pinned(
    p_session_id text,
    p_pinned     boolean,
    p_device_id  text
)
RETURNS boolean
LANGUAGE sql
AS $function$
    UPDATE public.chat_sessions
    SET pinned_at = CASE WHEN p_pinned THEN now() ELSE NULL END,
        updated_at = now()
    WHERE session_id = p_session_id
      AND device_id = p_device_id
    RETURNING true
$function$;

REVOKE EXECUTE ON FUNCTION public.set_session_pinned(text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_session_pinned(text, boolean, text) TO service_role;

-- 5. Re-create list_user_sessions to expose `pinned_at` and order pinned
--    chats first.
--
--    The return TABLE shape is part of the function signature — CREATE OR
--    REPLACE cannot add a returned column, so we DROP + recreate (the exact
--    pattern 0018 already documents for this same function). The title
--    fallback ('Chat sin título') and the `device_id` filter are preserved.
--
--    New ordering: pinned chats first (most-recently-pinned DESC), then
--    everything else by recency. A NULL `pinned_at` (unpinned) sorts last
--    and orders purely by `updated_at DESC`, so a freshly created unpinned
--    chat lands in the normal recency position.
DROP FUNCTION IF EXISTS public.list_user_sessions(text);

CREATE FUNCTION public.list_user_sessions(p_device_id text)
RETURNS TABLE (
    session_id  text,
    title       text,
    updated_at  timestamptz,
    pinned_at   timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
    SELECT
        cs.session_id,
        COALESCE(NULLIF(cs.title, ''), 'Chat sin título'),
        cs.updated_at,
        cs.pinned_at
    FROM public.chat_sessions cs
    WHERE cs.device_id = p_device_id
    ORDER BY cs.pinned_at DESC NULLS LAST, cs.updated_at DESC
$function$;

REVOKE EXECUTE ON FUNCTION public.list_user_sessions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_user_sessions(text) TO service_role;