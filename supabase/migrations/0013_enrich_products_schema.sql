-- ============================================================================
-- Migration: 0013_enrich_products_schema
-- Change:    Add rich catalog columns + a Spanish full-text search vector to
--            `products` so the AI gets coherent, structured product data.
-- Task:      Enriched product CSV load (schema extension)
-- Spec:      Requester brief — 3 ordered steps, this is step 1.
--
-- Two ALTER statements are used on purpose:
--   * The first ALTER adds the raw new columns (sku, marca, descripcion,
--     especificaciones, compatibilidad, rating, garantia_meses,
--     recomendado_para, imagen_url, imagen_verificada) and a UNIQUE index on
--     sku (the CSV natural key).
--   * The second ALTER (separate statement) adds the GENERATED column
--     `search_vector`. A generated column cannot reference columns that do
--     not yet exist, so the depended-upon columns must be committed first.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1a. Raw enriched columns + UNIQUE(sku)
-- ----------------------------------------------------------------------------
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS sku text,
  ADD COLUMN IF NOT EXISTS marca text,
  ADD COLUMN IF NOT EXISTS descripcion text,
  ADD COLUMN IF NOT EXISTS especificaciones text[],
  ADD COLUMN IF NOT EXISTS compatibilidad text,
  ADD COLUMN IF NOT EXISTS rating numeric(3, 2) NULL,
  ADD COLUMN IF NOT EXISTS garantia_meses integer NULL,
  ADD COLUMN IF NOT EXISTS recomendado_para text,
  ADD COLUMN IF NOT EXISTS imagen_url text,
  ADD COLUMN IF NOT EXISTS imagen_verificada text;

-- Natural key from the source CSV. Enforces one row per SKU on reloads.
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku ON public.products (sku);

-- ----------------------------------------------------------------------------
-- 1b. Generated Spanish full-text search vector (references the columns
--     added in 1a, hence a separate statement).
-- ----------------------------------------------------------------------------
-- IMPORTANT IMMUTABILITY CONSTRAINT (deviation from the original brief):
--   A STORED generated column requires an IMMUTABLE generation expression.
--   `to_tsvector('spanish'::regconfig, text)` IS immutable, but
--   `array_to_string(especificaciones, ' ')` — needed to fold the text[]
--   column into the vector — is STABLE (verified: provolatile='s'), so it
--   CANNOT be part of a generated column (SQLSTATE 42P17). Therefore
--   `search_vector` is built from the immutable text columns only
--   (nombre, marca, descripcion). The `especificaciones` column remains
--   fully searchable via the ILIKE fallback inside `search_products`
--   (migration 0015), so no search capability is lost.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (
    to_tsvector(
      'spanish'::regconfig,
      coalesce(nombre, '') || ' ' ||
      coalesce(marca, '') || ' ' ||
      coalesce(descripcion, '')
    )
  ) STORED;

-- GIN index so tsquery matching in search_products is fast.
CREATE INDEX IF NOT EXISTS idx_products_search ON public.products USING GIN (search_vector);
