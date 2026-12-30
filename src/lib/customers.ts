/**
 * Customer context — `get_customer_context` tool executor.
 *
 *   - get_customer_context → recent orders + saved preferences for a device
 *     (RPC `get_customer_context`).
 *
 * There is no customers table: a customer is the device that sends the
 * request. The RPC finds its orders through the conversations of that device.
 *
 * Server-only: mirrors the guard in `src/lib/products.ts`.
 *
 * Behavior: returns `{ recent_orders, preferences }` (both empty arrays
 * when nothing matches), never throws on empty results. RPC infrastructure
 * errors propagate so the chat route's tool `execute` can catch them and
 * return a clear message.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  OrderSchema,
  type Order,
} from "@/lib/schemas";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/customers (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

export interface CustomerPreference {
  clave: string;
  valor: string;
}

export interface CustomerContextResult {
  recent_orders: Order[];
  preferences: CustomerPreference[];
}

const CustomerContextSchema = z.object({
  recent_orders: OrderSchema.array(),
  preferences: z.array(
    z.object({ clave: z.string(), valor: z.string() }),
  ),
});

/**
 * Fetch recent orders + saved preferences for a device (the id comes from the
 * request, never from the model) via
 * `public.get_customer_context`. Returns empty collections when nothing
 * matches. The RPC returns a single `jsonb` payload that we validate here.
 */
export async function getCustomerContext(
  supabase: SupabaseClient,
  deviceId: string,
): Promise<CustomerContextResult> {
  if (!deviceId) return { recent_orders: [], preferences: [] };
  const { data, error } = await supabase.rpc("get_customer_context", {
    p_device_id: deviceId,
  });
  if (error) throw error;
  if (!data) {
    return { recent_orders: [], preferences: [] };
  }
  const result = CustomerContextSchema.parse(data);
  return result;
}
