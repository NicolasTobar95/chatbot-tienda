-- ============================================================================
-- Migration: 0010_conversation_state
-- Change:    Phase 2 — conversation state machine (recommendation #7, #8).
-- Task:      Add a persisted `conversation_state` jsonb column to
--            `public.chat_sessions` so the API route can load/patch/save a
--            small per-session state object ({ intent, state, stage }) across
--            turns instead of re-interpreting the whole history every request.
--
-- Non-destructive. ADD COLUMN ... DEFAULT '{}'::jsonb backfills existing rows
-- with an empty object without a table rewrite that locks reads for long.
--
-- RLS: chat_sessions already has RLS enabled (migration 0002). Service-role
-- callers (the API route) bypass RLS via BYPASSRLS (migrations 0006/0007),
-- so no new policy is required for the column — it rides on the existing
-- table-level access. The column is read/written only by the service-role
-- client from `@/lib/supabase`.
-- ============================================================================

ALTER TABLE public.chat_sessions
  ADD COLUMN IF NOT EXISTS conversation_state jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.chat_sessions.conversation_state
  IS 'Phase 2 state machine: { intent, state: Record<string,unknown>, stage }. Merged (never overwritten) per turn by the API route.';
