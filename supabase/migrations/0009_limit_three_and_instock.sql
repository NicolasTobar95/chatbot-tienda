-- ============================================================================
-- Migration: 0009_limit_three_and_instock
-- Change:    Cap search_products to 3 rows AND exclude out-of-stock products
-- Task:      Phase 0 recommendation #9 — return ≤3 in-stock items, never OOS
-- Spec:      EPIC4-TOOL-002 (accent-insensitive, optional filters preserved)
-- ============================================================================

-- Replace the search function with the same signature/body but:
--   * LIMIT 5  -> LIMIT 3
--   * add `AND p.stock > 0` so out-of-stock products are EXCLUDED (not
--     merely sorted to the bottom as before).
-- Accent-insensitive unaccent() search and the optional filters
-- (categoria, precio_max, min_stock) are kept intact.
CREATE OR REPLACE FUNCTION public.search_products(
  search_query text,
  search_categoria text DEFAULT NULL,
  max_price numeric DEFAULT NULL,
  min_stock integer DEFAULT NULL
)
RETURNS TABLE (
  id integer,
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
    p.id,
    p.nombre,
    p.categoria,
    p.precio,
    p.stock,
    p.fecha_ingreso,
    p.created_at,
    p.updated_at
  FROM public.products p
  WHERE
    -- Accent-insensitive search on nombre OR categoria
    (
      unaccent(p.nombre) ILIKE '%' || unaccent(search_query) || '%'
      OR unaccent(p.categoria) ILIKE '%' || unaccent(search_query) || '%'
    )
    -- Exclude out-of-stock products entirely
    AND p.stock > 0
    -- Optional categoria filter (also accent-insensitive)
    AND (search_categoria IS NULL OR unaccent(p.categoria) ILIKE '%' || unaccent(search_categoria) || '%')
    -- Optional price filter
    AND (max_price IS NULL OR p.precio <= max_price)
    -- Optional stock filter
    AND (min_stock IS NULL OR p.stock >= min_stock)
  ORDER BY p.stock DESC, p.nombre ASC
  LIMIT 3;
$function$;

-- Grant execute to anon and authenticated roles (for public read access)
GRANT EXECUTE ON FUNCTION public.search_products(text, text, numeric, integer) TO anon, authenticated;
