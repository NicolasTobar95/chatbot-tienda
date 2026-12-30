/**
 * Unit tests for `src/lib/knowledge.ts` — `searchStorePolicies`.
 *
 * Strategy: Supabase RPC mock recording the call + resolving with
 * configurable `business_rules` rows. Mirrors `tests/unit/products.test.ts`.
 */

import { describe, expect, it, vi } from "vitest";
import {
  BusinessRuleSchema,
  type BusinessRule,
} from "@/lib/schemas";
import { searchStorePolicies } from "@/lib/knowledge";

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

const POLICY_ROW: BusinessRule = {
  id: 1,
  clave: "shipping_policy",
  valor_json: { free_above: 50000, flat: 5000 },
  descripcion: "Política de envíos",
  vigente_desde: "2025-01-01",
  vigente_hasta: null,
};

describe("searchStorePolicies (Phase 3)", () => {
  it("calls search_store_policies RPC with p_query and returns BusinessRule[]", async () => {
    const { client, rpcCalls } = makeSupabaseMock([POLICY_ROW]);
    const result = await searchStorePolicies(client as never, { query: "envio" });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("search_store_policies");
    expect(rpcCalls[0]!.args.p_query).toBe("envio");
    expect(BusinessRuleSchema.safeParse(result[0]!).success).toBe(true);
    expect(result[0]!.clave).toBe("shipping_policy");
  });

  it("returns [] on empty result set", async () => {
    const { client } = makeSupabaseMock([]);
    const result = await searchStorePolicies(client as never, { query: "garantia" });
    expect(result).toEqual([]);
  });

  it("rejects an empty query via Zod", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    await expect(
      searchStorePolicies(client as never, { query: "" } as never),
    ).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});
