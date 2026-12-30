-- ============================================================================
-- Migration: 0015_update_product_rpcs
-- Change:    Extend product RPCs so the AI receives the enriched columns
--            (sku, marca, descripcion, especificaciones, compatibilidad,
--            rating, imagen_url, recomendado_para) and improve
--            `search_products` matching with the Spanish full-text
--            `search_vector` (migration 0013) while preserving the
--            LIMIT 3 + stock > 0 contract from 0009.
-- Task:      Enriched product CSV load — step 3 (RPC update).
-- Spec:      Requester brief. REPLACE only these 4 functions; others
--            (get_order_status, get_order_details, search_store_policies,
--            get_customer_context, calculate_quote) are untouched.
-- ============================================================================

-- NOTE: the return types change (new enriched columns + id bigint), so a
-- plain CREATE OR REPLACE is rejected (SQLSTATE 42P13). We DROP each
-- function first, then CREATE. GRANTs are re-issued after creation. No other
-- objects depend on these product RPCs.

-- ----------------------------------------------------------------------------
-- 1. search_products — full-text via search_vector, ILIKE fallback, LIMIT 3,
--    stock > 0 preserved. Signature unchanged.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.search_products(text, text, numeric, integer);

CREATE OR REPLACE FUNCTION public.search_products(
  search_query text,
  search_categoria text DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  min_stock integer DEFAULT NULL
)
RETURNS TABLE (
  id bigint,
  sku text,
  nombre text,
  marca text,
  categoria text,
  descripcion text,
  especificaciones text[],
  compatibilidad text,
  precio numeric,
  stock integer,
  rating numeric,
  recomendado_para text,
  imagen_url text,
  fecha_ingreso date,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH q AS (
    SELECT plainto_tsquery('spanish', coalesce(search_query, '')) AS t
  )
  SELECT
    p.id,
    p.sku,
    p.nombre,
    p.marca,
    p.categoria,
    p.descripcion,
    p.especificaciones,
    p.compatibilidad,
    p.precio,
    p.stock,
    p.rating,
    p.recomendado_para,
    p.imagen_url,
    p.fecha_ingreso,
    p.created_at,
    p.updated_at
  FROM public.products p, q
  WHERE
    -- Full-text match when the query yields lexemes; otherwise fall back to
    -- an ILIKE scan over the key text columns. The ILIKE branch also runs
    -- whenever there is no tsvector hit, so `especificaciones` (not folded
    -- into the generated search_vector, see 0013) stays searchable.
    (
      (q.t <> '' AND p.search_vector @@ q.t)
      OR (
        p.nombre ILIKE '%' || coalesce(search_query, '') || '%'
        OR p.marca ILIKE '%' || coalesce(search_query, '') || '%'
        OR p.descripcion ILIKE '%' || coalesce(search_query, '') || '%'
        OR p.especificaciones::text ILIKE '%' || coalesce(search_query, '') || '%'
      )
    )
    -- Exclude out-of-stock products entirely (from 0009).
    AND p.stock > 0
    -- Optional categoria filter (accent-insensitive).
    AND (search_categoria IS NULL OR unaccent(p.categoria) ILIKE '%' || unaccent(search_categoria) || '%')
    -- Optional price filter.
    AND (max_price IS NULL OR p.precio <= max_price)
    -- Optional stock filter.
    AND (min_stock IS NULL OR p.stock >= min_stock)
  ORDER BY
    CASE WHEN q.t <> '' THEN ts_rank(p.search_vector, q.t) ELSE 0 END DESC,
    p.stock DESC,
    p.id ASC
  LIMIT 3;
$function$;

GRANT EXECUTE ON FUNCTION public.search_products(text, text, numeric, integer) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. get_product — extended columns.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_product(bigint);

CREATE OR REPLACE FUNCTION public.get_product(p_product_id bigint)
RETURNS TABLE (
  id bigint,
  sku text,
  nombre text,
  marca text,
  categoria text,
  descripcion text,
  especificaciones text[],
  compatibilidad text,
  precio numeric,
  stock integer,
  rating numeric,
  recomendado_para text,
  imagen_url text,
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
    p.id, p.sku, p.nombre, p.marca, p.categoria, p.descripcion,
    p.especificaciones, p.compatibilidad, p.precio, p.stock, p.rating,
    p.recomendado_para, p.imagen_url,
    p.fecha_ingreso, p.created_at, p.updated_at
  FROM public.products p
  WHERE p.id = p_product_id
$function$;

REVOKE EXECUTE ON FUNCTION public.get_product(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product(bigint) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. check_stock — extended columns (keep original id/nombre/categoria/stock).
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.check_stock(bigint, text);

CREATE OR REPLACE FUNCTION public.check_stock(
  p_product_id bigint DEFAULT NULL,
  p_name text DEFAULT NULL
)
RETURNS TABLE (
  id bigint,
  sku text,
  nombre text,
  marca text,
  categoria text,
  stock integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT
    p.id, p.sku, p.nombre, p.marca, p.categoria, p.stock
  FROM public.products p
  WHERE
    ((p_product_id IS NOT NULL AND p.id = p_product_id)
     OR (p_name IS NOT NULL AND unaccent(p.nombre) ILIKE '%' || unaccent(p_name) || '%'))
    AND NOT (p_product_id IS NULL AND p_name IS NULL)
$function$;

REVOKE EXECUTE ON FUNCTION public.check_stock(bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_stock(bigint, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. compare_products — extended columns.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.compare_products(bigint[]);

CREATE OR REPLACE FUNCTION public.compare_products(p_ids bigint[])
RETURNS TABLE (
  id bigint,
  sku text,
  nombre text,
  marca text,
  categoria text,
  descripcion text,
  especificaciones text[],
  compatibilidad text,
  precio numeric,
  stock integer,
  rating numeric,
  recomendado_para text,
  imagen_url text,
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
    p.id, p.sku, p.nombre, p.marca, p.categoria, p.descripcion,
    p.especificaciones, p.compatibilidad, p.precio, p.stock, p.rating,
    p.recomendado_para, p.imagen_url,
    p.fecha_ingreso, p.created_at, p.updated_at
  FROM public.products p
  WHERE p.id = ANY(p_ids)
$function$;

REVOKE EXECUTE ON FUNCTION public.compare_products(bigint[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compare_products(bigint[]) TO service_role;
