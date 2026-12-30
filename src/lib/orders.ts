/**
 * Order reads — `get_order_status` and `get_order_details` tool executors.
 *
 *   - get_order_status  → single `orders` row by id (RPC `get_order_status`)
 *   - get_order_details → order + parsed `items_jsonb` (RPC `get_order_details`)
 *
 * Why this module?
 *   There is no `order_items` table — line items live in `orders.items_jsonb`, so
 *   `get_order_details` returns the order row plus the JSON array parsed
 *   into `OrderItem[]`.
 *
 * Server-only: this module holds a service-role Supabase client reference
 * via the caller, so it must never be imported from a browser bundle. The
 * guard below mirrors `src/lib/products.ts` to prevent the key from leaking.
 *
 * Behavior: returns clean data (`null` / `[]` on no match), never throws on
 * empty results. RPC infrastructure errors propagate so the chat route's
 * tool `execute` can catch them and return a clear message.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  GetOrderStatusInputSchema,
  GetOrderDetailsInputSchema,
  OrderSchema,
  OrderItemSchema,
  type GetOrderStatusInput,
  type GetOrderDetailsInput,
  type Order,
  type OrderItem,
} from "@/lib/schemas";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/orders (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

export interface OrderDetailsResult {
  order: Order | null;
  items: OrderItem[];
}

/**
 * Fetch the status/summary of one order by id via `public.get_order_status`.
 * Returns `null` when no order matches the id.
 */
export async function getOrderStatus(
  supabase: SupabaseClient,
  input: GetOrderStatusInput,
): Promise<Order | null> {
  const parsed = GetOrderStatusInputSchema.parse(input);
  const { data, error } = await supabase.rpc("get_order_status", {
    p_order_id: parsed.order_id,
  });
  if (error) throw error;
  const rows = (data ?? []) as Order[];
  return rows.length > 0 ? rows[0]! : null;
}

/**
 * Fetch one order + its line items (parsed from `items_jsonb`) via
 * `public.get_order_details`. Returns `{ order: null, items: [] }` when the
 * order id does not match.
 */
export async function getOrderDetails(
  supabase: SupabaseClient,
  input: GetOrderDetailsInput,
): Promise<OrderDetailsResult> {
  const parsed = GetOrderDetailsInputSchema.parse(input);
  const { data, error } = await supabase.rpc("get_order_details", {
    p_order_id: parsed.order_id,
  });
  if (error) throw error;
  const rows = (data ?? []) as Array<Order & { items_jsonb?: unknown }>;
  const row = rows[0];
  if (!row) {
    return { order: null, items: [] };
  }
  const itemsJson = (row.items_jsonb ?? []) as unknown;
  const items = OrderItemSchema.array().parse(itemsJson);
  const order = OrderSchema.parse(row);
  return { order, items };
}
