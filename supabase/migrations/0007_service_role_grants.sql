-- =============================================================================
-- Migration: 0007_service_role_grants.sql
-- =============================================================================
-- Description: Grants explicit permissions to `service_role` on every object
--              in the `public` schema. Solves the "permission denied for table
--              chat_sessions" error reported after the initial migration push.
--
-- Root cause
-- ----------
-- `CREATE TABLE` does NOT automatically grant privileges to `service_role` on
-- Supabase. The role exists, but its grant table starts empty. RLS only kicks
-- in AFTER a GRANT exists — without one, even a service_role caller hits
-- `42501 insufficient_privilege` before RLS is ever evaluated. Each migration
-- 0001–0006 created tables, indexes, and policies, but nobody granted the
-- `service_role` to use them. The first INSERT (chat session creation) failed
-- and so did every other write path.
--
-- Fix
-- ---
-- One bulk grant on every existing object in `public`, plus `ALTER DEFAULT
-- PRIVILEGES` so any future object (table/sequence/function) created by a
-- later migration is automatically grantable to `service_role` without
-- remembering to add a GRANT clause. Together these two statements cover
-- current and future schema objects without per-table boilerplate.
--
-- Why ALL and not narrower grants
-- --------------------------------
-- `service_role` is the backend's admin identity — it BYPASSRLSes every
-- policy and is only ever used from server-side code paths (env.ts + the
-- supabase factory in src/lib/supabase.ts). The principle of least privilege
-- applies to user-facing roles (`anon`, `authenticated`), not to the server.
-- Narrowing to SELECT/INSERT/UPDATE/DELETE would force every future table to
-- re-decide which CRUD verbs the backend needs — a recipe for the next
-- 42501. ALL here matches Supabase's own convention for the role.
--
-- Idempotency
-- -----------
-- GRANT statements are idempotent in Postgres — running this migration twice
-- is a no-op, which makes it safe to re-apply if the original push missed it.
-- `ALTER DEFAULT PRIVILEGES` is also idempotent (it replaces the prior
-- default for matching (role, schema) pairs).
-- =============================================================================

GRANT ALL ON ALL TABLES    IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES    TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;
