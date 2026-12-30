-- ============================================================================
-- Migration: 0002_enums_indexes_rls
-- Change:    epic1-infrastructure-and-data
-- Task:      TASK-EPIC1-001 — Supabase Schema & RLS
-- Spec:      EPIC1-SCHEMA-002 (enums, UTF-8 byte-faithful accents),
--            EPIC1-SCHEMA-003 (indexes incl. pg_trgm trigram),
--            EPIC1-SCHEMA-004 (RLS with auth.uid() ownership pattern)
--
-- Adds:
--   1. Three enum types (categoria_producto, business_rule_type, order_status)
--      per spec AC — even where the underlying column is plain text in 0001
--      (see apply-progress "Deviations from Spec").
--   2. Indexes for the documented query patterns:
--        - GIN trigram on products.nombre  (ILIKE acceleration, spec AC)
--        - BTree on products.categoria / precio / stock  (orchestrator brief)
--        - Partial index on business_rules(active)  (spec AC)
--        - Composite indexes on chat_sessions / orders for owner + recency
--   3. Row Level Security on every public table with the auth.uid()
--      ownership pattern — NEVER auth.role() (deprecated).
--
-- Idempotency: enums and policies use DO blocks so the file can be re-applied
-- against a partially-migrated local DB. Tables live in 0001 with IF NOT
-- EXISTS, so a fresh `supabase db reset` reproduces the full state.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Required extension: pg_trgm for the GIN trigram index
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ----------------------------------------------------------------------------
-- 1. Enum types  (spec EPIC1-SCHEMA-002)
-- ----------------------------------------------------------------------------

-- categoria_producto: 8 Spanish values, must include 'Tarjetas Gráficas'
-- UTF-8 byte-faithful — Postgres stores enum labels as text and compares
-- byte-for-byte, so accents survive round-trips.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'categoria_producto') THEN
        CREATE TYPE public.categoria_producto AS ENUM (
            'Tarjetas Gráficas',
            'Procesadores',
            'Memorias RAM',
            'Almacenamiento',
            'Motherboards',
            'Fuentes de Alimentación',
            'Gabinetes',
            'Refrigeración'
        );
    END IF;
END
$$;

-- business_rule_type: spec EPIC1-SCHEMA-002
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'business_rule_type') THEN
        CREATE TYPE public.business_rule_type AS ENUM (
            'holiday',
            'discount',
            'policy',
            'promo'
        );
    END IF;
END
$$;

-- order_status: spec EPIC1-SCHEMA-002
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'order_status') THEN
        CREATE TYPE public.order_status AS ENUM (
            'pending',
            'paid',
            'shipped',
            'delivered',
            'cancelled'
        );
    END IF;
END
$$;

COMMENT ON TYPE public.categoria_producto  IS 'Spanish product categories. Includes accented labels (UTF-8 safe).';
COMMENT ON TYPE public.business_rule_type  IS 'Kinds of business rules: holiday windows, discounts, policies, promos.';
COMMENT ON TYPE public.order_status        IS 'Order lifecycle: pending -> paid -> shipped -> delivered; cancelled is terminal.';

-- ----------------------------------------------------------------------------
-- 2. Indexes  (spec EPIC1-SCHEMA-003 + orchestrator brief)
-- ----------------------------------------------------------------------------

-- GIN trigram on products.nombre — accelerates ILIKE '%keyword%' queries
-- in /api/chat. Bitmap Index Scan in the EXPLAIN proves it works
-- (spec scenario: "trigram index accelerates name search").
CREATE INDEX IF NOT EXISTS idx_products_nombre_trgm
    ON public.products
    USING GIN (nombre gin_trgm_ops);

-- BTree on products.categoria — supports category-level filter / facet counts.
CREATE INDEX IF NOT EXISTS idx_products_categoria
    ON public.products (categoria);

-- BTree on products.precio — supports range filters ("cheaper than X").
CREATE INDEX IF NOT EXISTS idx_products_precio
    ON public.products (precio);

-- BTree on products.stock — supports the stock-DESC ordering in /api/chat
-- (orchestrator brief). Also keeps the catalog query off a seq scan once
-- the seed reaches its 249-row canonical count.
CREATE INDEX IF NOT EXISTS idx_products_stock
    ON public.products (stock);

-- Partial index on business_rules WHERE active — shrinks the index because
-- most rule lookups only care about active rules (spec EPIC1-SCHEMA-003).
CREATE INDEX IF NOT EXISTS idx_business_rules_active
    ON public.business_rules (vigente_desde DESC)
    WHERE active = true;

