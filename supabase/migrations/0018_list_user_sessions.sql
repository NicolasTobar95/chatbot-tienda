-- ============================================================================
-- Migration: 0018_list_user_sessions
-- Change:    sidebar-conversation-list
-- Task:      Backend capability for the new left sidebar — LIST a device's
--            past conversations (title + date), ordered by recency, so the
--            user can switch between them.
--
-- Spec requirement
-- ----------------
--   Conversations live in `public.chat_sessions`, keyed by `device_id` (a
--   stable browser UUID stored in localStorage — NOT the rotating
--   `session_id`). The sidebar needs (title, updated_at) for each session
--   belonging to a device, most-recent-first.
--
-- Schema addition (additive — mirrors the Phase 5 device-identity work in
-- 0016_device_id_preferences.sql)
-- ----------------------------------------------------------------------------
--   The brief assumed `chat_sessions` already carried `device_id` + `title`.
--   It does NOT: the table (0001 + 0010) only has
--   (id, session_id, messages_jsonb, conversation_state, created_at,
--   updated_at). Following the established additive migration discipline
--   (ADD COLUMN IF NOT EXISTS, mirror 0016), we add the two columns here so
--   the feature has somewhere to live:
--
--     - `device_id` (text, nullable) — the STABLE owner key, matching the
--       Phase 5 identity model already used by user_preferences /
--       escalations. The rotating `session_id` is kept.
--     - `title` (text, nullable) — sidebar display title. NULL/empty falls
--       back to 'Chat sin título' in the RPC.
--     - Index on (device_id) for the list read pattern.
--
--   NOTE / next phase: this migration does NOT populate `device_id` (no
--   legacy source exists, and threading it into session creation would
--   touch the chat route / getOrCreateSession, which this change scope
--   explicitly excludes). Until a follow-up wires device_id population,
--   the RPC returns zero rows for real devices. The columns + RPC + client
--   helper + tests are delivered here as the backend foundation.
--
-- RPC convention (mirrors get_customer_context in 0011 / 0016)
-- ----------------------------------------------------------------------------
--   SECURITY DEFINER + `SET search_path = public` + `REVOKE ... FROM PUBLIC`
--   + `GRANT ... TO service_role`. The API route's client is service_role
--   (BYPASSRLS), so the definer model matches the project's other read RPCs.
--   `LANGUAGE sql STABLE` (read-only, no side effects).
-- ============================================================================

-- 1. Add stable-identity + title columns (additive; legacy rows keep a NULL
--    device_id until a later phase populates them).
ALTER TABLE public.chat_sessions
    ADD COLUMN IF NOT EXISTS device_id text NULL,
    ADD COLUMN IF NOT EXISTS title text NULL;

COMMENT ON COLUMN public.chat_sessions.device_id
    IS 'Stable browser identity (Phase 5 model). Nullable for legacy rows until a follow-up phase threads device_id into session creation.';
COMMENT ON COLUMN public.chat_sessions.title
    IS 'Sidebar display title. NULL/empty falls back to ''Chat sin título'' inside list_user_sessions.';

-- 2. Index for device-scoped list reads (the only access path the sidebar uses).
CREATE INDEX IF NOT EXISTS chat_sessions_device_id_idx
    ON public.chat_sessions (device_id);

-- 3. list_user_sessions RPC — session_id + title + date for a device's
--    sessions, newest first.
--
--    The sidebar needs the STABLE `session_id` (UUID) so selecting a
--    conversation can drive the chat's `useChat` id directly (the client
--    can't read the HttpOnly `chat_session_id` cookie, so it must switch
--    the active conversation by `session_id`, not by the numeric row id).
--
--    `DROP FUNCTION IF EXISTS` first because the return TABLE shape is
--    part of the function signature — `CREATE OR REPLACE` cannot alter the
--    returned columns, so a clean drop/recreate keeps the migration
--    idempotent across re-applies.
DROP FUNCTION IF EXISTS public.list_user_sessions(text);

CREATE FUNCTION public.list_user_sessions(p_device_id text)
RETURNS TABLE (
    session_id  text,
    title       text,
    updated_at  timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
    SELECT
        cs.session_id,
        COALESCE(NULLIF(cs.title, ''), 'Chat sin título'),
        cs.updated_at
    FROM public.chat_sessions cs
    WHERE cs.device_id = p_device_id
    ORDER BY cs.updated_at DESC
$function$;

REVOKE EXECUTE ON FUNCTION public.list_user_sessions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_user_sessions(text) TO service_role;
