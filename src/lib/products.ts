/**
 * Product reads — the executors behind `buscar_productos`, `get_product`,
 * `check_stock` and `compare_products`.
 *
 * The search runs in PostgreSQL (`public.search_products`, migration 0020)
 * because PostgREST cannot call `unaccent()` in a filter. The stock, budget and
 * maximum-results rules are applied there and checked again here.
 *
 * No match returns `null` or `[]`. Database errors propagate to the tool, which
 * turns them into a message for the customer.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BuscarProductosInputSchema,
  GetProductInputSchema,
  CheckStockInputSchema,
  CompareProductsInputSchema,
  ProductSchema,
  StockRowSchema,
  type BuscarProductosInput,
  type GetProductInput,
  type CheckStockInput,
  type CompareProductsInput,
  type Product,
  type StockRow,
} from "@/lib/schemas";
import { normalizeSearchInput } from "@/lib/search-terms";
import {
  enforceRecommendationGuardrails,
  MAX_RECOMMENDATIONS,
} from "@/lib/recommendation-rules";

// Refuse to load in the browser: the service-role key would leak.
if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/products (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

/** Maximum results. Mirrored by the `LIMIT 5` of `search_products` in SQL. */
export const MAX_RESULTS = MAX_RECOMMENDATIONS;

/**
 * Lowercases and strips accents for case- and accent-insensitive category
 * comparison. Used by the TS-side defense-in-depth category filter.
 */
function normalizeCategory(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** `Product` plus a short description derived from its category and id. */
export type ProductWithDescription = Product & { shortDescription: string };

/**
 * Searches the catalog.
 *
 *   1. Normalize: "gpu" or "placa de video" become the real category.
 *   2. Search by text, ignoring accents and case.
 *   3. If a known category gives no rows by text, list the whole category: its
 *      name does not have to appear in the products ("Memorias RAM").
 *   4. Apply the recommendation rules again, so a change in the database
 *      function can never offer something unavailable or over budget.
 */
export async function searchProducts(
  supabase: SupabaseClient,
  input: BuscarProductosInput,
): Promise<ProductWithDescription[]> {
  const { query, categoria, precio_max, stock_min, sort, limit } =
    normalizeSearchInput(BuscarProductosInputSchema.parse(input));

  const search = (searchQuery: string | null) =>
    supabase.rpc("search_products", {
      search_query: searchQuery,
      search_categoria: categoria ?? null,
      max_price: precio_max ?? null,
      min_stock: stock_min ?? null,
      sort_by: sort ?? null,
    });

  const { data, error } = await search(query);
  if (error) throw error;
  let rows = (data ?? []) as Product[];

  if (rows.length === 0 && categoria) {
    const wholeCategory = await search(null);
    if (wholeCategory.error) {
      console.error("[searchProducts] category search failed:", wholeCategory.error);
    } else {
      rows = (wholeCategory.data ?? []) as Product[];
    }
  }

  let products = enforceRecommendationGuardrails(
    rows.map((row) => ({
      ...row,
      shortDescription: `${row.categoria} · SKU ${row.id}`,
    })),
    precio_max,
  );
  if (categoria) {
    // A power supply "compatible con tarjetas gráficas" is not a graphics card.
    const wanted = normalizeCategory(categoria);
    products = products.filter((p) => normalizeCategory(p.categoria).includes(wanted));
  }
  return typeof limit === "number" ? products.slice(0, limit) : products;
}

// Re-export the input schema so callers that already depend on `@/lib/products`
// don't need a second import line for validation.
export { BuscarProductosInputSchema };

// Surface `ProductSchema` for tests that want to round-trip the returned
// rows through the canonical parser (drift detection).
export { ProductSchema };

/**
 * Fetch a single product by id via the `public.get_product` RPC.
 * Returns `null` when no row matches (never throws on a not-found).
 */
export async function getProduct(
  supabase: SupabaseClient,
  input: GetProductInput,
): Promise<Product | null> {
  const parsed = GetProductInputSchema.parse(input);
  const { data, error } = await supabase.rpc("get_product", {
    p_product_id: parsed.product_id,
  });
  if (error) throw error;
  const rows = (data ?? []) as Product[];
  return rows.length > 0 ? rows[0]! : null;
}

/**
 * Check stock for a product by id OR by name (at least one must be
 * supplied). Returns the matching `StockRow[]` (id, nombre, categoria,
 * stock). Returns `[]` when neither selector matches.
 */
export async function checkStock(
  supabase: SupabaseClient,
  input: CheckStockInput,
): Promise<StockRow[]> {
  const parsed = CheckStockInputSchema.parse(input);
  // Guard: require at least one selector so we never scan the whole table
  // for an empty request.
  if (parsed.product_id == null && parsed.name == null) {
    return [];
  }
  const { data, error } = await supabase.rpc("check_stock", {
    p_product_id: parsed.product_id ?? null,
    p_name: parsed.name ?? null,
  });
  if (error) throw error;
  return ((data ?? []) as unknown[]).map((row) => StockRowSchema.parse(row));
}

/**
 * Compare two or more products by id list via the `public.compare_products`
 * RPC. Returns the matching `Product[]` (empty when none match).
 */
export async function compareProducts(
  supabase: SupabaseClient,
  input: CompareProductsInput,
): Promise<Product[]> {
  const parsed = CompareProductsInputSchema.parse(input);
  const { data, error } = await supabase.rpc("compare_products", {
    p_ids: parsed.product_ids,
  });
  if (error) throw error;
  return (data ?? []) as Product[];
}
