-- ============================================================================
-- Migration: 0006_rls_hardening
-- Change:    epic3-dynamic-context-engine
-- Task:      TASK-EPIC3-004 — RLS Hardening
-- Spec:      EPIC3-RLS-001 (chat_messages append-only for authenticated)
--            EPIC3-RLS-002 (chat_sessions SELECT/UPDATE-only for authenticated)
--
-- Tightens the RLS policy surface so the source-of-truth for chat history
-- (chat_messages) and the per-session container (chat_sessions) can only be
-- mutated through the controlled server-side paths.
--
-- chat_messages (EPIC3-RLS-001):
--   Before: owner_isolation FOR ALL (UPDATE + DELETE allowed for authenticated)
--   After:  owner_isolation FOR SELECT, INSERT only
--           → UPDATE / DELETE denied at the policy layer (per Postgres docs,
--             "if no policy exists for a given operation, that operation is
--             denied" — the absence of an UPDATE/DELETE policy is the
--             enforcement mechanism)
--           → append_message() RPC's INSERT path still works (RPC is called
--             as authenticated; the RPC itself runs SECURITY INVOKER so the
--             caller's RLS applies; the INSERT into chat_messages is
--             permitted because session_id matches auth.uid())
--
-- chat_sessions (EPIC3-RLS-002):
--   Before: chat_sessions_owner_select / insert / update / delete (full CRUD,
--           four named policies from migration 0002)
--   After:  owner_isolation FOR SELECT, UPDATE only (single combined policy)
--           → INSERT / DELETE denied for authenticated users
--           → getOrCreateSession (server-side, service_role) creates rows
--             via BYPASSRLS — INSERT remains functional for the API path
--           → append_message() RPC's UPDATE on messages_jsonb still works
--             (the cache-refresh UPDATE is allowed because session_id
--             matches auth.uid())
--           → archive_old_chat_sessions() (SECURITY DEFINER, service_role)
--             UPDATE on archived_at still works via BYPASSRLS
--
-- Service role retains BYPASSRLS — cron archive and any analytics queries
-- bypass RLS for free. The service-role key never reaches the browser bundle
-- (see src/lib/env.ts + .env.example).
--
-- Why this matters
-- ----------------
-- chat_messages is the source of truth for conversation history. Allowing
-- authenticated users to UPDATE or DELETE their own messages would let them
-- rewrite history, which breaks the audit trail and the assistant's context
-- reconstruction. Locking the policy surface makes the append-only invariant
-- enforceable at the database layer, not just in application code.
--
-- chat_sessions DELETE is reserved for service_role archive / cleanup
-- (see TASK-EPIC3-003, 0005_archive_sessions.sql). chat_sessions INSERT is
-- reserved for getOrCreateSession (server-side, service_role, BYPASSRLS).
-- Exposing DELETE through the user client would risk accidental
-- mass-deletion; user-driven INSERT would let clients mint rows that
-- bypass the server-side cookie/session lifecycle.
--
-- Idempotency
-- -----------
-- DROP POLICY IF EXISTS is idempotent (no-op when the policy is absent).
-- ALTER TABLE ... ENABLE ROW LEVEL SECURITY is idempotent (no-op when RLS
-- is already on). The migration is re-runnable against `supabase db reset`
-- or a partial-state local DB.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- chat_messages — replace FOR ALL owner_isolation with FOR SELECT, INSERT
-- ----------------------------------------------------------------------------

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS owner_isolation ON public.chat_messages;

-- Separate policies for SELECT and INSERT (comma in FOR not supported)
CREATE POLICY owner_isolation_select
    ON public.chat_messages
    FOR SELECT
    TO authenticated
    USING ((select auth.uid())::text = session_id);

CREATE POLICY owner_isolation_insert
    ON public.chat_messages
    FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid())::text = session_id);

-- No UPDATE policy → RLS denies UPDATE for authenticated users
-- No DELETE policy → RLS denies DELETE for authenticated users
-- service_role retains BYPASSRLS so analytics / admin paths continue to work.

-- ----------------------------------------------------------------------------
-- chat_sessions — collapse 4 named policies into separate FOR SELECT, UPDATE
-- ----------------------------------------------------------------------------

ALTER TABLE public.chat_sessions ENABLE ROW LEVEL SECURITY;

-- Drop the 4 named policies from migration 0002. The user-visible surface
-- was full CRUD; we're collapsing it to SELECT + UPDATE only.
DROP POLICY IF EXISTS chat_sessions_owner_select ON public.chat_sessions;
DROP POLICY IF EXISTS chat_sessions_owner_insert ON public.chat_sessions;
DROP POLICY IF EXISTS chat_sessions_owner_update ON public.chat_sessions;
DROP POLICY IF EXISTS chat_sessions_owner_delete ON public.chat_sessions;

-- The unified name "owner_isolation" matches the chat_messages policy above
-- for symmetry. DROP POLICY IF EXISTS for owner_isolation on chat_sessions
-- is folded in explicitly so the migration reads top-to-bottom: drop old
-- (whatever the name), create new. No-op today because no policy with that
-- name exists on chat_sessions.
DROP POLICY IF EXISTS owner_isolation ON public.chat_sessions;

-- Separate policies for SELECT and UPDATE (comma in FOR not supported)
CREATE POLICY owner_isolation_select
    ON public.chat_sessions
    FOR SELECT
    TO authenticated
    USING ((select auth.uid())::text = session_id);

CREATE POLICY owner_isolation_update
    ON public.chat_sessions
    FOR UPDATE
    TO authenticated
    USING ((select auth.uid())::text = session_id)
    WITH CHECK ((select auth.uid())::text = session_id);

-- No INSERT policy → RLS denies INSERT for authenticated users
--   (getOrCreateSession runs as service_role with BYPASSRLS and is the sole
--    writer for chat_sessions in normal flows)
-- No DELETE policy → RLS denies DELETE for authenticated users
--   (archive_old_chat_sessions runs as service_role with BYPASSRLS)
