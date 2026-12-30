/**
 * Unit tests for `src/lib/sessions.ts` — TASK-EPIC2-005 / EPIC2-API-001..004.
 *
 * Spec coverage:
 *   - EPIC2-API-001 — cookie-first session resolution + new UUID fallback
 *   - EPIC2-MSG-002 — `append_message` RPC wrapper (`appendMessage`)
 *   - EPIC2-CTX-004  — `loadRecentMessages` delegates to `@/lib/context`
 *
 * Strategy
 * --------
 * `getOrCreateSession` is exercised against an `AstroCookies`-shaped mock.
 * `appendMessage` is exercised against a Supabase-shaped mock that records
 * the RPC call so we can assert argument shape. `loadRecentMessages` is
 * re-exported from `@/lib/context`, so we assert it delegates by importing
 * the same symbol and verifying the underlying loader is the one used.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AstroCookies } from "astro";
import {
  getOrCreateSession,
  appendMessage,
  loadRecentMessages,
  backfillSessionDevice,
  renameSession,
  setSessionPinned,
} from "@/lib/sessions";

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

interface CookieEntry {
  value: string;
  options: Record<string, unknown>;
}

function createCookieStore(initial: Record<string, string> = {}): {
  cookies: AstroCookies;
  store: Map<string, CookieEntry>;
} {
  const store = new Map<string, CookieEntry>();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, { value: v, options: {} });
  }

  const cookies = {
    get(name: string) {
      const entry = store.get(name);
      return entry
        ? { value: entry.value, json: () => JSON.parse(entry.value) }
        : undefined;
    },
    set(name: string, value: string, options: Record<string, unknown> = {}) {
      store.set(name, { value, options });
    },
    has(name: string) {
      return store.has(name);
    },
    delete(name: string) {
      store.delete(name);
    },
    headers() {
      return new Headers();
    },
  } as unknown as AstroCookies;

  return { cookies, store };
}

interface RpcCall {
  function: string;
  args: Record<string, unknown>;
}

/** A `chat_sessions` row as returned by the existence / ownership probe. */
interface SessionRow {
  archived_at?: string | null;
  device_id?: string | null;
}

function createSupabaseMock(opts: {
  rpcError?: Error | null;
  rpcResult?: unknown;
  selectMessages?: Array<{ id: number; role: "user" | "assistant"; content: string; created_at: string }>;
  insertError?: Error | null;
  updateError?: Error | null;
  /**
   * Per-`session_id` row returned by the
   * `from().select().eq('session_id', id).maybeSingle()` probe. Use `null`
   * (or omit the key) to model a missing row. Supports both the archived
   * probe (`archived_at`) and the body ownership probe (`device_id`).
   */
  sessionRows?: Record<string, SessionRow | null>;
  /** Makes every `select().eq().maybeSingle()` reject (probe failure). */
  selectError?: Error | null;
} = {}) {
  const rpcCalls: RpcCall[] = [];
  const updateCalls: Array<{ payload: unknown; session_id: string | null }> = [];
  const sessionRows = opts.sessionRows ?? {};

  const mock: any = {
    rpc: vi.fn(async (functionName: string, args: Record<string, unknown>) => {
      rpcCalls.push({ function: functionName, args });
      if (opts.rpcError) throw opts.rpcError;
      return { data: opts.rpcResult ?? { id: 1, session_id: args.p_session_id, role: args.p_role, content: args.p_content, tokens: args.p_tokens ?? null, created_at: new Date().toISOString() }, error: null };
    }),
    from: vi.fn((table: string) => {
      if (table !== "chat_sessions") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        insert: vi.fn(async (payload: unknown) => {
          if (opts.insertError) throw opts.insertError;
          return { data: { id: 1, session_id: (payload as any).session_id, messages_jsonb: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, error: null };
        }),
        select: vi.fn(() => ({
          eq: vi.fn((_column: string, value: string) => ({
            maybeSingle: vi.fn(async () => {
              if (opts.selectError) throw opts.selectError;
              const row = value in sessionRows ? sessionRows[value] : null;
              if (row === null || row === undefined) return { data: null, error: null };
              return { data: row, error: null };
            }),
          })),
        })),
        update: vi.fn((payload: unknown) => ({
          eq: vi.fn(async (_col: string, value: string) => {
            updateCalls.push({ payload, session_id: value });
            return { data: null, error: opts.updateError ?? null };
          }),
        })),
      };
    }),
  };

  return { mock, rpcCalls, updateCalls };
}

