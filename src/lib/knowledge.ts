/**
 * Store knowledge — `search_store_policies` tool executor.
 *
 *   - search_store_policies → queries `business_rules` (RPC
 *     `search_store_policies`) by ILIKE over clave / descripcion /
 *     valor_json. A plain text search is enough to ground policy answers
 *     (returns, shipping, warranty) in real data instead of the prompt.
 *
 * Server-only: mirrors the guard in `src/lib/products.ts`.
 *
 * Behavior: returns `BusinessRule[]` (empty when nothing matches), never
 * throws on empty results. RPC infrastructure errors propagate so the chat
 * route's tool `execute` can catch them and return a clear message.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  SearchStorePoliciesInputSchema,
  BusinessRuleSchema,
  type SearchStorePoliciesInput,
  type BusinessRule,
} from "@/lib/schemas";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/knowledge (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

/**
 * Search store policies in `business_rules` by free-text query via the
 * `public.search_store_policies` RPC. Returns `[]` when nothing matches.
 */
export async function searchStorePolicies(
  supabase: SupabaseClient,
  input: SearchStorePoliciesInput,
): Promise<BusinessRule[]> {
  const parsed = SearchStorePoliciesInputSchema.parse(input);
  const { data, error } = await supabase.rpc("search_store_policies", {
    p_query: parsed.query,
  });
  if (error) throw error;
  const result = ((data ?? []) as unknown[]).map((row) =>
    BusinessRuleSchema.parse(row),
  );
  return result;
}
