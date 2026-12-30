-- ============================================================================
-- Migration: 0011_phase3_data_tools
-- Change:    Phase 3 — expand the tool surface (store data via tools)
-- Task:      plan.md Phase 3 — 8 new tools backed by Supabase RPCs
--
-- Creates 8 SECURITY DEFINER functions, one per Phase 3 tool:
--   1. get_product(p_product_id bigint)            -> products (by id)
--   2. check_stock(p_product_id bigint, p_name text) -> stock level(s)
--   3. compare_products(p_ids bigint[])           -> products (by id list)
--   4. get_order_status(p_order_id text)          -> orders (status)
--   5. get_order_details(p_order_id text)         -> orders + items_jsonb
--   6. search_store_policies(p_query text)        -> business_rules (ILIKE)
--   7. get_customer_context(p_device_id text)     -> jsonb (orders + prefs)
--   8. calculate_quote(p_items jsonb)             -> jsonb (price engine)
--
-- Security note (IMPORTANT):
--   These functions read `orders` and `user_preferences`, which contain
--   customer data. They are EXECUTEd only from the server chat route via the
--   service-role key, never from the browser. To avoid publicly exposing
--   order/customer data, each function REVOKES EXECUTE FROM PUBLIC and
--   GRANTs only to `service_role` (the chat route's role). Products and
--   business_rules are also scoped to service_role for consistency — the
--   only caller is the server route.
--
-- Idempotent: CREATE OR REPLACE FUNCTION + idempotent REVOKE/GRANT.
-- Id types match the real schema: products.id and orders.id are bigint
-- (migrations 0001), NOT uuid.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. get_product
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_product(p_product_id bigint)
RETURNS TABLE (
  id bigint,
  nombre text,
  categoria text,
  precio numeric,
  stock integer,
  fecha_ingreso date,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    p.id, p.nombre, p.categoria, p.precio, p.stock,
    p.fecha_ingreso, p.created_at, p.updated_at
  FROM public.products p
  WHERE p.id = p_product_id
$function$;

REVOKE EXECUTE ON FUNCTION public.get_product(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product(bigint) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. check_stock (by id OR by name; at least one selector required by caller)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_stock(
  p_product_id bigint DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS TABLE (
  id bigint,
  nombre text,
  categoria text,
  stock integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    p.id, p.nombre, p.categoria, p.stock
  FROM public.products p
  WHERE
    ((p_product_id IS NOT NULL AND p.id = p_product_id)
     OR (p_name IS NOT NULL AND unaccent(p.nombre) ILIKE '%' || unaccent(p_name) || '%'))
    AND NOT (p_product_id IS NULL AND p_name IS NULL)
$function$;

REVOKE EXECUTE ON FUNCTION public.check_stock(bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_stock(bigint, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. compare_products (by id list, up to 10 enforced by Zod at the app layer)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compare_products(p_ids bigint[])
RETURNS TABLE (
  id bigint,
  nombre text,
  categoria text,
  precio numeric,
  stock integer,
  fecha_ingreso date,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    p.id, p.nombre, p.categoria, p.precio, p.stock,
    p.fecha_ingreso, p.created_at, p.updated_at
  FROM public.products p
  WHERE p.id = ANY(p_ids)
$function$;

REVOKE EXECUTE ON FUNCTION public.compare_products(bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compare_products(bigint[]) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. get_order_status (orders.status by id; id is bigint, cast from text)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_order_status(p_order_id text)
RETURNS TABLE (
  id bigint,
  session_id text,
  total numeric,
  estado text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    o.id, o.session_id, o.total, o.estado, o.created_at
  FROM public.orders o
  WHERE o.id = p_order_id::bigint
$function$;

REVOKE EXECUTE ON FUNCTION public.get_order_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_status(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 5. get_order_details (order + items_jsonb by id)
--    NOTE: there is NO separate order_items table; line items live in
--    orders.items_jsonb. The app parses items_jsonb into OrderItem[].
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_order_details(p_order_id text)
RETURNS TABLE (
  id bigint,
  session_id text,
  items_jsonb jsonb,
  total numeric,
  estado text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    o.id, o.session_id, o.items_jsonb, o.total, o.estado, o.created_at
  FROM public.orders o
  WHERE o.id = p_order_id::bigint
$function$;

REVOKE EXECUTE ON FUNCTION public.get_order_details(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_details(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. search_store_policies (business_rules, ILIKE over clave/descripcion/json)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_store_policies(p_query text)
RETURNS TABLE (
  id bigint,
  clave text,
  valor_json jsonb,
  descripcion text,
  vigente_desde date,
  vigente_hasta date
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    b.id, b.clave, b.valor_json, b.descripcion, b.vigente_desde, b.vigente_hasta
  FROM public.business_rules b
  WHERE b.active = true
    AND (
      unaccent(b.clave) ILIKE '%' || unaccent(p_query) || '%'
      OR (b.descripcion IS NOT NULL AND unaccent(b.descripcion) ILIKE '%' || unaccent(p_query) || '%')
      OR b.valor_json::text ILIKE '%' || unaccent(p_query) || '%'
    )
  ORDER BY b.vigente_desde DESC
$function$;

REVOKE EXECUTE ON FUNCTION public.search_store_policies(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_store_policies(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 7. get_customer_context (recent orders + saved preferences, as jsonb)
--    NOTE: there is NO profiles/customers table. Customer identity is the
--    session_id; device_id is mapped onto session_id. If a profile table is
--    added later, extend this function without changing its jsonb contract.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_customer_context(p_device_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'recent_orders', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
        'id', o.id,
        'session_id', o.session_id,
        'items_jsonb', o.items_jsonb,
        'total', o.total,
        'estado', o.estado,
        'created_at', o.created_at
      ) ORDER BY o.created_at DESC)
      FROM public.orders o
      WHERE o.session_id = p_device_id
      LIMIT 5), '[]'::jsonb),
    'preferences', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('clave', up.clave, 'valor', up.valor))
      FROM public.user_preferences up
      WHERE up.session_id = p_device_id), '[]'::jsonb)
  )
$function$;

REVOKE EXECUTE ON FUNCTION public.get_customer_context(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_context(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 8. calculate_quote (price engine — NO payment)
--    Input: jsonb array of { product_id: bigint, qty: int }.
--    Rules (documented for review):
--      subtotal = sum(precio * qty) from the catalog
--      tax (IVA) = 21% of subtotal
--      shipping = 0 when subtotal >= 50000 ARS, else flat 5000 ARS
--      total    = subtotal + tax + shipping
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.calculate_quote(p_items jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH input_items AS (
    SELECT
      (item->>'product_id')::bigint AS product_id,
      COALESCE((item->>'qty')::int, 1) AS qty
    FROM jsonb_array_elements(p_items) AS t(item)
  ),
  priced AS (
    SELECT
      i.product_id,
      i.qty,
      p.nombre,
      p.precio,
      (p.precio * i.qty) AS line_total
    FROM input_items i
    LEFT JOIN public.products p ON p.id = i.product_id
  ),
  totals AS (
    SELECT
      COALESCE(SUM(line_total), 0) AS subtotal,
      COALESCE(SUM(line_total), 0) * 0.21 AS tax
    FROM priced
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
        'product_id', product_id,
        'nombre', nombre,
        'qty', qty,
        'unit_price', precio,
        'line_total', line_total
      )) FROM priced), '[]'::jsonb),
    'subtotal', (SELECT subtotal FROM totals),
    'tax', (SELECT tax FROM totals),
    'shipping', CASE WHEN (SELECT subtotal FROM totals) >= 50000 THEN 0 ELSE 5000 END,
    'total', (SELECT subtotal + tax FROM totals)
            + CASE WHEN (SELECT subtotal FROM totals) >= 50000 THEN 0 ELSE 5000 END
  )
$function$;

REVOKE EXECUTE ON FUNCTION public.calculate_quote(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.calculate_quote(jsonb) TO service_role;
