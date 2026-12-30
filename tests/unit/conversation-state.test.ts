/**
 * Unit tests for `src/lib/conversation-state.ts` (Phase 2 state machine).
 *
 * Spec coverage:
 *   - `mergeState` — shallow merge of `state` keys; array concat + de-dup
 *     (existing priority); scalar replace; intent/stage replace; returns a
 *     NEW object (no mutation of inputs).
 *   - `advanceStage` — returns a new state with `stage` set.
 *   - `DEFAULT_STATE` — shape ({ intent: null, state: {}, stage: "NEW" }).
 *   - `loadState` / `saveState` — against a tiny mock Supabase (no live DB).
 *   - `buildSystemPrompt` — emits `## Estado de la conversación` when a
 *     `ConversationState` is supplied.
 *
 * The Supabase mock implements only the `.from('chat_sessions').select(...)
 * .eq(...).maybeSingle()` and `.update(...).eq(...)` chains used by the
 * module (mirrors the pattern in `tests/unit/sessions.test.ts`).
 */

import { describe, expect, it, vi } from "vitest";
import {
  mergeState,
  advanceStage,
  DEFAULT_STATE,
  loadState,
  saveState,
} from "@/lib/conversation-state";
import type { ConversationState } from "@/lib/conversation-state";
import { buildSystemPrompt } from "@/lib/context";

// ---------------------------------------------------------------------------
// Mock Supabase — minimal chain for loadState/saveState.
// ---------------------------------------------------------------------------

interface MockOptions {
  /** Value returned by the SELECT chain (the stored column). */
  stored?: unknown;
  /** Error thrown by SELECT. */
  selectError?: unknown;
  /** Error returned by UPDATE. */
  updateError?: unknown;
}

function createMockSupabase(opts: MockOptions = {}) {
  const calls: Array<{ kind: "select" | "update"; payload?: unknown }> = [];

  const mock: any = {
    from: vi.fn((table: string) => {
      if (table !== "chat_sessions") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => {
              if (opts.selectError) throw opts.selectError;
              calls.push({ kind: "select" });
              return { data: { conversation_state: opts.stored }, error: null };
            }),
          })),
        })),
        update: vi.fn((payload: unknown) => ({
          eq: vi.fn(async () => {
            calls.push({ kind: "update", payload });
            if (opts.updateError) {
              return { data: null, error: opts.updateError };
            }
            return { data: payload, error: null };
          }),
        })),
      };
    }),
  };

  return { mock, calls };
}

// ---------------------------------------------------------------------------
// DEFAULT_STATE
// ---------------------------------------------------------------------------