// -----------------------------------------------------------------------------
// getOrCreateSession
// -----------------------------------------------------------------------------

describe("getOrCreateSession (EPIC2-API-001)", () => {
  beforeEach(() => {
    // Ensure randomUUID returns a deterministic value during tests for
    // snapshot stability. We don't monkey-patch global crypto.randomUUID
    // (would leak across test files) — we just verify the call returns
    // a non-empty UUID-shaped string.
  });

  it("returns the existing cookie value when present", async () => {
    const { cookies, store } = createCookieStore({
      chat_session_id: "cookie-session-abc",
    });
    const { mock } = createSupabaseMock();
    const sessionId = await getOrCreateSession(cookies, undefined, mock);
    expect(sessionId).toBe("cookie-session-abc");
    expect(store.has("chat_session_id")).toBe(true);
  });

  it("falls back to body session_id when cookie is missing", async () => {
    const { cookies, store } = createCookieStore();
    const { mock } = createSupabaseMock();
    const sessionId = await getOrCreateSession(cookies, "body-session-xyz", mock);
    expect(sessionId).toBe("body-session-xyz");
    // The body value gets promoted to the cookie for subsequent requests.
    expect(store.get("chat_session_id")?.value).toBe("body-session-xyz");
  });

  it("prefers the cookie over the body session_id when the body is not a valid same-device session", async () => {
    // Under the new rule the cookie wins only when the body session_id is
    // NOT an ownership-verified same-device session. Here the body row
    // exists but belongs to a DIFFERENT device → the switch is rejected and
    // the persistent cookie wins (default-identity contract).
    const { cookies } = createCookieStore({
      chat_session_id: "cookie-wins",
    });
    const { mock } = createSupabaseMock({
      sessionRows: { "body-loses": { device_id: "other-device" } },
    });
    const sessionId = await getOrCreateSession(cookies, "body-loses", mock);
    expect(sessionId).toBe("cookie-wins");
  });

  it("mints a new UUID and sets the cookie when both are missing", async () => {
    const { cookies, store } = createCookieStore();
    const { mock } = createSupabaseMock();
    const sessionId = await getOrCreateSession(cookies, undefined, mock);
    // UUID v4 shape: 8-4-4-4-12 hex digits
    expect(sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(store.get("chat_session_id")?.value).toBe(sessionId);
  });

  it("writes the cookie with HttpOnly, SameSite=Lax, 30-day Max-Age", async () => {
    const { cookies, store } = createCookieStore();
    const { mock } = createSupabaseMock();
    await getOrCreateSession(cookies, undefined, mock);
    const entry = store.get("chat_session_id");
    expect(entry).toBeDefined();
    expect(entry!.options.httpOnly).toBe(true);
    expect(entry!.options.sameSite).toBe("lax");
    expect(entry!.options.maxAge).toBe(60 * 60 * 24 * 30); // 30 days in seconds
    expect(entry!.options.secure).toBe(false); // dev — flipped on in prod
    expect(entry!.options.path).toBe("/");
  });

  it("sets secure=true on the cookie in production builds", async () => {
    const original = process.env.NODE_ENV;
    try {
      (process.env as any).NODE_ENV = "production";
      const { cookies, store } = createCookieStore();
      const { mock } = createSupabaseMock();
      await getOrCreateSession(cookies, undefined, mock);
      const entry = store.get("chat_session_id");
      expect(entry!.options.secure).toBe(true);
    } finally {
      (process.env as any).NODE_ENV = original;
    }
  });

  it("inserts a chat_sessions row when minting a new session", async () => {
    const { cookies } = createCookieStore();
    const { mock } = createSupabaseMock();
    await getOrCreateSession(cookies, undefined, mock);
    // The Supabase `from('chat_sessions').insert(...)` call must have run.
    expect(mock.from).toHaveBeenCalledWith("chat_sessions");
    const fromResult = mock.from.mock.results[0].value;
    expect(fromResult.insert).toHaveBeenCalledTimes(1);
    const insertArg = fromResult.insert.mock.calls[0][0];
    expect(insertArg.session_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(insertArg.messages_jsonb).toEqual([]);
  });

  it("does NOT insert a chat_sessions row when reusing an existing session", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "already-there",
    });
  const { mock } = createSupabaseMock({ sessionRows: { "already-there": { archived_at: null } } });
  await getOrCreateSession(cookies, undefined, mock);
  // Epic 3 added an `archived_at` probe (select().eq().maybeSingle()) before
    // reusing a cookie, so `from('chat_sessions')` IS called once for the
    // probe. But the INSERT branch MUST NOT run — we're reusing, not minting.
    expect(mock.from).toHaveBeenCalledTimes(1);
    const chain = mock.from.mock.results[0]!.value;
    expect(chain.insert).not.toHaveBeenCalled();
    expect(chain.select).toHaveBeenCalled();
  });

  it("creates a new chat_sessions row when the body session_id does not exist", async () => {
    // A freshly-minted client id ("Nuevo chat") is not yet in the DB. Under
    // the new rule the body id is ownership-verified by absence → we INSERT a
    // real new row (previously this was a trust-only promote with no write).
    const { cookies, store } = createCookieStore();
    const { mock } = createSupabaseMock();
    const sessionId = await getOrCreateSession(
      cookies,
      "fresh-body-id",
      mock,
      "device-123",
      "Hola mundo",
    );
    expect(sessionId).toBe("fresh-body-id");
    // Existence probe (select) + INSERT = 2 from() calls.
    expect(mock.from).toHaveBeenCalledTimes(2);
    const insertChain = mock.from.mock.results[1]!.value;
    expect(insertChain.insert).toHaveBeenCalledTimes(1);
    const insertArg = insertChain.insert.mock.calls[0]![0];
    expect(insertArg.session_id).toBe("fresh-body-id");
    expect(insertArg.device_id).toBe("device-123");
    expect(insertArg.title).toBe("Hola mundo");
    expect(insertArg.messages_jsonb).toEqual([]);
    // The new id is promoted to the cookie for subsequent requests.
    expect(store.get("chat_session_id")?.value).toBe("fresh-body-id");
  });

  it("switches to an explicit same-device body session_id without inserting", async () => {
    // Ownership-verified: the row exists and its device_id matches the
    // request → switch to that conversation. No INSERT (the row exists).
    const { cookies, store } = createCookieStore({
      chat_session_id: "cookie-old",
    });
    const { mock } = createSupabaseMock({
      sessionRows: { "switch-id": { device_id: "device-1" } },
    });
    const sessionId = await getOrCreateSession(
      cookies,
      "switch-id",
      mock,
      "device-1",
      "Título",
    );
    expect(sessionId).toBe("switch-id");
    // Only the existence/ownership probe ran; no INSERT.
    expect(mock.from).toHaveBeenCalledTimes(1);
    expect(mock.from.mock.results[0]!.value.insert).not.toHaveBeenCalled();
    // Cookie is updated to the switched session.
    expect(store.get("chat_session_id")?.value).toBe("switch-id");
  });

  it("rejects a body session_id whose device_id mismatches the request", async () => {
    // Security: a client must not read another device's session. The body id
    // belongs to a different device → the switch is rejected and the
    // persistent cookie wins (default identity).
    const { cookies, store } = createCookieStore({
      chat_session_id: "cookie-wins",
    });
    const { mock } = createSupabaseMock({
      sessionRows: {
        "other-device-session": { device_id: "device-evil" },
        "cookie-wins": { archived_at: null },
      },
    });
    const sessionId = await getOrCreateSession(
      cookies,
      "other-device-session",
      mock,
      "device-good",
      null,
    );
    expect(sessionId).toBe("cookie-wins");
    // Body probe ran, then the cookie path probed archived_at, then the
    // Bug 1 device_id backfill ran (read probe + UPDATE) → 4 from() calls.
    expect(mock.from).toHaveBeenCalledTimes(4);
    expect(store.get("chat_session_id")?.value).toBe("cookie-wins");
  });

  it("switches to a body session_id when both the row and request are anonymous (null device)", async () => {
    // "(or both are null/empty)" branch: anonymous row + anonymous request
    // are considered the same owner → switch is allowed.
    const { cookies } = createCookieStore({ chat_session_id: "cookie-x" });
    const { mock } = createSupabaseMock({
      sessionRows: { "anon-session": { device_id: null } },
    });
    const sessionId = await getOrCreateSession(
      cookies,
      "anon-session",
      mock,
      null,
    );
    expect(sessionId).toBe("anon-session");
    expect(mock.from).toHaveBeenCalledTimes(1);
    expect(mock.from.mock.results[0]!.value.insert).not.toHaveBeenCalled();
  });

  it("propagates Supabase insert errors as thrown errors", async () => {
    const { cookies } = createCookieStore();
    const { mock } = createSupabaseMock({
      insertError: new Error("FK violation: chat_sessions.session_id"),
    });
    await expect(
      getOrCreateSession(cookies, undefined, mock),
    ).rejects.toThrow(/FK violation/);
  });
});