-- Composite index on chat_sessions by owner + recency — supports the
-- "list my recent conversations" query that Epic 6 will add. Composite
-- order: session_id first (selectivity), updated_at DESC for ORDER BY.
CREATE INDEX IF NOT EXISTS idx_chat_sessions_session_updated
    ON public.chat_sessions (session_id, updated_at DESC);

-- Composite index on orders by owner + recency — same pattern as chat_sessions.
CREATE INDEX IF NOT EXISTS idx_orders_session_created
    ON public.orders (session_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Row Level Security
--
-- Pattern (per supabase skill + spec EPIC1-SCHEMA-004):
--   - Public-read tables: ENABLE RLS, SELECT policy TO anon, authenticated
--     USING (true). No INSERT/UPDATE/DELETE policies → service-role only.
--   - Owner-bound tables: ENABLE RLS, full CRUD to authenticated with the
--     ownership predicate `(select auth.uid())::text = session_id` in
--     BOTH USING and WITH CHECK. (SELECT policy is required for UPDATE
--     to return rows; WITH CHECK prevents re-assigning session_id.)
--
-- We DO NOT use auth.role() — it's deprecated and silently true for
-- anonymous sign-ins. We use the explicit `TO <role>` clause.
-- ----------------------------------------------------------------------------

-- products: public read, service-role write
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_public_read ON public.products;
CREATE POLICY products_public_read
    ON public.products
    FOR SELECT
    TO anon, authenticated
    USING (true);

-- (no INSERT/UPDATE/DELETE policies — service_role has BYPASSRLS and is the
-- sole writer. service_role key never reaches the browser; see .env.example.)

-- business_rules: public read, service-role write
ALTER TABLE public.business_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS business_rules_public_read ON public.business_rules;
CREATE POLICY business_rules_public_read
    ON public.business_rules
    FOR SELECT
    TO anon, authenticated
    USING (true);

-- user_preferences: owner isolation
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_preferences_owner_select ON public.user_preferences;
CREATE POLICY user_preferences_owner_select
    ON public.user_preferences
    FOR SELECT
    TO authenticated
    USING ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS user_preferences_owner_insert ON public.user_preferences;
CREATE POLICY user_preferences_owner_insert
    ON public.user_preferences
    FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS user_preferences_owner_update ON public.user_preferences;
CREATE POLICY user_preferences_owner_update
    ON public.user_preferences
    FOR UPDATE
    TO authenticated
    USING ((select auth.uid())::text = session_id)
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS user_preferences_owner_delete ON public.user_preferences;
CREATE POLICY user_preferences_owner_delete
    ON public.user_preferences
    FOR DELETE
    TO authenticated
    USING ((select auth.uid())::text = session_id);

-- chat_sessions: owner isolation
ALTER TABLE public.chat_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chat_sessions_owner_select ON public.chat_sessions;
CREATE POLICY chat_sessions_owner_select
    ON public.chat_sessions
    FOR SELECT
    TO authenticated
    USING ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS chat_sessions_owner_insert ON public.chat_sessions;
CREATE POLICY chat_sessions_owner_insert
    ON public.chat_sessions
    FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS chat_sessions_owner_update ON public.chat_sessions;
CREATE POLICY chat_sessions_owner_update
    ON public.chat_sessions
    FOR UPDATE
    TO authenticated
    USING ((select auth.uid())::text = session_id)
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS chat_sessions_owner_delete ON public.chat_sessions;
CREATE POLICY chat_sessions_owner_delete
    ON public.chat_sessions
    FOR DELETE
    TO authenticated
    USING ((select auth.uid())::text = session_id);

-- orders: owner isolation
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS orders_owner_select ON public.orders;
CREATE POLICY orders_owner_select
    ON public.orders
    FOR SELECT
    TO authenticated
    USING ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS orders_owner_insert ON public.orders;
CREATE POLICY orders_owner_insert
    ON public.orders
    FOR INSERT
    TO authenticated
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS orders_owner_update ON public.orders;
CREATE POLICY orders_owner_update
    ON public.orders
    FOR UPDATE
    TO authenticated
    USING ((select auth.uid())::text = session_id)
    WITH CHECK ((select auth.uid())::text = session_id);

DROP POLICY IF EXISTS orders_owner_delete ON public.orders;
CREATE POLICY orders_owner_delete
    ON public.orders
    FOR DELETE
    TO authenticated
    USING ((select auth.uid())::text = session_id);
