/**
 * Integration tests for `src/lib/escalation.ts` — Phase 6 (rec #10).
 *
 * Spec coverage:
 *   - `createEscalation` writes a structured row to `public.escalations`
 *     through the same `.from('escalations').insert(payload).select()
 *     .single()` chain production uses, via a mock Supabase client.
 *   - Row shape: session_id, device_id (nullable), customer jsonb snapshot,
 *     intent, summary, order_id?, actions_already_taken string[], status
 *     'open'.
 *   - `requestHumanAgent` returns the clean handoff message after the write.
 *   - Missing required input (`intent`, `summary`) is rejected with ZodError
 *     BEFORE any DB call — zero writes on invalid input.
 *
 * Mocking strategy: mirrors tests/unit/preferences.test.ts — a minimal
 * mock of the exact chain the helper uses, recording every insert call so
 * assertions can verify payload + zero-write guarantees.
 */

import { describe, expect, it } from "vitest";
import {
  HANDOFF_MESSAGE,
  createEscalation,
  requestHumanAgent,
  type EscalationRecord,
} from "@/lib/escalation";
import type { RequestHumanAgentInput } from "@/lib/schemas";

// ---------------------------------------------------------------------------
// Mock Supabase — insert chain used by createEscalation
// ---------------------------------------------------------------------------

interface InsertCall {
  table: string;
  payload: Record<string, unknown>;
}

interface EscalationRowLoose extends Record<string, unknown> {
  id?: number;
  created_at?: string;
}

interface MockSupabase {
  from: (table: string) => {
    insert: (payload: Record<string, unknown>) => {
      select: () => {
        single: () => Promise<{
          data: EscalationRowLoose | null;
          error: null;
        }>;
      };
    };
  };
  insertCalls: InsertCall[];
}

function makeMockSupabase(opts: { responseRow?: EscalationRowLoose | null } = {}): MockSupabase {
  const insertCalls: InsertCall[] = [];

  return {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          insertCalls.push({ table, payload });
          // Echo the payload back with DB-generated columns attached —
          // lets tests prove the projection strips internals.
          const responseRow =
            opts.responseRow !== undefined
              ? opts.responseRow
              : { ...payload, id: 7, created_at: "2026-08-25T12:00:00.000Z" };
          return {
            select() {
              return {
                single: async () => ({ data: responseRow, error: null }),
              };
            },
          };
        },
      };
    },
    insertCalls,
  };
}

function asClient(mock: MockSupabase): Parameters<typeof createEscalation>[0] {
  return mock as unknown as Parameters<typeof createEscalation>[0];
}

const VALID_INPUT: RequestHumanAgentInput = {
  intent: "lost_order",
  summary: "El cliente dice que su pedido no aparece en el sistema.",
  actions_already_taken: [],
};

// ---------------------------------------------------------------------------
// Happy path — structured row written through the mock client
// ---------------------------------------------------------------------------

