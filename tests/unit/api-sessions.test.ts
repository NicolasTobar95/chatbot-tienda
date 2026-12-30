/**
 * Unit tests for `GET /api/sessions` — the sidebar conversation list,
 * including the Bug 1 device_id backfill of the current cookie session.
 *
 * Also covers `PATCH /api/sessions` — the rename + pin/unpin endpoint
 * (migration 0021) that calls `rename_session` / `set_session_pinned`.
 *
 * Strategy: mock `@/lib/supabase.getServerSupabase` to return a fake client
 * that backs `from('chat_sessions')` (for the backfill probe + UPDATE),
 * `rpc('list_user_sessions')` (for the real `listSessions`), and the write
 * RPCs `rename_session` / `set_session_pinned` (for `PATCH`). The route
 * module is imported dynamically after the mock settles (vitest hoists
 * `vi.mock`).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { APIRoute } from "astro";

// Module mocks — declared hoisted so the route import resolves to fakes.
let mockSupabase: any;
let mockGetServerSupabase: ReturnType<typeof vi.fn>;

vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

type SessionRow = { device_id?: string | null; archived_at?: string | null };

interface SessionState {
  rows: Record<string, SessionRow | null>;
  listRows: unknown[];
  updateCalls: Array<{ payload: unknown; session_id: string }>;
  /** Return value of `rename_session` RPC (true = matched a row). */
  renameResult: boolean;
  /** Return value of `set_session_pinned` RPC (true = matched a row). */
  pinResult: boolean;
  /** Recorded calls to the write RPCs (name + args). */
  writeCalls: Array<{ name: string; args: Record<string, unknown> }>;
  /** When set, the write RPCs reject with this error. */
  rpcError: Error | null;
}

const state: SessionState = {
  rows: {},
  listRows: [],
  updateCalls: [],
  renameResult: true,
  pinResult: true,
  writeCalls: [],
  rpcError: null,
};

function resetState() {
  state.rows = {};
  state.listRows = [];
  state.updateCalls = [];
  state.renameResult = true;
  state.pinResult = true;
  state.writeCalls = [];
  state.rpcError = null;
}

function makeSupabaseMock() {
  return {
    rpc: vi.fn(async (functionName: string, args: Record<string, unknown>) => {
      if (state.rpcError) throw state.rpcError;
      if (functionName === "list_user_sessions") {
        return { data: state.listRows, error: null };
      }
      if (functionName === "rename_session") {
        state.writeCalls.push({ name: functionName, args });
        return { data: state.renameResult, error: null };
      }
      if (functionName === "set_session_pinned") {
        state.writeCalls.push({ name: functionName, args });
        return { data: state.pinResult, error: null };
      }
      return { data: null, error: new Error(`Unexpected RPC: ${functionName}`) };
    }),
    from: vi.fn((table: string) => {
      if (table !== "chat_sessions") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: vi.fn(() => ({
          eq: vi.fn((_col: string, value: string) => ({
            maybeSingle: vi.fn(async () => {
              const row = value in state.rows ? state.rows[value] : null;
              if (row === null || row === undefined) return { data: null, error: null };
              return { data: row, error: null };
            }),
          })),
        })),
        update: vi.fn((payload: unknown) => ({
          eq: vi.fn(async (_col: string, value: string) => {
            state.updateCalls.push({ payload, session_id: value });
            return { data: null, error: null };
          }),
        })),
      };
    }),
  };
}

function createContext(
  url: string,
  cookieSessionId: string | undefined,
): any {
  return {
    url: new URL(url),
    cookies: {
      get: (name: string) =>
        name === "chat_session_id" && cookieSessionId
          ? { value: cookieSessionId }
          : undefined,
      set: () => undefined,
      has: () => false,
      delete: () => undefined,
      headers: () => new Headers(),
    },
    request: new Request(url),
    params: {},
    props: {},
    locals: {},
    redirect: () => new Response(),
  };
}