describe("DEFAULT_STATE (Phase 2)", () => {
  it("has the expected blank-slate shape", () => {
    expect(DEFAULT_STATE).toEqual({
      intent: null,
      state: {},
      stage: "NEW",
    });
  });

  it("carries empty mutable fields that callers may clone freely", () => {
    // Documenting intent: callers should treat DEFAULT_STATE as read-only and
    // clone before mutating. The fields exist and start empty.
    expect(DEFAULT_STATE.intent).toBe(null);
    expect(Object.keys(DEFAULT_STATE.state)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// mergeState
// ---------------------------------------------------------------------------

describe("mergeState (Phase 2)", () => {
  it("shallow-merges scalar keys from the patch", () => {
    const existing: ConversationState = {
      intent: "GENERAL",
      state: { category: "laptop", budget_max: 800000 },
      stage: "NEW",
    };
    const merged = mergeState(existing, {
      state: { usage: "gaming" },
    });
    expect(merged.state).toEqual({
      category: "laptop",
      budget_max: 800000,
      usage: "gaming",
    });
  });

  it("concatenates and de-duplicates arrays (existing priority wins)", () => {
    const existing: ConversationState = {
      intent: "PRODUCT_RECOMMENDATION",
      state: { priority: ["gaming"] },
      stage: "BUSCANDO",
    };
    const merged = mergeState(existing, {
      state: { priority: ["battery"] },
    });
    // Existing 'gaming' kept first; 'battery' appended (no dup).
    expect(merged.state.priority).toEqual(["gaming", "battery"]);
  });

  it("does NOT duplicate an already-present array element", () => {
    const existing: ConversationState = {
      intent: null,
      state: { priority: ["gaming", "battery"] },
      stage: "NEW",
    };
    const merged = mergeState(existing, {
      state: { priority: ["battery", "silent"] },
    });
    expect(merged.state.priority).toEqual(["gaming", "battery", "silent"]);
  });

  it("replaces scalar values that collide", () => {
    const existing: ConversationState = {
      intent: null,
      state: { budget_max: 800000 },
      stage: "NEW",
    };
    const merged = mergeState(existing, {
      state: { budget_max: 1200000 },
    });
    expect(merged.state.budget_max).toBe(1200000);
  });

  it("shallow-merges nested objects (patch keys win on scalar collision)", () => {
    const existing: ConversationState = {
      intent: null,
      state: { filters: { color: "black", size: "xl" } },
      stage: "NEW",
    };
    const merged = mergeState(existing, {
      state: { filters: { size: "l", material: "cotton" } },
    });
    expect(merged.state.filters).toEqual({
      color: "black",
      size: "l",
      material: "cotton",
    });
  });

  it("replaces intent and stage when provided in the patch", () => {
    const existing: ConversationState = {
      intent: "GENERAL",
      state: {},
      stage: "NEW",
    };
    const merged = mergeState(existing, {
      intent: "PRODUCT_RECOMMENDATION",
      stage: "BUSCANDO",
    });
    expect(merged.intent).toBe("PRODUCT_RECOMMENDATION");
    expect(merged.stage).toBe("BUSCANDO");
  });

  it("keeps existing intent/stage when the patch omits them", () => {
    const existing: ConversationState = {
      intent: "ORDER_STATUS",
      state: {},
      stage: "PEDIDO",
    };
    const merged = mergeState(existing, { state: { order_id: "ORD-9" } });
    expect(merged.intent).toBe("ORDER_STATUS");
    expect(merged.stage).toBe("PEDIDO");
  });

  it("returns a NEW object and does NOT mutate inputs", () => {
    const existing: ConversationState = {
      intent: "GENERAL",
      state: { priority: ["gaming"] },
      stage: "NEW",
    };
    const patch: Partial<ConversationState> = {
      state: { priority: ["battery"] },
    };
    const merged = mergeState(existing, patch);

    // Returned object is distinct.
    expect(merged).not.toBe(existing);
    // Inputs untouched.
    expect(existing.state.priority).toEqual(["gaming"]);
    expect(patch.state!.priority).toEqual(["battery"]);
    // Merged array is distinct from both.
    expect(merged.state.priority).not.toBe(existing.state.priority);
    expect(merged.state.priority).not.toBe(patch.state!.priority);
  });
});

// ---------------------------------------------------------------------------
// advanceStage
// ---------------------------------------------------------------------------

describe("advanceStage (Phase 2)", () => {
  it("returns a new state with the stage set, preserving the rest", () => {
    const state: ConversationState = {
      intent: "PRODUCT_RECOMMENDATION",
      state: { category: "laptop" },
      stage: "NEW",
    };
    const next = advanceStage(state, "BUSCANDO");
    expect(next.stage).toBe("BUSCANDO");
    expect(next.intent).toBe("PRODUCT_RECOMMENDATION");
    expect(next.state).toEqual({ category: "laptop" });
    expect(next).not.toBe(state); // pure — no mutation
  });
});

// ---------------------------------------------------------------------------
// loadState / saveState (mock Supabase, no live DB)
// ---------------------------------------------------------------------------

describe("loadState (Phase 2)", () => {
  it("parses the stored JSON column into a ConversationState", async () => {
    const stored = {
      intent: "PRODUCT_RECOMMENDATION",
      state: { category: "laptop", priority: ["gaming"] },
      stage: "BUSCANDO",
    };
    const { mock } = createMockSupabase({ stored });
    const state = await loadState(mock, "sess-1");
    expect(state).toEqual(stored);
  });

  it("returns DEFAULT_STATE when no row is found", async () => {
    const { mock } = createMockSupabase({ stored: null });
    const state = await loadState(mock, "sess-1");
    expect(state).toEqual(DEFAULT_STATE);
  });

  it("returns DEFAULT_STATE on parse/shape error", async () => {
    const { mock } = createMockSupabase({ stored: "not-an-object" });
    const state = await loadState(mock, "sess-1");
    expect(state).toEqual(DEFAULT_STATE);
  });

  it("returns DEFAULT_STATE when the select throws", async () => {
    const { mock } = createMockSupabase({
      selectError: new Error("Postgres down"),
    });
    const state = await loadState(mock, "sess-1");
    expect(state).toEqual(DEFAULT_STATE);
  });

  it("queries chat_sessions by session_id", async () => {
    const { mock, calls } = createMockSupabase({ stored: null });
    await loadState(mock, "sess-abc");
    expect(mock.from).toHaveBeenCalledWith("chat_sessions");
    expect(calls[0]!.kind).toBe("select");
  });
});

describe("saveState (Phase 2)", () => {
  it("merges the patch with the loaded state and writes the column", async () => {
    const stored: ConversationState = {
      intent: "PRODUCT_RECOMMENDATION",
      state: { priority: ["gaming"] },
      stage: "BUSCANDO",
    };
    const { mock, calls } = createMockSupabase({ stored });
    const merged = await saveState(mock, "sess-1", {
      state: { priority: ["battery"] },
    });

    // Merged result reflects array concat + de-dup.
    expect(merged.state.priority).toEqual(["gaming", "battery"]);
    expect(merged.intent).toBe("PRODUCT_RECOMMENDATION");
    // The UPDATE was issued with the merged payload.
    const updateCall = calls.find((c) => c.kind === "update");
    expect(updateCall).toBeDefined();
    const payload = updateCall!.payload as { conversation_state: ConversationState };
    expect(payload.conversation_state.state.priority).toEqual([
      "gaming",
      "battery",
    ]);
  });

  it("propagates update errors as thrown errors", async () => {
    const { mock } = createMockSupabase({
      stored: DEFAULT_STATE,
      updateError: new Error("RLS violation"),
    });
    await expect(
      saveState(mock, "sess-1", { stage: "BUSCANDO" }),
    ).rejects.toThrow(/RLS violation/);
  });
});

// ---------------------------------------------------------------------------
// buildSystemPrompt integration — state section
// ---------------------------------------------------------------------------

describe("buildSystemPrompt — ## Estado de la conversación (Phase 2)", () => {
  it("emits the section with neutral Spanish labels when a state is passed", () => {
    const state: ConversationState = {
      intent: "PRODUCT_RECOMMENDATION",
      state: { category: "laptop", priority: ["gaming", "battery"] },
      stage: "BUSCANDO",
    };
    const out = buildSystemPrompt({
      datetime: new Date("2026-08-20T15:30:00.000Z"),
      rules: [],
      prefs: [],
      recentMessages: [],
      conversationState: state,
    });
    expect(out).toContain("## Estado de la conversación");
    expect(out).toContain("Intención: PRODUCT_RECOMMENDATION");
    expect(out).toContain("Etapa: BUSCANDO");
    expect(out).toContain("Datos:");
    expect(out).toContain("- category = laptop");
    expect(out).toContain("- priority = gaming, battery");
  });

  it("does NOT emit the section when no state is passed (backward-compatible)", () => {
    const out = buildSystemPrompt({
      datetime: new Date("2026-08-20T15:30:00.000Z"),
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(out).not.toContain("## Estado de la conversación");
  });

  it("renders intent as '—' when null and '(sin datos acumulados)' when empty", () => {
    const out = buildSystemPrompt({
      datetime: new Date("2026-08-20T15:30:00.000Z"),
      rules: [],
      prefs: [],
      recentMessages: [],
      conversationState: DEFAULT_STATE,
    });
    expect(out).toContain("Intención: —");
    expect(out).toContain("Etapa: NEW");
    expect(out).toContain("(sin datos acumulados)");
  });
});

describe("mergeState — carrito", () => {
  const con = (cart: unknown[]): ConversationState => ({ ...DEFAULT_STATE, state: { cart, uso: ["gaming"] } });

  it("cambiar la cantidad no duplica la línea y quitar un producto lo quita", () => {
    const a = { product_id: 1, cantidad: 1 };
    const b = { product_id: 2, cantidad: 1 };
    expect(mergeState(con([a]), { state: { cart: [{ ...a, cantidad: 2 }] } }).state.cart).toEqual([{ ...a, cantidad: 2 }]);
    expect(mergeState(con([a, b]), { state: { cart: [b] } }).state.cart).toEqual([b]);
    expect(mergeState(con([a, b]), { state: { cart: [] } }).state.cart).toEqual([]);
  });

  it("un cambio sin carrito lo deja igual y las demás listas se siguen sumando", () => {
    const next = mergeState(con([{ product_id: 1 }]), { state: { uso: ["trabajo"] } });
    expect(next.state).toEqual({ cart: [{ product_id: 1 }], uso: ["gaming", "trabajo"] });
  });
});
