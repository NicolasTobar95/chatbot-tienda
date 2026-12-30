-- ============================================================================
-- Migration: 0020_search_products_price_sort
-- Change:    Let `search_products` order results by price. Adds an optional
--            `sort_by text DEFAULT NULL` parameter (4th param) so the tool can
--            return the CHEAPEST (`price_asc`) or MOST EXPENSIVE (`price_desc`)
--            products instead of always ordering by relevance/stock.
-- Fix:       Bug — "la gráfica MAS BARATA" returned the most EXPENSIVE product
--            because `search_products` never ordered by price, so
--            `buscar_productos` with `limit: 1` returned the top-relevance
--            product rather than the cheapest.
-- Spec:      Drop and re-create ONLY `public.search_products`. The return
--            signature changes (extra param), so DROP + CREATE is required.
--            All existing logic (search_vector/ILIKE match, `stock > 0`,
--            categoria/price/stock filters, LIMIT 5) is preserved from 0019.
-- ============================================================================

-- The return type changes (extra `sort_by` param), so we must DROP before
-- CREATE — a plain CREATE OR REPLACE cannot change the parameter list.
-- No other objects depend on this function. We drop BOTH the existing
-- 4-param signature (from 0019) and any 5-param, so re-runs are clean and no
-- orphaned 4-param overload is left behind.
DROP FUNCTION IF EXISTS public.search_products(text, text, numeric, integer);
DROP FUNCTION IF EXISTS public.search_products(text, text, numeric, integer, text);

CREATE OR REPLACE FUNCTION public.search_products(
  search_query text,
  search_categoria text DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  min_stock integer DEFAULT NULL,
  sort_by text DEFAULT NULL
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
    -- Optional price ordering: `price_asc` returns the cheapest first,
    -- `price_desc` the most expensive first. Any other / NULL value keeps
    -- the existing relevance + stock ordering. `id` is always the final
    -- stable tiebreaker. The relevance/stock columns collapse to constants
    -- when a price sort is active so equal-price rows tiebreak purely on id
    -- (ORDER BY p.precio ASC, p.id ASC / p.precio DESC, p.id ASC).
    CASE
      WHEN sort_by = 'price_asc' THEN 1
      WHEN sort_by = 'price_desc' THEN 2
      ELSE 3
    END,
    CASE
      WHEN sort_by = 'price_asc' THEN p.precio
      ELSE NULL
    END ASC,
    CASE
      WHEN sort_by = 'price_desc' THEN p.precio
      ELSE NULL
    END DESC,
    CASE
      WHEN sort_by IN ('price_asc', 'price_desc') THEN NULL
      WHEN q.t <> '' THEN ts_rank(p.search_vector, q.t)
      ELSE 0
    END DESC,
    CASE
      WHEN sort_by IN ('price_asc', 'price_desc') THEN NULL
      ELSE p.stock
    END DESC,
    p.id ASC
  LIMIT 5;
$function$;

GRANT EXECUTE ON FUNCTION public.search_products(text, text, numeric, integer, text) TO anon, authenticated;