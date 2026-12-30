/**
 * Unit tests for `src/lib/preferences.ts` — EPIC3-PREFS-001..003 + Phase 5.
 *
 * Spec coverage:
 *   - EPIC3-PREFS-001 — `saveUserPreference` UPSERT helper: validates input
 *     via `UserPreferenceWriteSchema`, upserts on UNIQUE `(device_id, clave)`,
 *     returns the post-write row projected to `{ device_id, clave, valor }`.
 *   - EPIC3-PREFS-002 — Zod schema rejects empty `clave` or empty `valor`.
 *   - EPIC3-PREFS-003 — `getUserPreferences` returns
 *     `Record<string, string>` (clave → valor map) keyed by device.
 *   - Phase 5 — preferences are keyed by `device_id` (stable browser
 *     identity, decision 7.0), NOT the rotating `session_id`. A round-trip
 *     test proves save-then-load by `device_id` reconstructs the same map.
 *
 * TDD note (strict_tdd: true)
 * ----------------------------
 * This file is written FIRST, before `src/lib/preferences.ts` exists. The
 * RED phase fails with "Cannot find module '@/lib/preferences'" — the gate
 * that proves tests are written first. After the module lands, GREEN.
 *
 * Mocking strategy
 * ----------------
 * A minimal `MockSupabase` mirrors the chain `saveUserPreference` uses —
 * `from('user_preferences').upsert(payload, { onConflict })` with
 * `.select().single()` to read the post-write row back. A shared mock also
 * serves the rows it recorded on upsert to `getUserPreferences`, so the
 * round-trip test exercises the real save→load path keyed by `device_id`.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  saveUserPreference,
  getUserPreferences,
  type PreferenceRow,
} from "@/lib/preferences";

// ---------------------------------------------------------------------------
// Mock Supabase — minimal chain for the upsert + select paths the helpers
// use. Mirrors the in-file `MockSupabase` pattern from
// tests/integration/chat-messages.test.ts but kept local so this file stays
// hermetic.
// ---------------------------------------------------------------------------

/**
 * Loose shape the real Supabase response may carry — `{id, created_at}` and
 * any future columns are allowed. The helper projects this down to
 * `PreferenceRow` for callers; tests can seed the mock with extra columns
 * to verify the projection strips them.
 */
interface PreferenceRowLoose {
  device_id: string;
  clave: string;
  valor: string;
  id?: number;
  created_at?: string;
  [key: string]: unknown;
}

interface UpsertCall {
  table: string;
  payload: Record<string, unknown>;
  options: { onConflict?: string };
}

interface SelectSingleResult<T> {
  data: T | null;
  error: null;
}

interface MockSupabase {
  from: (table: string) => {
    upsert: (
      payload: Record<string, unknown>,
      options: { onConflict?: string },
    ) => {
      select: () => {
        single: () => Promise<SelectSingleResult<PreferenceRowLoose>>;
      };
    };
    select: (cols: string) => {
      eq: (
        col: string,
        val: unknown,
      ) => Promise<SelectSingleResult<PreferenceRowLoose[]>>;
    };
  };
  /** Read every upsert call the test made. */
  upsertCalls: UpsertCall[];
  /** Recorded rows (by device_id) visible to subsequent reads. */
  storedRows: Map<string, PreferenceRowLoose[]>;
}

function makeMockSupabase(opts: {
  upsertResponse?: PreferenceRowLoose;
} = {}): MockSupabase {
  const upsertCalls: UpsertCall[] = [];
  const storedRows = new Map<string, PreferenceRowLoose[]>();
  const upsertResponse: PreferenceRowLoose =
    opts.upsertResponse ?? {
      device_id: "dev-1",
      clave: "tema",
      valor: "oscuro",
    };

  function rowsFor(deviceId: string): PreferenceRowLoose[] {
    let rows = storedRows.get(deviceId);
    if (!rows) {
      rows = [];
      storedRows.set(deviceId, rows);
    }
    return rows;
  }

  return {
    from(table: string) {
      return {
        upsert(
          payload: Record<string, unknown>,
          options: { onConflict?: string },
        ) {
          upsertCalls.push({ table, payload, options });
          const deviceId = String(payload.device_id);
          const row: PreferenceRowLoose = {
            device_id: deviceId,
            clave: String(payload.clave),
            valor: String(payload.valor),
          };
          const rows = rowsFor(deviceId);
          const existing = rows.findIndex((r) => r.clave === row.clave);
          if (existing >= 0) rows[existing] = row;
          else rows.push(row);
          return {
            select() {
              return {
                single: async () => ({
                  data: upsertResponse,
                  error: null,
                }),
              };
            },
          };
        },
        select(_cols: string) {
          return {
            eq: async (col: string, val: unknown) => {
              if (col === "device_id") {
                const rows = storedRows.get(String(val)) ?? [];
                return { data: rows, error: null };
              }
              return { data: [], error: null };
            },
          };
        },
      };
    },
    upsertCalls,
    storedRows,
  };
}

