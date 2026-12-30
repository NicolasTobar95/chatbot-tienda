/**
 * Unit tests for `src/lib/orders.ts` — `getOrderStatus`, `getOrderDetails`.
 *
 * Strategy: Supabase RPC mock (records function name + args), resolving with
 * configurable rows. Mirrors `tests/unit/products.test.ts`.
 */

import { describe, expect, it, vi } from "vitest";
import {
  OrderSchema,
  OrderItemSchema,
  type Order,
  type OrderItem,
} from "@/lib/schemas";
import { getOrderStatus, getOrderDetails } from "@/lib/orders";

interface RpcCall {
  function: string;
  args: Record<string, unknown>;
}

function makeSupabaseMock(
  rows: unknown = [],
  error: unknown = null,
): {
  client: { rpc: ReturnType<typeof vi.fn> };
  rpcCalls: RpcCall[];
} {
  const rpcCalls: RpcCall[] = [];
  const rpc = vi.fn(async (functionName: string, args: Record<string, unknown>) => {
    rpcCalls.push({ function: functionName, args });
    return Promise.resolve({ data: rows, error });
  });
  return { client: { rpc }, rpcCalls };
}

const ORDER_ROW: Order = {
  id: 42,
  session_id: "sess-1",
  items_jsonb: [
    { product_id: 5, nombre: "RTX 4060", precio: 599.99, qty: 2 },
  ],
  total: 1199.98,
  estado: "pending",
  created_at: "2025-09-01T10:00:00.000Z",
};

const ORDER_ITEMS: OrderItem[] = [
  { product_id: 5, nombre: "RTX 4060", precio: 599.99, qty: 2 },
];

describe("getOrderStatus (Phase 3)", () => {
  it("calls get_order_status RPC with p_order_id and returns the order", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ORDER_ROW]);
    const result = await getOrderStatus(client as never, { order_id: "42" });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("get_order_status");
    expect(rpcCalls[0]!.args.p_order_id).toBe("42");
    expect(result).not.toBeNull();
    expect(result!.id).toBe(42);
    expect(result!.estado).toBe("pending");
    expect(OrderSchema.safeParse(result).success).toBe(true);
  });

  it("returns null when no order matches", async () => {
    const { client } = makeSupabaseMock([]);
    const result = await getOrderStatus(client as never, { order_id: "999" });
    expect(result).toBeNull();
  });

  it("rejects an empty order_id via Zod", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    await expect(
      getOrderStatus(client as never, { order_id: "" } as never),
    ).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("getOrderDetails (Phase 3)", () => {
  it("calls get_order_details and parses items_jsonb into OrderItem[]", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ORDER_ROW]);
    const result = await getOrderDetails(client as never, { order_id: "42" });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("get_order_details");
    expect(result.order).not.toBeNull();
    expect(result.order!.id).toBe(42);
    expect(result.items).toHaveLength(1);
    expect(OrderItemSchema.safeParse(result.items[0]!).success).toBe(true);
    expect(result.items[0]!.qty).toBe(2);
  });

  it("returns { order: null, items: [] } when no order matches", async () => {
    const { client } = makeSupabaseMock([]);
    const result = await getOrderDetails(client as never, { order_id: "999" });
    expect(result.order).toBeNull();
    expect(result.items).toEqual([]);
  });

  it("handles an order with an empty items_jsonb array", async () => {
    const emptyItems = { ...ORDER_ROW, items_jsonb: [] };
    const { client } = makeSupabaseMock([emptyItems]);
    const result = await getOrderDetails(client as never, { order_id: "42" });
    expect(result.items).toEqual([]);
    expect(result.order).not.toBeNull();
  });
});
