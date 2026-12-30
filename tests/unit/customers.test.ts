/**
 * Unit tests for `src/lib/customers.ts` — `getCustomerContext`.
 *
 * Strategy: Supabase RPC mock returning the `jsonb` payload the
 * `get_customer_context` SQL function produces. Mirrors the other unit tests.
 *
 * NOTE: there is no profiles/customers table; the customer is the device that
 * sends the request. This test asserts that contract and that empty results
 * return empty collections (no throw).
 */

import { describe, expect, it, vi } from "vitest";
import { OrderSchema } from "@/lib/schemas";
import { getCustomerContext } from "@/lib/customers";

interface RpcCall {
  function: string;
  args: Record<string, unknown>;
}

function makeSupabaseMock(
  data: unknown = null,
  error: unknown = null,
): {
  client: { rpc: ReturnType<typeof vi.fn> };
  rpcCalls: RpcCall[];
} {
  const rpcCalls: RpcCall[] = [];
  const rpc = vi.fn(async (functionName: string, args: Record<string, unknown>) => {
    rpcCalls.push({ function: functionName, args });
    return Promise.resolve({ data, error });
  });
  return { client: { rpc }, rpcCalls };
}

const CONTEXT_PAYLOAD = {
  recent_orders: [
    {
      id: 42,
      session_id: "sess-1",
      items_jsonb: [],
      total: 1199.98,
      estado: "pending",
      created_at: "2025-09-01T10:00:00.000Z",
    },
  ],
  preferences: [{ clave: "idioma", valor: "es" }],
};

describe("getCustomerContext (Phase 3)", () => {
  it("calls get_customer_context RPC with p_device_id and returns parsed context", async () => {
    const { client, rpcCalls } = makeSupabaseMock(CONTEXT_PAYLOAD);
    const result = await getCustomerContext(client as never, "dev-1");
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("get_customer_context");
    expect(rpcCalls[0]!.args.p_device_id).toBe("dev-1");
    expect(result.recent_orders).toHaveLength(1);
    expect(OrderSchema.safeParse(result.recent_orders[0]!).success).toBe(true);
    expect(result.preferences).toEqual([{ clave: "idioma", valor: "es" }]);
  });

  it("returns empty collections when the RPC returns null", async () => {
    const { client } = makeSupabaseMock(null);
    const result = await getCustomerContext(client as never, "unknown");
    expect(result.recent_orders).toEqual([]);
    expect(result.preferences).toEqual([]);
  });

  it("without a device returns empty collections and never queries", async () => {
    const { client, rpcCalls } = makeSupabaseMock(CONTEXT_PAYLOAD);
    const result = await getCustomerContext(client as never, "");
    expect(result).toEqual({ recent_orders: [], preferences: [] });
    expect(rpcCalls).toHaveLength(0);
  });
});
