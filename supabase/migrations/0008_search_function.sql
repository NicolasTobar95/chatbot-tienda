-- ============================================================================
-- Migration: 0008_search_function
-- Change:    Add search_products function for accent-insensitive search
-- Task:      Fix buscar_productos tool - unaccent doesn't work in PostgREST filters
-- Spec:      EPIC4-TOOL-002 — accent-insensitive name match via unaccent
-- ============================================================================

-- Create a search function that uses unaccent for accent-insensitive search
-- This function can be called via Supabase RPC from the server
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
    -- Optional categoria filter (also accent-insensitive)
    AND (search_categoria IS NULL OR unaccent(p.categoria) ILIKE '%' || unaccent(search_categoria) || '%')
    -- Optional price filter
    AND (max_price IS NULL OR p.precio <= max_price)
    -- Optional stock filter
    AND (min_stock IS NULL OR p.stock >= min_stock)
  ORDER BY p.stock DESC, p.nombre ASC
  LIMIT 5;
$function$;

-- Grant execute to anon and authenticated roles (for public read access)
GRANT EXECUTE ON FUNCTION public.search_products(text, text, numeric, integer) TO anon, authenticated;