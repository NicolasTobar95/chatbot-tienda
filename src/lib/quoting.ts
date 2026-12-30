/**
 * Quote engine — `calculate_quote` tool executor (NO payment).
 *
 *   - calculate_quote → subtotal, tax (IVA), shipping estimate, total.
 *     Pure computation driven by real product prices (fetched inside the
 *     `public.calculate_quote` SQL RPC, which joins `products`).
 *
 * IMPORTANT — no payment:
 *   This tool ONLY computes a price estimate. It never charges, reserves
 *   stock, or creates an order.
 *
 * Pricing rules (same as the demo, `src/demo/base.ts`):
 *   - Catalog prices already include IVA (19%, Chile).
 *   - Subtotal  = sum(precio * qty) / 1.19, rounded to whole pesos.
 *   - Tax (IVA) = sum(precio * qty) - subtotal.
 *   - Shipping  = CLP 0 when the products add up to >= 100000 (or there are
 *                 none), otherwise a flat CLP 4990.
 *   - Total     = subtotal + tax + shipping.
 *
 * Server-only: mirrors the guard in `src/lib/products.ts`.
 *
 * Behavior: returns the computed quote, never throws on empty results. RPC
 * infrastructure errors propagate so the chat route's tool `execute` can
 * catch them and return a clear message.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  CalculateQuoteInputSchema,
  QuoteItemSchema,
  type CalculateQuoteInput,
  type QuoteItem,
} from "@/lib/schemas";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/quoting (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

export interface QuoteResult {
  items: QuoteItem[];
  subtotal: number;
  tax: number;
  shipping: number;
  total: number;
}

const QuoteResultSchema = z.object({
  items: QuoteItemSchema.array(),
  subtotal: z.number(),
  tax: z.number(),
  shipping: z.number(),
  total: z.number(),
});

/**
 * Compute a price quote from a list of { product_id, qty } via the
 * `public.calculate_quote` RPC. The RPC joins `products` for live prices and
 * applies the IVA + shipping rules declared in the migration. Returns the
 * validated quote object.
 */
export async function calculateQuote(
  supabase: SupabaseClient,
  input: CalculateQuoteInput,
): Promise<QuoteResult> {
  const parsed = CalculateQuoteInputSchema.parse(input);
  const items = parsed.items.map((i) => ({
    product_id: i.product_id,
    qty: i.qty,
  }));
  const { data, error } = await supabase.rpc("calculate_quote", {
    p_items: items,
  });
  if (error) throw error;
  const result = QuoteResultSchema.parse(data);
  return result;
}