// -----------------------------------------------------------------------------
// EPIC3-CLEAN-004 — getOrCreateSession skips archived sessions
// -----------------------------------------------------------------------------

describe("getOrCreateSession — archived session skip (EPIC3-CLEAN-004)", () => {
  it("mints a fresh UUID when the cookie resolves to an archived session", async () => {
    // Cookie points at an archived row. The probe (select archived_at) returns
    // a non-null timestamp, so the helper MUST discard the cookie and mint
    // a new UUID.
    const { cookies, store } = createCookieStore({
      chat_session_id: "archived-cookie-id",
    });
    const { mock } = createSupabaseMock({
      sessionRows: { "archived-cookie-id": { archived_at: "2026-08-01T00:00:00.000Z" } },
    });

    const sessionId = await getOrCreateSession(cookies, undefined, mock);
    expect(sessionId).not.toBe("archived-cookie-id");
    expect(sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    // The cookie was REWRITTEN to the new minted id (so subsequent requests
    // do not retry the archived probe).
    expect(store.get("chat_session_id")?.value).toBe(sessionId);
  });

  it("queries chat_sessions.archived_at when reusing a cookie (probes the row)", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "active-cookie-id",
    });
    const { mock } = createSupabaseMock({ sessionRows: { "active-cookie-id": { archived_at: null } } });
    await getOrCreateSession(cookies, undefined, mock);

    // The probe MUST hit chat_sessions via from().select().eq() (no insert).
    expect(mock.from).toHaveBeenCalledWith("chat_sessions");
    const chain = mock.from.mock.results[0]!.value;
    expect(chain.select).toHaveBeenCalled();
    const eq = chain.select.mock.results[0]!.value.eq;
    expect(eq).toHaveBeenCalledWith("session_id", "active-cookie-id");
  });

  it("does NOT probe archived_at on a fresh mint (anonymous first visit)", async () => {
    const { cookies } = createCookieStore();
    const { mock } = createSupabaseMock();
    await getOrCreateSession(cookies, undefined, mock);

    // Anonymous mint only triggers an INSERT, no SELECT probe (there is no
    // candidate id to probe).
    const fromCalls = mock.from.mock.calls.map((c: unknown[]) => c[0]);
    expect(fromCalls).toEqual(["chat_sessions"]);
    // The chain returned only had `insert` called (no `select`).
    const chain = mock.from.mock.results[0]!.value;
    expect(chain.insert).toHaveBeenCalledTimes(1);
    expect(chain.select).not.toHaveBeenCalled();
  });

  it("probes chat_sessions for a body session_id (existence/ownership check)", async () => {
    // Under the new rule a body session_id is ownership-verified: the helper
    // MUST hit chat_sessions (select().eq('session_id')) to decide whether to
    // switch (row exists, same device), reject (mismatch), or create (absent).
    const { cookies } = createCookieStore();
    const { mock } = createSupabaseMock({
      sessionRows: { "body-session": { device_id: "device-1" } },
    });
    const sessionId = await getOrCreateSession(
      cookies,
      "body-session",
      mock,
      "device-1",
    );
    expect(sessionId).toBe("body-session");
    // The ownership probe ran against chat_sessions.
    expect(mock.from).toHaveBeenCalledWith("chat_sessions");
    const chain = mock.from.mock.results[0]!.value;
    expect(chain.select).toHaveBeenCalled();
    const eq = chain.select.mock.results[0]!.value.eq;
    expect(eq).toHaveBeenCalledWith("session_id", "body-session");
  });

  it("reuses an active cookie value when archived_at is NULL (existing behavior preserved)", async () => {
    const { cookies, store } = createCookieStore({
      chat_session_id: "active-cookie-id",
    });
    const { mock } = createSupabaseMock({ sessionRows: { "active-cookie-id": { archived_at: null } } });
    const sessionId = await getOrCreateSession(cookies, undefined, mock);
    expect(sessionId).toBe("active-cookie-id");
    // Cookie retained (re-set with refreshed maxAge).
    expect(store.get("chat_session_id")?.value).toBe("active-cookie-id");
  });

  it("treats a missing row (data === null) as NOT archived — reuses the cookie", async () => {
    // Probe returned no row (cookie points at a non-existent session).
    // We don't crash, we don't mint; we just trust the cookie value —
    // matches the existing "trust existing ids" contract from EPIC2-API-001.
    const { cookies } = createCookieStore({
      chat_session_id: "ghost-session",
    });
    const { mock } = createSupabaseMock(); // default select returns { data: null }
    const sessionId = await getOrCreateSession(cookies, undefined, mock);
    expect(sessionId).toBe("ghost-session");
  });

  it("treats a probe failure (throw) as a propagated error", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "will-fail",
    });
    const { mock } = createSupabaseMock({
      selectError: new Error("Postgres timeout"),
    });
    await expect(
      getOrCreateSession(cookies, undefined, mock),
    ).rejects.toThrow(/Postgres timeout/);
  });

  it("INSERTs a chat_sessions row when the cookie was archived (new row after mint)", async () => {
    // After minting a fresh UUID for an archived cookie, the helper MUST
    // INSERT a new chat_sessions row so the downstream append_message RPC
    // has a valid FK target.
    const { cookies } = createCookieStore({
      chat_session_id: "archived-cookie",
    });
    const { mock } = createSupabaseMock({
      sessionRows: { "archived-cookie": { archived_at: "2026-08-01T00:00:00.000Z" } },
    });
    await getOrCreateSession(cookies, undefined, mock);

    // Two `from('chat_sessions')` calls total: the probe (first) and the
    // INSERT (second). The INSERT must be the second one — proves the
    // helper only minted AFTER seeing the archived flag.
    expect(mock.from).toHaveBeenCalledTimes(2);
    const insertChain = mock.from.mock.results[1]!.value;
    expect(insertChain.insert).toHaveBeenCalledTimes(1);
    const insertArg = insertChain.insert.mock.calls[0]![0];
    expect(insertArg.session_id).not.toBe("archived-cookie");
    expect(insertArg.messages_jsonb).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// appendMessage
// -----------------------------------------------------------------------------

describe("appendMessage (EPIC2-MSG-002)", () => {
  it("calls the append_message RPC with (session_id, role, content)", async () => {
    const { mock, rpcCalls } = createSupabaseMock();
    await appendMessage(mock, "sess-1", "user", "Hola");
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("append_message");
    expect(rpcCalls[0]!.args).toEqual({
      p_session_id: "sess-1",
      p_role: "user",
      p_content: "Hola",
      p_tokens: null,
    });
  });

  it("forwards the optional tokens parameter to the RPC", async () => {
    const { mock, rpcCalls } = createSupabaseMock();
    await appendMessage(mock, "sess-1", "assistant", "Respuesta larga", 187);
    expect(rpcCalls[0]!.args.p_tokens).toBe(187);
  });

  it("returns the inserted row from the RPC", async () => {
    const { mock } = createSupabaseMock({
      rpcResult: {
        id: 42,
        session_id: "sess-1",
        role: "assistant",
        content: "Hola",
        tokens: 5,
        created_at: "2025-08-20T10:00:00.000Z",
      },
    });
    const row = await appendMessage(mock, "sess-1", "assistant", "Hola", 5);
    expect(row.id).toBe(42);
    expect(row.role).toBe("assistant");
    expect(row.tokens).toBe(5);
  });

  it("propagates RPC errors as thrown errors", async () => {
    const { mock } = createSupabaseMock({
      rpcError: new Error("RLS violation"),
    });
    await expect(
      appendMessage(mock, "sess-1", "user", "Hola"),
    ).rejects.toThrow(/RLS violation/);
  });
});

// -----------------------------------------------------------------------------
// backfillSessionDevice (Bug 1) — link a cookie session to this device
// -----------------------------------------------------------------------------

describe("backfillSessionDevice (Bug 1 sidebar)", () => {
  it("updates device_id when the stored value is NULL", async () => {
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "sess-null": { device_id: null } },
    });
    await backfillSessionDevice(mock, "sess-null", "device-abc");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.payload).toEqual({ device_id: "device-abc" });
    expect(updateCalls[0]!.session_id).toBe("sess-null");
  });

  it("updates device_id when the stored value DIFFERS", async () => {
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "sess-other": { device_id: "old-device" } },
    });
    await backfillSessionDevice(mock, "sess-other", "new-device");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.payload).toEqual({ device_id: "new-device" });
  });

  it("does NOT update when the stored device_id already matches", async () => {
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "sess-match": { device_id: "device-abc" } },
    });
    await backfillSessionDevice(mock, "sess-match", "device-abc");
    expect(updateCalls).toHaveLength(0);
  });

  it("is a no-op for a missing (ghost) session", async () => {
    const { mock, updateCalls } = createSupabaseMock({}); // no row
    await backfillSessionDevice(mock, "ghost", "device-abc");
    expect(updateCalls).toHaveLength(0);
  });

  it("is a no-op when deviceId is empty", async () => {
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "sess-x": { device_id: null } },
    });
    await backfillSessionDevice(mock, "sess-x", "");
    expect(updateCalls).toHaveLength(0);
  });

  it("propagates the update error as a thrown error", async () => {
    const { mock } = createSupabaseMock({
      sessionRows: { "sess-null": { device_id: null } },
      updateError: new Error("RLS denied update"),
    });
    await expect(
      backfillSessionDevice(mock, "sess-null", "device-abc"),
    ).rejects.toThrow(/RLS denied update/);
  });
});

