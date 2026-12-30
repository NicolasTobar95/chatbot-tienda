/**
 * Unit tests for `listSessions` in `src/lib/sessions.ts` — sidebar
 * conversation-list capability (deliverable for migration 0018).
 *
 * Strategy
 * --------
 * `listSessions` is exercised against a narrow Supabase-shaped mock that
 * returns canned RPC rows (mirrors the mock style in `sessions.test.ts`).
 * We assert: RPC name + argument shape, row→DTO mapping, ordering
 * preservation, the `'Chat sin título'` title fallback (client guard), the
 * empty-result path, and error propagation.
 */

import { describe, it, expect, vi } from "vitest";
import { listSessions } from "@/lib/sessions";

interface RpcCall {
  function: string;
  args: Record<string, unknown>;
}

function createRpcMock(rows: unknown[]) {
  const calls: RpcCall[] = [];
  const mock = {
    rpc: vi.fn(async (functionName: string, args: Record<string, unknown>) => {
      calls.push({ function: functionName, args });
      return { data: rows, error: null };
    }),
  };
  return { mock, calls };
}

describe("listSessions (sidebar conversation list)", () => {
  it("calls the list_user_sessions RPC with p_device_id", async () => {
    const { mock, calls } = createRpcMock([]);
    await listSessions(mock as any, "dev-123");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.function).toBe("list_user_sessions");
    expect(calls[0]!.args).toEqual({ p_device_id: "dev-123" });
  });

  it("maps rows and preserves recency ordering", async () => {
    const { mock } = createRpcMock([
      { session_id: "sess-aaa", title: "Compra de mesa", updated_at: "2026-08-20T10:00:00.000Z", pinned_at: null },
      { session_id: "sess-bbb", title: "Devolución", updated_at: "2026-08-18T09:00:00.000Z", pinned_at: "2026-08-19T00:00:00.000Z" },
    ]);
    const result = await listSessions(mock as any, "dev-123");
    expect(result).toEqual([
      { id: "sess-aaa", title: "Compra de mesa", updatedAt: "2026-08-20T10:00:00.000Z", pinned: false },
      { id: "sess-bbb", title: "Devolución", updatedAt: "2026-08-18T09:00:00.000Z", pinned: true },
    ]);
  });

  it("falls back to 'Chat sin título' for null/empty titles", async () => {
    const { mock } = createRpcMock([
      { session_id: "sess-3", title: null, updated_at: "2026-08-21T12:00:00.000Z" },
      { session_id: "sess-4", title: "", updated_at: "2026-08-21T11:00:00.000Z" },
    ]);
    const result = await listSessions(mock as any, "dev-123");
    expect(result[0]!.title).toBe("Chat sin título");
    expect(result[1]!.title).toBe("Chat sin título");
  });

  it("returns [] when the RPC returns no rows", async () => {
    const { mock } = createRpcMock([]);
    const result = await listSessions(mock as any, "dev-999");
    expect(result).toEqual([]);
  });

  it("propagates RPC errors as thrown errors", async () => {
    const mock = {
      rpc: vi.fn(async () => ({ data: null, error: new Error("RLS denied") })),
    };
    await expect(listSessions(mock as any, "dev-1")).rejects.toThrow(/RLS denied/);
  });
});