describe("GET /api/sessions — Bug 1 backfill", () => {
  let routeModule: { GET: APIRoute };

  beforeEach(async () => {
    resetState();
    mockSupabase = makeSupabaseMock();
    mockGetServerSupabase = vi.fn(() => mockSupabase);
    routeModule = await import("@/pages/api/sessions");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("backfills the cookie session device_id before listing when stored is NULL", async () => {
    state.rows = { "cookie-abc": { device_id: null } };
    state.listRows = [
      { session_id: "cookie-abc", title: "Chat", updated_at: "2026-08-20T10:00:00.000Z" },
    ];

    const res = await routeModule.GET(
      createContext("http://localhost/api/sessions?device_id=device-xyz", "cookie-abc"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversations).toHaveLength(1);

    expect(state.updateCalls).toHaveLength(1);
    expect(state.updateCalls[0]!.payload).toEqual({ device_id: "device-xyz" });
    expect(state.updateCalls[0]!.session_id).toBe("cookie-abc");
  });

  it("backfills the cookie session when the stored device_id DIFFERS", async () => {
    state.rows = { "cookie-abc": { device_id: "old-device" } };
    state.listRows = [];

    const res = await routeModule.GET(
      createContext("http://localhost/api/sessions?device_id=device-xyz", "cookie-abc"),
    );
    expect(res.status).toBe(200);
    expect(state.updateCalls).toHaveLength(1);
    expect(state.updateCalls[0]!.payload).toEqual({ device_id: "device-xyz" });
  });

  it("does NOT update when the stored device_id already matches", async () => {
    state.rows = { "cookie-abc": { device_id: "device-xyz" } };
    state.listRows = [];

    const res = await routeModule.GET(
      createContext("http://localhost/api/sessions?device_id=device-xyz", "cookie-abc"),
    );
    expect(res.status).toBe(200);
    expect(state.updateCalls).toHaveLength(0);
  });

  it("returns [] for an empty device_id without any backfill", async () => {
    const res = await routeModule.GET(
      createContext("http://localhost/api/sessions?device_id=", "cookie-abc"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversations).toEqual([]);
    expect(state.updateCalls).toHaveLength(0);
  });

  it("still lists conversations without a cookie (no backfill needed)", async () => {
    state.listRows = [
      { session_id: "s1", title: null, updated_at: "2026-08-20T10:00:00.000Z" },
    ];

    const res = await routeModule.GET(
      createContext("http://localhost/api/sessions?device_id=device-xyz", undefined),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.conversations).toHaveLength(1);
    expect(state.updateCalls).toHaveLength(0);
  });
});

// -----------------------------------------------------------------------------
// PATCH /api/sessions — rename + pin/unpin (migration 0021)
// -----------------------------------------------------------------------------

describe("PATCH /api/sessions — rename + pin", () => {
  let routeModule: { PATCH: APIRoute };

  beforeEach(async () => {
    resetState();
    mockSupabase = makeSupabaseMock();
    mockGetServerSupabase = vi.fn(() => mockSupabase);
    routeModule = await import("@/pages/api/sessions");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function patchContext(body: unknown): any {
    return {
      url: new URL("http://localhost/api/sessions"),
      cookies: {
        get: () => undefined,
        set: () => undefined,
        has: () => false,
        delete: () => undefined,
        headers: () => new Headers(),
      },
      request: new Request("http://localhost/api/sessions", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      params: {},
      props: {},
      locals: {},
      redirect: () => new Response(),
    };
  }

  /** Helper: the re-read `list_user_sessions` row echoed back on success. */
  function listedRow(overrides: Record<string, unknown> = {}) {
    return {
      session_id: "sess-1",
      title: "Nombre nuevo",
      updated_at: "2026-08-20T10:00:00.000Z",
      pinned_at: null,
      ...overrides,
    };
  }

  it("renames a session (title-only PATCH) and returns the updated state", async () => {
    state.listRows = [listedRow({ title: "Nombre nuevo" })];
    const res = await routeModule.PATCH(
      patchContext({
        session_id: "sess-1",
        device_id: "device-1",
        title: "Nombre nuevo",
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.session).toEqual({
      id: "sess-1",
      title: "Nombre nuevo",
      pinned: false,
    });
    // Only rename_session was invoked, with the device ownership gate.
    expect(state.writeCalls).toHaveLength(1);
    expect(state.writeCalls[0]!.name).toBe("rename_session");
    expect(state.writeCalls[0]!.args).toEqual({
      p_session_id: "sess-1",
      p_title: "Nombre nuevo",
      p_device_id: "device-1",
    });
  });

  it("renames a session that is not the first of the list", async () => {
    state.listRows = [
      listedRow({ session_id: "sess-9", title: "Otra, más reciente" }),
      listedRow({ title: "Nombre nuevo" }),
    ];
    const res = await routeModule.PATCH(
      patchContext({ session_id: "sess-1", device_id: "device-1", title: "Nombre nuevo" }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).session.id).toBe("sess-1");
  });

  it("pins a session (pinned-only PATCH)", async () => {
    state.listRows = [
      listedRow({ title: "Chat", pinned_at: "2026-08-21T00:00:00.000Z" }),
    ];
    const res = await routeModule.PATCH(
      patchContext({ session_id: "sess-1", device_id: "device-1", pinned: true }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.session.pinned).toBe(true);
    expect(state.writeCalls).toHaveLength(1);
    expect(state.writeCalls[0]!.name).toBe("set_session_pinned");
    expect(state.writeCalls[0]!.args).toEqual({
      p_session_id: "sess-1",
      p_pinned: true,
      p_device_id: "device-1",
    });
  });

  it("unpins a session and returns pinned: false", async () => {
    state.listRows = [listedRow({ title: "Chat", pinned_at: null })];
    const res = await routeModule.PATCH(
      patchContext({ session_id: "sess-1", device_id: "device-1", pinned: false }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.session.pinned).toBe(false);
    expect(state.writeCalls[0]!.args.p_pinned).toBe(false);
  });

  it("executes both title and pinned when both are sent (in order)", async () => {
    state.listRows = [
      listedRow({ title: "Doble", pinned_at: "2026-08-21T00:00:00.000Z" }),
    ];
    const res = await routeModule.PATCH(
      patchContext({
        session_id: "sess-1",
        device_id: "device-1",
        title: "Doble",
        pinned: true,
      }),
    );
    expect(res.status).toBe(200);
    // rename_session first, then set_session_pinned.
    expect(state.writeCalls.map((c) => c.name)).toEqual([
      "rename_session",
      "set_session_pinned",
    ]);
  });

  it("returns 400 for an invalid body", async () => {
    const res = await routeModule.PATCH(patchContext({ device_id: "device-1" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("bad_request");
  });

  it("returns 400 for a non-JSON body", async () => {
    const ctx = patchContext({});
    ctx.request = new Request("http://localhost/api/sessions", {
      method: "PATCH",
      headers: { "content-type": "text/plain" },
      body: "not json",
    });
    const res = await routeModule.PATCH(ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_request");
  });

  it("returns 400 when device_id is missing", async () => {
    const res = await routeModule.PATCH(
      patchContext({ session_id: "sess-1", title: "X" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_request");
  });

  it("returns 404 when rename_session finds no matching row for the device", async () => {
    state.renameResult = false;
    const res = await routeModule.PATCH(
      patchContext({ session_id: "ghost", device_id: "device-1", title: "X" }),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("session_not_found");
  });

  it("returns 404 when set_session_pinned finds no matching row for the device", async () => {
    state.pinResult = false;
    const res = await routeModule.PATCH(
      patchContext({ session_id: "ghost", device_id: "device-1", pinned: true }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("session_not_found");
  });

  it("returns 500 on an internal RPC error", async () => {
    state.rpcError = new Error("Postgres gone");
    const res = await routeModule.PATCH(
      patchContext({ session_id: "sess-1", device_id: "device-1", title: "X" }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("internal_error");
  });
});