describe("getOrCreateSession — cookie-reuse backfill (Bug 1)", () => {
  it("backfills a reused cookie session when device_id is NULL and deviceId is provided", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "legacy-cookie",
    });
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "legacy-cookie": { archived_at: null, device_id: null } },
    });
    const sessionId = await getOrCreateSession(
      cookies,
      undefined,
      mock,
      "device-abc",
    );
    expect(sessionId).toBe("legacy-cookie");
    // No INSERT (reuse) — but the device_id backfill UPDATE must run.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.payload).toEqual({ device_id: "device-abc" });
  });

  it("backfills a reused cookie session when the stored device_id DIFFERS", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "legacy-cookie",
    });
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: {
        "legacy-cookie": { archived_at: null, device_id: "old-device" },
      },
    });
    await getOrCreateSession(cookies, undefined, mock, "device-abc");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.payload).toEqual({ device_id: "device-abc" });
  });

  it("does NOT backfill a reused cookie when the stored device_id already matches", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "matched-cookie",
    });
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: {
        "matched-cookie": { archived_at: null, device_id: "device-abc" },
      },
    });
    await getOrCreateSession(cookies, undefined, mock, "device-abc");
    expect(updateCalls).toHaveLength(0);
  });

  it("does NOT backfill when deviceId is absent (anonymous client)", async () => {
    const { cookies } = createCookieStore({
      chat_session_id: "anon-cookie",
    });
    const { mock, updateCalls } = createSupabaseMock({
      sessionRows: { "anon-cookie": { archived_at: null, device_id: null } },
    });
    await getOrCreateSession(cookies, undefined, mock, null);
    expect(updateCalls).toHaveLength(0);
  });
});

