-- ============================================================================
-- Migration: 20260822042647_fix_append_message_upsert_session
-- Change:    Fix append_message RPC to upsert session before inserting message
-- Task:      Fix FK violation when session doesn't exist
-- Spec:      append_message should create session if not exists (EPIC2-MSG-002)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Fix append_message RPC: upsert session before inserting message
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.append_message(
    p_session_id text,
    p_role       text,
    p_content    text,
    p_tokens     integer DEFAULT NULL
)
RETURNS public.chat_messages
LANGUAGE plpgsql
AS $$
DECLARE
    v_inserted public.chat_messages;
BEGIN
    -- 0. Ensure session exists (upsert). This avoids FK violation
    -- when the session doesn't exist yet (first message in a new session).
    INSERT INTO public.chat_sessions (session_id, messages_jsonb, created_at, updated_at)
    VALUES (p_session_id, '[]'::jsonb, now(), now())
    ON CONFLICT (session_id) DO NOTHING;

    -- 1. INSERT new row. CHECK / FK / RLS failures raise here and abort
    --    the whole RPC body (rollback).
    INSERT INTO public.chat_messages (session_id, role, content, tokens)
    VALUES (p_session_id, p_role, p_content, p_tokens)
    RETURNING * INTO v_inserted;

    -- 2. Refresh the denormalized cache: last 20 messages for this
    --    session, ordered oldest → newest. The cache is the read-side
    --    fast path used by the front-end (reconnect) and by any Epic 6
    --    analytics; the source of truth remains chat_messages.
    UPDATE public.chat_sessions AS cs
    SET messages_jsonb = (
        SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.created_at), '[]'::jsonb)
        FROM (
            SELECT id, session_id, role, content, tokens, created_at
            FROM public.chat_messages
            WHERE session_id = p_session_id
            ORDER BY created_at DESC
            LIMIT 20
        ) AS m
    ),
    updated_at = now()
    WHERE cs.session_id = p_session_id;

    RETURN v_inserted;
END;
$$;