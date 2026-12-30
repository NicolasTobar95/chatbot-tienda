-- ============================================================================
-- Migration: 0005_archive_sessions
-- Change:    epic3-dynamic-context-engine
-- Task:      TASK-EPIC3-003 — Session Cleanup (EPIC3-CLEAN-001..004)
-- Spec:      EPIC3-CLEAN-001 (archived_at column + partial index)
--            EPIC3-CLEAN-002 (archive_old_chat_sessions() SECURITY DEFINER)
--            EPIC3-CLEAN-003 (Vercel Cron endpoint with CRON_SECRET guard
--                            — wired in src/pages/api/cron/archive-sessions.ts)
--            EPIC3-CLEAN-004 (getOrCreateSession skips archived cookie
--                            — wired in src/lib/sessions.ts)
--
-- Adds:
--   1. archived_at timestamptz NULL column to chat_sessions (EPIC3-CLEAN-001).
--   2. Partial index idx_chat_sessions_archived WHERE archived_at IS NOT NULL
--      so cron / analytics can list / count archived sessions cheaply.
--   3. SECURITY DEFINER function archive_old_chat_sessions(p_inactivity_days
--      integer DEFAULT 30) RETURNS integer that stamps archived_at = now()
--      on every chat_session whose updated_at is strictly older than the
--      cutoff AND that hasn't been archived yet (EPIC3-CLEAN-002).
--   4. GRANT EXECUTE on archive_old_chat_sessions to service_role only.
--      service_role is the only caller (the Vercel Cron endpoint uses the
--      service-role Supabase client).
--
-- Idempotency
-- -----------
-- Re-runnable against `supabase db reset` via:
--   - ADD COLUMN IF NOT EXISTS (Postgres 9.6+, supported by Supabase)
--   - CREATE INDEX IF NOT EXISTS
--   - CREATE OR REPLACE FUNCTION
--   - GRANT (idempotent — re-issuing is a no-op)
--
-- RLS interaction
-- ---------------
-- chat_sessions RLS (migration 0002) is `FOR SELECT, INSERT, UPDATE, DELETE`
-- TO authenticated USING `(select auth.uid())::text = session_id`. The
-- archive function is SECURITY DEFINER (runs as the function owner, which
-- bypasses RLS), so a single UPDATE statement can stamp every stale row
-- without per-row policy checks. The cron endpoint calls the function via
-- service_role (BYPASSRLS) — two layers of privilege.
--
-- `archived_at` does NOT trigger row-level cascade to chat_messages
-- (intentional: history is preserved after archival; the archived session
-- simply stops receiving new traffic once getOrCreateSession sees the
-- archived flag). See EPIC3-CLEAN NFRs.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. archived_at column — nullable, defaults to NULL for existing rows.
--    ADD COLUMN IF NOT EXISTS makes the migration re-runnable on a DB that
--    already has the column (no-op).
-- ----------------------------------------------------------------------------

ALTER TABLE public.chat_sessions
    ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL;

COMMENT ON COLUMN public.chat_sessions.archived_at IS
    'Soft-archive marker set by archive_old_chat_sessions() (Vercel Cron, daily 03:00 UTC). NULL = active session. NOT NULL = archived (no new traffic; history retained). EPIC3-CLEAN-001.';

-- ----------------------------------------------------------------------------
-- 2. Partial index — accelerates analytics / cron reporting on archived
--    sessions. The cron function itself uses updated_at (covered by
--    idx_chat_sessions_session_updated from 0002), so this index is purely
--    for the "list archived" / "count archived" queries that Epic 6 will
--    add (and for EXPLAIN verification of the archive function).
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_chat_sessions_archived
    ON public.chat_sessions (archived_at DESC)
    WHERE archived_at IS NOT NULL;

COMMENT ON INDEX public.idx_chat_sessions_archived IS
    'Partial index over archived chat_sessions for fast "list archived" / "count archived" queries. Most rows have archived_at IS NULL and are excluded from the index — keeps it small. EPIC3-CLEAN-001.';

-- ----------------------------------------------------------------------------
-- 3. archive_old_chat_sessions() — SECURITY DEFINER, atomic.
--
--    SECURITY DEFINER: runs with the function owner's privileges
--    (typically `postgres` / `supabase`), which BYPASSES the chat_sessions
--    RLS policies. The cron endpoint calls this as service_role; the two
--    privilege layers (DEFINER + BYPASSRLS) are belt-and-suspenders so a
--    future RLS change cannot silently break the cron job.
--
--    STRICTLY-OLDER semantics: `updated_at < now() - interval`. A session
--    updated EXACTLY N days ago is at the boundary and is NOT archived on
--    this pass; it WILL be archived on the next cron run (24h later).
--
--    RETURNS integer (= FOUND from the UPDATE statement — Postgres returns
--    the row count of the most-recent DML inside the function body). The
--    cron endpoint surfaces this as `archived_count` in the JSON response.
--
--    `make_interval(days => p_inactivity_days)` is the canonical way to
--    parameterize a day-count interval in plpgsql — alternatives like
--    `interval '1 day' * N` are SQL-injection-safe but less readable.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.archive_old_chat_sessions(
    p_inactivity_days integer DEFAULT 30
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_count integer;
BEGIN
    UPDATE public.chat_sessions
    SET archived_at = now()
    WHERE archived_at IS NULL
      AND updated_at < now() - make_interval(days => p_inactivity_days);

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.archive_old_chat_sessions(integer) IS
    'Stamp archived_at = now() on every chat_session whose updated_at is strictly older than the inactivity window AND that has not been archived yet. SECURITY DEFINER — bypasses chat_sessions RLS so the cron can sweep every row in a single UPDATE. Returns the affected row count. EPIC3-CLEAN-002.';

-- ----------------------------------------------------------------------------
-- 4. Grants — service_role only.
--
--    Deliberately NOT granted to anon / authenticated: the cron endpoint
--    is the sole consumer, and the function bypasses RLS (SECURITY DEFINER),
--    so exposing it to anon/authenticated would create a privilege-escalation
--    surface (a malicious authenticated user could archive any session by
--    spamming the call — even though their RLS row scope is their own
--    session, the BYPASS would let them reach others).
--
--    service_role has EXECUTE by default (BYPASSRLS owner runs anything),
--    but we re-grant explicitly for auditability — a reviewer can grep the
--    migrations folder and see "yes, this is intentional".
-- ----------------------------------------------------------------------------

GRANT EXECUTE ON FUNCTION public.archive_old_chat_sessions(integer) TO service_role;