// -----------------------------------------------------------------------------
// renameSession / setSessionPinned — migration 0021 write RPC wrappers
// -----------------------------------------------------------------------------

describe("renameSession / setSessionPinned (migration 0021)", () => {
  it("renameSession calls the rename_session RPC with (session_id, title, device_id)", async () => {
    const { mock, rpcCalls } = createSupabaseMock({ rpcResult: true });
    const ok = await renameSession(mock, "sess-1", "device-1", "Nuevo nombre");
    expect(ok).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("rename_session");
    expect(rpcCalls[0]!.args).toEqual({
      p_session_id: "sess-1",
      p_title: "Nuevo nombre",
      p_device_id: "device-1",
    });
  });

  it("renameSession returns false when no row matched (data !== true)", async () => {
    const { mock } = createSupabaseMock({ rpcResult: false });
    const ok = await renameSession(mock, "sess-1", "device-1", "X");
    expect(ok).toBe(false);
  });

  it("renameSession propagates RPC errors as thrown errors", async () => {
    const { mock } = createSupabaseMock({ rpcError: new Error("RLS denied") });
    await expect(
      renameSession(mock, "sess-1", "device-1", "X"),
    ).rejects.toThrow(/RLS denied/);
  });

  it("setSessionPinned calls set_session_pinned with the pin flag", async () => {
    const { mock, rpcCalls } = createSupabaseMock({ rpcResult: true });
    const ok = await setSessionPinned(mock, "sess-1", "device-1", true);
    expect(ok).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("set_session_pinned");
    expect(rpcCalls[0]!.args).toEqual({
      p_session_id: "sess-1",
      p_pinned: true,
      p_device_id: "device-1",
    });
  });

  it("setSessionPinned returns false when unpinning a row that did not match", async () => {
    const { mock } = createSupabaseMock({ rpcResult: false });
    const ok = await setSessionPinned(mock, "sess-1", "device-1", false);
    expect(ok).toBe(false);
  });

  it("setSessionPinned propagates RPC errors as thrown errors", async () => {
    const { mock } = createSupabaseMock({ rpcError: new Error("timeout") });
    await expect(
      setSessionPinned(mock, "sess-1", "device-1", true),
    ).rejects.toThrow(/timeout/);
  });
});

// -----------------------------------------------------------------------------
// loadRecentMessages — delegation contract
// -----------------------------------------------------------------------------

describe("loadRecentMessages (EPIC2-CTX-004)", () => {
  it("re-exports the same symbol as @/lib/context.loadRecentMessages (delegation)", async () => {
    // Identity check: sessions.loadRecentMessages MUST be the same function
    // object as context.loadRecentMessages. Re-exporting (not re-implementing)
    // means a single source of truth for the loader.
    const { loadRecentMessages: contextLoader } = await import("@/lib/context");
    expect(loadRecentMessages).toBe(contextLoader);
  });
});
