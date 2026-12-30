-- ============================================================================
-- Migration: 0019_product_search_limit_5
-- Change:    Raise the `search_products` recommendation cap from LIMIT 3 to
--            LIMIT 5. Mirrors the TS-side `MAX_RECOMMENDATIONS` constant
--            (src/lib/recommendation-rules.ts) bumped to 5.
-- Task:      Max recommendations 3 -> 5 (can be fewer, never more than 5).
-- Spec:      Drop and re-create ONLY `public.search_products(text, text,
--            numeric, integer)` exactly as in 0015 but with LIMIT 5. The
--            enriched return columns, `stock > 0`, categoria/price/stock
--            filters, ordering, and the GRANT are all preserved.
-- ============================================================================

-- The return type is unchanged, so a plain CREATE OR REPLACE would suffice;
-- we DROP first for symmetry with 0015 and to guarantee the new body (LIMIT 5)
-- is the one installed. GRANT is re-issued after creation. No other objects
-- depend on this function.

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
  LIMIT 5;
$function$;

GRANT EXECUTE ON FUNCTION public.search_products(text, text, numeric, integer) TO anon, authenticated;