// ---------------------------------------------------------------------------
// EPIC3-PREFS-001 — UPSERT happy path (insert + update), keyed by device_id
// ---------------------------------------------------------------------------

describe("saveUserPreference (EPIC3-PREFS-001)", () => {
  it("inserts a new preference when no row exists for (device_id, clave)", async () => {
    const mock = makeMockSupabase({
      upsertResponse: {
        id: 42,
        device_id: "dev-abc",
        clave: "tema",
        valor: "oscuro",
        created_at: "2026-08-20T10:00:00.000Z",
      },
    });

    const row = await saveUserPreference(
      mock as unknown as Parameters<typeof saveUserPreference>[0],
      "dev-abc",
      "tema",
      "oscuro",
    );

    expect(row).toEqual({
      device_id: "dev-abc",
      clave: "tema",
      valor: "oscuro",
    });
    expect(mock.upsertCalls).toHaveLength(1);
    expect(mock.upsertCalls[0]!.table).toBe("user_preferences");
    expect(mock.upsertCalls[0]!.payload).toEqual({
      device_id: "dev-abc",
      clave: "tema",
      valor: "oscuro",
    });
  });

  it("upserts with onConflict targeting the (device_id, clave) unique constraint", async () => {
    const mock = makeMockSupabase();

    await saveUserPreference(
      mock as unknown as Parameters<typeof saveUserPreference>[0],
      "dev-abc",
      "tema",
      "oscuro",
    );

    expect(mock.upsertCalls[0]!.options.onConflict).toBe("device_id,clave");
  });

  it("overwrites the existing row when (device_id, clave) already exists (UPDATE branch)", async () => {
    let capturedPayload: Record<string, unknown> | undefined;
    let capturedOptions: { onConflict?: string } | undefined;
    const mock = {
      from: (table: string) => ({
        upsert: (
          payload: Record<string, unknown>,
          options: { onConflict?: string },
        ) => {
          capturedPayload = payload;
          capturedOptions = options;
          return {
            select: () => ({
              single: async () => ({
                data: {
                  device_id: payload.device_id as string,
                  clave: payload.clave as string,
                  valor: payload.valor as string,
                },
                error: null,
              }),
            }),
          };
        },
      }),
    };

    await saveUserPreference(
      mock as unknown as Parameters<typeof saveUserPreference>[0],
      "dev-abc",
      "tema",
      "oscuro",
    );

    expect(capturedPayload).toEqual({
      device_id: "dev-abc",
      clave: "tema",
      valor: "oscuro",
    });
    expect(capturedOptions!.onConflict).toBe("device_id,clave");
  });

  it("returns the projected { device_id, clave, valor } shape (no id leak)", async () => {
    const mock = makeMockSupabase({
      upsertResponse: {
        id: 999,
        device_id: "dev-abc",
        clave: "tema",
        valor: "oscuro",
        created_at: "2026-08-20T10:00:00.000Z",
      },
    });

    const row = await saveUserPreference(
      mock as unknown as Parameters<typeof saveUserPreference>[0],
      "dev-abc",
      "tema",
      "oscuro",
    );

    expect(row).toEqual({
      device_id: "dev-abc",
      clave: "tema",
      valor: "oscuro",
    });
    expect(Object.keys(row).sort()).toEqual(["clave", "device_id", "valor"]);
    expect((row as unknown as Record<string, unknown>).id).toBeUndefined();
    expect((row as unknown as Record<string, unknown>).created_at).toBeUndefined();
  });

  it("throws a typed Error when the Supabase response has no row (defensive guard)", async () => {
    const mock = {
      from: (_table: string) => ({
        upsert: (
          _payload: Record<string, unknown>,
          _options: { onConflict?: string },
        ) => ({
          select: () => ({
            single: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    };

    await expect(
      saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "tema",
        "oscuro",
      ),
    ).rejects.toThrow(/upsert returned no row/);
  });
});

// ---------------------------------------------------------------------------
// EPIC3-PREFS-002 — Zod validation rejects empty clave / empty valor
// ---------------------------------------------------------------------------

describe("saveUserPreference input validation (EPIC3-PREFS-002)", () => {
  it("rejects an empty clave with ZodError before touching the DB", async () => {
    const mock = makeMockSupabase();

    await expect(
      saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "",
        "oscuro",
      ),
    ).rejects.toThrow();

    expect(mock.upsertCalls).toHaveLength(0);
  });

  it("rejects an empty valor with ZodError before touching the DB", async () => {
    const mock = makeMockSupabase();

    await expect(
      saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "tema",
        "",
      ),
    ).rejects.toThrow();

    expect(mock.upsertCalls).toHaveLength(0);
  });

  it("the thrown error is a ZodError (not a plain Error)", async () => {
    const mock = makeMockSupabase();

    try {
      await saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "",
        "oscuro",
      );
      throw new Error("expected saveUserPreference to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      const anyErr = err as Error & { issues?: unknown[]; name?: string };
      expect(anyErr.name).toBe("ZodError");
      expect(Array.isArray(anyErr.issues)).toBe(true);
      const claveIssue = (anyErr.issues as Array<{ path: (string | number)[] }>).find(
        (i) => i.path[0] === "clave",
      );
      expect(claveIssue).toBeDefined();
    }
  });

  it("Zod issue path is ['clave'] when clave is empty (drift prevention)", async () => {
    const mock = makeMockSupabase();

    try {
      await saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "",
        "oscuro",
      );
    } catch (err) {
      const issues = (err as Error & { issues: Array<{ path: (string | number)[] }> }).issues;
      expect(issues.some((i) => i.path[0] === "clave")).toBe(true);
    }
  });

  it("Zod issue path is ['valor'] when valor is empty (drift prevention)", async () => {
    const mock = makeMockSupabase();

    try {
      await saveUserPreference(
        mock as unknown as Parameters<typeof saveUserPreference>[0],
        "dev-abc",
        "tema",
        "",
      );
    } catch (err) {
      const issues = (err as Error & { issues: Array<{ path: (string | number)[] }> }).issues;
      expect(issues.some((i) => i.path[0] === "valor")).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// EPIC3-PREFS-003 — getUserPreferences returns Record<string, string>
// ---------------------------------------------------------------------------

describe("getUserPreferences (EPIC3-PREFS-003)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns a Record<string, string> mapping clave → valor for the device", async () => {
    const prefRows: PreferenceRowLoose[] = [
      { device_id: "dev-abc", clave: "tema", valor: "oscuro" },
      { device_id: "dev-abc", clave: "presupuesto_max", valor: "1500000" },
    ];
    const mock = makeMockSupabase();
    mock.storedRows.set("dev-abc", prefRows);

    const map = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-abc",
    );

    expect(map).toEqual({
      tema: "oscuro",
      presupuesto_max: "1500000",
    });
  });

  it("returns an empty Record when the device has no preferences", async () => {
    const mock = makeMockSupabase();
    const map = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-abc",
    );
    expect(map).toEqual({});
  });

  it("filters to the requested deviceId via .eq('device_id', deviceId)", async () => {
    let capturedCol: string | undefined;
    let capturedVal: string | undefined;
    const stubClient = {
      from: (_table: string) => ({
        select: () => ({
          eq: (col: string, val: string) => {
            capturedCol = col;
            capturedVal = val;
            return Promise.resolve({ data: [], error: null });
          },
        }),
      }),
    };

    await getUserPreferences(
      stubClient as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-xyz",
    );

    expect(capturedCol).toBe("device_id");
    expect(capturedVal).toBe("dev-xyz");
  });

  it("returns an empty Record when the Supabase response has null data (defensive default)", async () => {
    const stubClient = {
      from: (_table: string) => ({
        select: () => ({
          eq: async () => ({ data: null, error: null }),
        }),
      }),
    };

    const map = await getUserPreferences(
      stubClient as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-abc",
    );

    expect(map).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Phase 5 — save/load round-trip keyed by device_id, and chitchat isolation
// ---------------------------------------------------------------------------

describe("Phase 5 — preference round-trip keyed by device_id", () => {
  it("saves a durable preference and reads it back by the SAME device_id", async () => {
    const mock = makeMockSupabase();
    const supabase = mock as unknown as Parameters<typeof saveUserPreference>[0];

    await saveUserPreference(supabase, "dev-round", "talla", "42");
    await saveUserPreference(supabase, "dev-round", "presupuesto_max", "1500000");

    const map = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-round",
    );

    expect(map).toEqual({
      talla: "42",
      presupuesto_max: "1500000",
    });
  });

  it("isolates preferences per device_id (no cross-device leakage)", async () => {
    const mock = makeMockSupabase();
    const supabase = mock as unknown as Parameters<typeof saveUserPreference>[0];

    await saveUserPreference(supabase, "dev-A", "talla", "42");
    await saveUserPreference(supabase, "dev-B", "talla", "38");

    const mapA = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-A",
    );
    const mapB = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-B",
    );

    expect(mapA).toEqual({ talla: "42" });
    expect(mapB).toEqual({ talla: "38" });
  });

  it("does NOT persist chitchat — empty clave/valor is rejected before any write", async () => {
    // The agent must discard chitchat ("gracias"). The validation layer
    // enforces this: an empty value (the hallmark of non-durable input)
    // throws and produces zero writes.
    const mock = makeMockSupabase();
    const supabase = mock as unknown as Parameters<typeof saveUserPreference>[0];

    await expect(
      saveUserPreference(supabase, "dev-chat", "saludo", ""),
    ).rejects.toThrow();

    expect(mock.upsertCalls).toHaveLength(0);
    const map = await getUserPreferences(
      mock as unknown as Parameters<typeof getUserPreferences>[0],
      "dev-chat",
    );
    expect(map).toEqual({});
  });
});
