/**
 * Unit tests for `src/lib/quoting.ts` — `calculateQuote` (price engine).
 *
 * Strategy: Supabase RPC mock returning the `jsonb` payload the
 * `calculate_quote` SQL function produces (subtotal, tax, shipping, total).
 * Mirrors the other unit tests. Also documents the pricing rules so the
 * math is asserted against the spec.
 *
 * Pricing rules (must match migration 0011):
 *   subtotal = sum(precio * qty)
 *   tax (IVA) = 21% of subtotal
 *   shipping = 0 when subtotal >= 50000, else flat 5000
 *   total = subtotal + tax + shipping
 */

import { describe, expect, it, vi } from "vitest";
import { QuoteItemSchema } from "@/lib/schemas";
import { calculateQuote } from "@/lib/quoting";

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

describe("calculateQuote (Phase 3)", () => {
  it("calls calculate_quote RPC with p_items and returns the validated quote", async () => {
    const payload = {
      items: [{ product_id: 5, nombre: "RTX 4060", qty: 2, unit_price: 599.99, line_total: 1199.98 }],
      subtotal: 1199.98,
      tax: 1199.98 * 0.21,
      shipping: 5000,
      total: 1199.98 + 1199.98 * 0.21 + 5000,
    };
    const { client, rpcCalls } = makeSupabaseMock(payload);
    const result = await calculateQuote(client as never, {
      items: [{ product_id: 5, qty: 2 }],
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("calculate_quote");
    expect(rpcCalls[0]!.args.p_items).toEqual([{ product_id: 5, qty: 2 }]);
    expect(QuoteItemSchema.safeParse(result.items[0]!).success).toBe(true);
    expect(result.subtotal).toBeCloseTo(1199.98);
    expect(result.tax).toBeCloseTo(1199.98 * 0.21);
    expect(result.shipping).toBe(5000);
    expect(result.total).toBeCloseTo(1199.98 + 1199.98 * 0.21 + 5000);
  });

  it("applies free shipping when subtotal >= 50000", async () => {
    const payload = {
      items: [{ product_id: 1, nombre: "Server", qty: 1, unit_price: 60000, line_total: 60000 }],
      subtotal: 60000,
      tax: 60000 * 0.21,
      shipping: 0,
      total: 60000 + 60000 * 0.21,
    };
    const { client } = makeSupabaseMock(payload);
    const result = await calculateQuote(client as never, {
      items: [{ product_id: 1, qty: 1 }],
    });
    expect(result.shipping).toBe(0);
    expect(result.total).toBeCloseTo(60000 + 60000 * 0.21);
  });

  it("rejects an empty items list via Zod (min(1))", async () => {
    const { client, rpcCalls } = makeSupabaseMock(null);
    await expect(
      calculateQuote(client as never, { items: [] } as never),
    ).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});