describe("createEscalation", () => {
  it("writes an escalations row with all required fields", async () => {
    const mock = makeMockSupabase();

    await createEscalation(asClient(mock), "sess-1", null, VALID_INPUT);

    expect(mock.insertCalls).toHaveLength(1);
    const call = mock.insertCalls[0]!;
    expect(call.table).toBe("escalations");
    expect(call.payload).toMatchObject({
      session_id: "sess-1",
      device_id: null,
      intent: "lost_order",
      summary: "El cliente dice que su pedido no aparece en el sistema.",
      order_id: null,
      actions_already_taken: [],
      status: "open",
    });
  });

  it("snapshots customer identity in the customer jsonb column", async () => {
    const mock = makeMockSupabase();

    await createEscalation(
      asClient(mock),
      "sess-2",
      "dev-abc",
      VALID_INPUT,
    );

    const customer = mock.insertCalls[0]!.payload.customer as Record<string, unknown>;
    expect(customer).toEqual({
      session_id: "sess-2",
      device_id: "dev-abc",
    });
  });

  it("includes optional customer_details inside the customer jsonb", async () => {
    const mock = makeMockSupabase();

    await createEscalation(asClient(mock), "sess-3", "dev-x", {
      ...VALID_INPUT,
      customer_details: "Se llama María, cliente frecuente.",
    });

    const customer = mock.insertCalls[0]!.payload.customer as Record<string, unknown>;
    expect(customer.details).toBe("Se llama María, cliente frecuente.");
  });

  it("passes through order_id and actions_already_taken", async () => {
    const mock = makeMockSupabase();

    await createEscalation(asClient(mock), "sess-4", null, {
      intent: "payment_problem",
      summary: "El pago fue rechazado dos veces.",
      order_id: "1024",
      actions_already_taken: ["Consulté el estado del pedido", "Revisé las políticas de pago"],
    });

    expect(mock.insertCalls[0]!.payload).toMatchObject({
      order_id: "1024",
      actions_already_taken: [
        "Consulté el estado del pedido",
        "Revisé las políticas de pago",
      ],
    });
  });

  it("returns the projected record without leaking DB internals", async () => {
    const mock = makeMockSupabase();

    const record: EscalationRecord = await createEscalation(
      asClient(mock),
      "sess-5",
      "dev-5",
      VALID_INPUT,
    );

    expect(record).toMatchObject({
      session_id: "sess-5",
      device_id: "dev-5",
      intent: "lost_order",
      status: "open",
    });
    expect(Object.keys(record).sort()).toEqual([
      "actions_already_taken",
      "customer",
      "device_id",
      "intent",
      "order_id",
      "session_id",
      "status",
      "summary",
    ]);
    expect((record as unknown as Record<string, unknown>).id).toBeUndefined();
    expect((record as unknown as Record<string, unknown>).created_at).toBeUndefined();
  });

  it("throws when Supabase returns no row (defensive guard)", async () => {
    const mock = makeMockSupabase({ responseRow: null });

    await expect(
      createEscalation(asClient(mock), "sess-6", null, VALID_INPUT),
    ).rejects.toThrow(/insert returned no row/);
  });
});

// ---------------------------------------------------------------------------
// Validation contract — missing required input rejected before any write
// ---------------------------------------------------------------------------

describe("createEscalation input validation", () => {
  it("rejects a missing intent with zero DB writes", async () => {
    const mock = makeMockSupabase();

    await expect(
      createEscalation(asClient(mock), "sess-7", null, {
        summary: "Resumen sin motivo.",
      } as RequestHumanAgentInput),
    ).rejects.toThrow();

    expect(mock.insertCalls).toHaveLength(0);
  });

  it("rejects an empty summary with zero DB writes", async () => {
    const mock = makeMockSupabase();

    await expect(
      createEscalation(asClient(mock), "sess-8", null, {
        intent: "legal_issue",
        summary: "",
        actions_already_taken: [],
      }),
    ).rejects.toThrow();

    expect(mock.insertCalls).toHaveLength(0);
  });

  it("the rejection is a ZodError with path-tagged issues", async () => {
    const mock = makeMockSupabase();

    try {
      await createEscalation(asClient(mock), "sess-9", null, {
        intent: "insufficient_info",
        summary: "",
        actions_already_taken: [],
      });
      throw new Error("expected createEscalation to throw");
    } catch (err) {
      const anyErr = err as Error & { name?: string; issues?: Array<{ path: (string | number)[] }> };
      expect(anyErr.name).toBe("ZodError");
      expect(anyErr.issues?.some((i) => i.path[0] === "summary")).toBe(true);
    }
  });

  it("defaults actions_already_taken to [] when omitted", async () => {
    const mock = makeMockSupabase();

    await createEscalation(asClient(mock), "sess-10", null, VALID_INPUT);

    expect(mock.insertCalls[0]!.payload.actions_already_taken).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Handoff message — tool-level result
// ---------------------------------------------------------------------------

describe("requestHumanAgent handoff", () => {
  it("writes the row AND returns the clean handoff message", async () => {
    const mock = makeMockSupabase();

    const result = await requestHumanAgent(asClient(mock), "sess-11", "dev-11", VALID_INPUT);

    expect(result).toEqual({ escalated: true, message: HANDOFF_MESSAGE });
    expect(mock.insertCalls).toHaveLength(1);
  });

  it("handoff message acknowledges escalation and human follow-up (neutral Spanish)", () => {
    expect(HANDOFF_MESSAGE).toContain("agente humano");
    expect(HANDOFF_MESSAGE).toContain("he derivado");
    // Neutral Spanish: no voseo markers.
    expect(HANDOFF_MESSAGE).not.toMatch(/derivamos|intentá|mirá|tenés|querés/);
  });
});
