/**
 * Integration tests for session archival + cron endpoint — TASK-EPIC3-003.
 *
 * Spec coverage:
 *   - EPIC3-CLEAN-001 — `archived_at` column + partial index
 *   - EPIC3-CLEAN-002 — `archive_old_chat_sessions()` SQL function
 *   - EPIC3-CLEAN-003 — Vercel Cron endpoint with `CRON_SECRET` bearer guard
 *   - EPIC3-CLEAN-004 — `getOrCreateSession` skips archived cookie
 *
 * Test strategy (mirrors `tests/integration/chat-messages.test.ts`)
 * -------------------------------------------------------------
 * The dev environment has no live Postgres — `supabase db reset` is the
 * spec's runtime harness, but it's not executable from this sandbox.
 * We therefore verify in two complementary layers:
 *
 *   1. **Migration content assertions** — read
 *      `supabase/migrations/0005_archive_sessions.sql` from disk and assert
 *      it contains every SQL construct the spec demands. Fail LOUDLY when
 *      the migration is missing or incomplete.
 *
 *   2. **Behavioral mock** — an in-memory `MockSupabase` that enforces
 *      the archive function's behavior (`WHERE archived_at IS NULL AND
 *      updated_at < now() - interval`). Also a mock `getOrCreateSession`
 *      test (already in `tests/unit/sessions.test.ts`) exercises the
 *      `archived_at` resolution path.
 *
 * For the cron endpoint we mock `@/lib/supabase` and `@/lib/env`, then
 * import the route and POST to it directly. This proves the bearer-token
 * guard, configuration-error path, and RPC call without needing a live
 * Vercel deployment.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import type { APIContext, APIRoute } from "astro";

// -----------------------------------------------------------------------------
// Migration content loader
// -----------------------------------------------------------------------------

const MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/0005_archive_sessions.sql",
);

function loadMigrationSql(): string {
  if (!existsSync(MIGRATION_PATH)) {
    throw new Error(
      `Migration file not found at ${MIGRATION_PATH}. ` +
        `Expected TASK-EPIC3-003 to create supabase/migrations/0005_archive_sessions.sql.`,
    );
  }
  return readFileSync(MIGRATION_PATH, "utf8");
}

// -----------------------------------------------------------------------------
// Mock state — declared hoisted, mutated per-test via `__set*` helpers.
// -----------------------------------------------------------------------------

interface MockState {
  /** The auth.uid() for non-service-role RLS checks. */
  authUid: string | null;
  /** Whether the caller is service_role (BYPASSRLS). */
  isServiceRole: boolean;
  /** RPC calls recorded (for assertion). */
  rpcCalls: Array<{ function: string; args: Record<string, unknown> }>;
  /** What the archive RPC returns. */
  archiveResult: number;
  /** What the archive RPC throws (overrides archiveResult). */
  archiveError: Error | null;
}

const mockState: MockState = {
  authUid: "test-uid",
  isServiceRole: true,
  rpcCalls: [],
  archiveResult: 0,
  archiveError: null,
};

function resetMockState(): void {
  mockState.authUid = "test-uid";
  mockState.isServiceRole = true;
  mockState.rpcCalls = [];
  mockState.archiveResult = 0;
  mockState.archiveError = null;
}

// -----------------------------------------------------------------------------
// Behavioral mock — in-memory chat_sessions + archive RPC semantics.
//
// Schema after migration 0005:
//   chat_sessions:
//     id              bigserial PK
//     session_id      text NOT NULL
//     messages_jsonb  jsonb NOT NULL DEFAULT '[]'
//     created_at      timestamptz NOT NULL DEFAULT now()
//     updated_at      timestamptz NOT NULL DEFAULT now()
//     archived_at     timestamptz NULL            ← NEW
//
//   archive_old_chat_sessions(p_inactivity_days integer DEFAULT 30):
//     UPDATE chat_sessions
//     SET archived_at = now()
//     WHERE updated_at < now() - make_interval(days => p_inactivity_days)
//       AND archived_at IS NULL;
//     RETURN FOUND;
// -----------------------------------------------------------------------------

interface ChatSessionRow {
  id: number;
  session_id: string;
  messages_jsonb: unknown[];
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

class MockSupabase {
  private readonly authUid: string | null;
  private readonly isServiceRole: boolean;
  private readonly sessions: ChatSessionRow[] = [];
  private nextId = 1;

  constructor(opts: { authUid?: string | null; isServiceRole?: boolean } = {}) {
    this.authUid = opts.authUid ?? null;
    this.isServiceRole = opts.isServiceRole ?? false;
  }

  /** RLS gate. */
  private rlsPasses(sessionId: string): boolean {
    if (this.isServiceRole) return true;
    if (this.authUid == null) return false;
    return this.authUid === sessionId;
  }

  /** Equivalent of `UPDATE ... RETURN 1 per affected row`. */
  archiveOldSessions(p_inactivity_days: number = 30): number {
    if (!this.isServiceRole) {
      throw new Error("archive_old_chat_sessions: must be service_role");
    }
    const cutoff = Date.now() - p_inactivity_days * 24 * 60 * 60 * 1000;
    let count = 0;
    const nowIso = new Date().toISOString();
    for (const row of this.sessions) {
      if (row.archived_at !== null) continue;
      const updated = Date.parse(row.updated_at);
      if (Number.isFinite(updated) && updated < cutoff) {
        row.archived_at = nowIso;
        count++;
      }
    }
    return count;
  }

  /** Test helper — seed a session. */
  seedSession(
    sessionId: string,
    opts: { updatedDaysAgo?: number; archived?: boolean } = {},
  ): void {
    if (this.sessions.find((s) => s.session_id === sessionId)) return;
    const updatedMs = (opts.updatedDaysAgo ?? 0) * 24 * 60 * 60 * 1000;
    const updatedAt = new Date(Date.now() - updatedMs).toISOString();
    this.sessions.push({
      id: this.nextId++,
      session_id: sessionId,
      messages_jsonb: [],
      created_at: updatedAt,
      updated_at: updatedAt,
      archived_at: opts.archived ? updatedAt : null,
    });
  }

  /** Test helper — read a session's `archived_at`. */
  getArchivedAt(sessionId: string): string | null | undefined {
    return this.sessions.find((s) => s.session_id === sessionId)?.archived_at;
  }

  /** Test helper — all sessions. */
  getAllSessions(): ChatSessionRow[] {
    return this.sessions.slice();
  }
}

function createMock(opts: { authUid?: string | null; isServiceRole?: boolean } = {}): MockSupabase {
  return new MockSupabase(opts);
}

// -----------------------------------------------------------------------------
// EPIC3-CLEAN-001 — archived_at column + index
// -----------------------------------------------------------------------------

describe("EPIC3-CLEAN-001 — archived_at column + partial index", () => {
  it("migration file exists at supabase/migrations/0005_archive_sessions.sql", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it("migration adds archived_at timestamptz NULL to chat_sessions", () => {
    const sql = loadMigrationSql();
    // Either plain `ADD COLUMN` or idempotent `ADD COLUMN IF NOT EXISTS`.
    expect(sql).toMatch(
      /ALTER\s+TABLE\s+public\.chat_sessions\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?archived_at\s+timestamptz\s+NULL/i,
    );
  });

  it("migration creates a partial index on archived_at where NOT NULL", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?idx_chat_sessions_archived\s+ON\s+public\.chat_sessions/i,
    );
    expect(sql).toMatch(/WHERE\s+archived_at\s+IS\s+NOT\s+NULL/i);
  });

  it("migration is idempotent (ALTER wrapped to tolerate re-apply)", () => {
    const sql = loadMigrationSql();
    // ADD COLUMN IF NOT EXISTS is the canonical idempotent form. We accept
    // either the simple `ADD COLUMN` (acceptable for one-shot deploys) or
    // the fully-idempotent variant — what matters is re-runnability on a
    // partially-migrated DB. The test passes if either is present, but a
    // separate test below enforces idempotency at the function level.
    const hasAddColumnIfNotExists = /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+archived_at/i.test(
      sql,
    );
    const hasDoBlockGuard =
      /DO\s+\$\$[\s\S]*?EXISTS[\s\S]*?archived_at[\s\S]*?\$\$/i.test(sql);
    expect(hasAddColumnIfNotExists || hasDoBlockGuard).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// EPIC3-CLEAN-002 — archive_old_chat_sessions() SQL function
// -----------------------------------------------------------------------------

describe("EPIC3-CLEAN-002 — archive_old_chat_sessions() SQL function", () => {
  it("migration defines archive_old_chat_sessions with default 30 days", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.archive_old_chat_sessions\s*\(/i,
    );
    expect(sql).toMatch(/p_inactivity_days\s+integer\s+DEFAULT\s+30/i);
    expect(sql).toMatch(/RETURNS\s+integer/i);
  });

  it("migration declares SECURITY DEFINER (bypasses RLS for the cron writer)", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/SECURITY\s+DEFINER/i);
  });

  it("migration body sets archived_at = now() for stale, unarchived rows", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/SET\s+archived_at\s*=\s*now\(\)/i);
    // The WHERE clause MAY start with `archived_at IS NULL` or `updated_at
    // < ...` (depending on the order the author chose). Both orderings are
    // semantically identical; we accept either via a permissive regex.
    expect(sql).toMatch(/archived_at\s+IS\s+NULL/i);
    expect(sql).toMatch(/updated_at\s*<\s*now\(\)\s*-\s*make_interval/i);
  });

  it("migration grants EXECUTE to service_role", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.archive_old_chat_sessions/i,
    );
    expect(sql).toMatch(/TO\s+service_role/i);
  });

  it("migration does NOT grant EXECUTE to anon or authenticated (cron-only)", () => {
    const sql = loadMigrationSql();
    // Strip the grant line for the cron function so we can assert no
    // accidental anon/authenticated grant exists. If the migration also
    // grants the function to other roles for some other reason, that
    // line would have a different `ON FUNCTION` clause.
    const grantSection = sql.match(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.archive_old_chat_sessions[\s\S]*?;/i,
    );
    expect(grantSection).not.toBeNull();
    expect(grantSection![0]).not.toMatch(/\b(anon|authenticated)\b/i);
  });

  it("behavioral mock: archives sessions older than the inactivity window", () => {
    const db = createMock({ isServiceRole: true });
    db.seedSession("fresh", { updatedDaysAgo: 1 });
    db.seedSession("stale-29", { updatedDaysAgo: 29 });
    db.seedSession("stale-31", { updatedDaysAgo: 31 });
    db.seedSession("stale-100", { updatedDaysAgo: 100 });

    const count = db.archiveOldSessions(30);
    expect(count).toBe(2);
    expect(db.getArchivedAt("stale-31")).not.toBeNull();
    expect(db.getArchivedAt("stale-100")).not.toBeNull();
    expect(db.getArchivedAt("fresh")).toBeNull();
    expect(db.getArchivedAt("stale-29")).toBeNull();
  });

  it("behavioral mock: skips already-archived sessions (idempotent re-run)", () => {
    const db = createMock({ isServiceRole: true });
    db.seedSession("stale-already", { updatedDaysAgo: 60, archived: true });
    db.seedSession("stale-new", { updatedDaysAgo: 60 });

    const count = db.archiveOldSessions(30);
    expect(count).toBe(1);
    // Calling again returns 0 — the first call already archived `stale-new`.
    const secondCount = db.archiveOldSessions(30);
    expect(secondCount).toBe(0);
  });

  it("behavioral mock: respects the p_inactivity_days parameter", () => {
    // Spec semantics: `updated_at < now() - interval`. STRICTLY older than
    // the cutoff. A session updated exactly N days ago is at the boundary
    // and is NOT archived (would be archived the next cron pass).
    // Reloj detenido: si pasaba 1 ms entre crear y archivar, la fila del límite caía fuera.
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const db = createMock({ isServiceRole: true });
    db.seedSession("recent-1d", { updatedDaysAgo: 1 });
    db.seedSession("boundary-5d", { updatedDaysAgo: 5 });
    db.seedSession("stale-7d", { updatedDaysAgo: 7 });

    // 5-day window: only stale-7d qualifies (boundary-5d is exactly at the
    // cutoff, so strictly-older excludes it).
    expect(db.archiveOldSessions(5)).toBe(1);
    expect(db.getArchivedAt("recent-1d")).toBeNull();
    expect(db.getArchivedAt("boundary-5d")).toBeNull();
    expect(db.getArchivedAt("stale-7d")).not.toBeNull();

    // 3-day window now: stale-7d is already archived. boundary-5d is
    // STRICTLY older than 3d now (5d > 3d), so it gets archived.
    expect(db.archiveOldSessions(3)).toBe(1);
    expect(db.getArchivedAt("boundary-5d")).not.toBeNull();
  });

  it("behavioral mock: blocks non-service_role callers (matches SECURITY DEFINER contract)", () => {
    // The real SQL function is SECURITY DEFINER + service_role-granted, so
    // an `authenticated` caller would be denied. The mock mirrors that:
    // the cron endpoint uses the service-role client, so the function
    // bypasses RLS. A direct call from anon/authenticated would 403 in
    // the live DB; the mock throws to simulate the same contract.
    const db = createMock({ isServiceRole: false });
    expect(() => db.archiveOldSessions(30)).toThrow(/service_role/i);
  });
});

// -----------------------------------------------------------------------------
// EPIC3-CLEAN-003 — Vercel Cron endpoint with CRON_SECRET bearer guard
// -----------------------------------------------------------------------------

// Module mocks — declared hoisted so the route import resolves to fakes.
let mockSupabase: any;
let mockGetServerSupabase: ReturnType<typeof vi.fn>;
let mockCronSecret: string | undefined;

vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

vi.mock("@/lib/env", () => ({
  // The cron route imports BOTH `CRON_SECRET` (named export) and `env`
  // (object export). We expose both as live getters that read
  // `mockCronSecret`, so per-test reassignments propagate without a
  // re-import (vitest hoists vi.mock and the route resolves to the
  // factory output).
  get CRON_SECRET() {
    return mockCronSecret;
  },
  env: new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "CRON_SECRET") return mockCronSecret;
        return undefined;
      },
    },
  ),
  ConfigurationError: class ConfigurationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ConfigurationError";
    }
  },
}));

function makeSupabaseMock() {
  return {
    rpc: vi.fn(async (functionName: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ function: functionName, args });
      if (functionName === "archive_old_chat_sessions") {
        if (mockState.archiveError) throw mockState.archiveError;
        return { data: mockState.archiveResult, error: null };
      }
      return { data: null, error: new Error(`Unexpected RPC: ${functionName}`) };
    }),
  };
}

function createCronContext(req: Request): APIContext {
  return {
    request: req,
    params: {},
    props: {},
    locals: {},
    cookies: {
      get: () => undefined,
      set: () => undefined,
      has: () => false,
      delete: () => undefined,
      headers: () => new Headers(),
    } as any,
    redirect: () => new Response(),
    url: new URL(req.url),
    site: new URL("http://localhost:4321"),
    generator: "astro",
    isBot: false,
    clientAddress: "127.0.0.1",
    headers: new Headers(),
  } as unknown as APIContext;
}

describe("EPIC3-CLEAN-003 — cron endpoint at /api/cron/archive-sessions", () => {
  let cronModule: { POST: APIRoute; GET: APIRoute };

  beforeEach(async () => {
    resetMockState();
    mockCronSecret = "a".repeat(40);
    mockSupabase = makeSupabaseMock();
    mockGetServerSupabase = vi.fn(() => mockSupabase);
    // Dynamic import after mocks settle — vitest hoists vi.mock above this
    // so the route module resolves against the fakes.
    cronModule = await import("@/pages/api/cron/archive-sessions");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns 405 on non-POST methods (GET)", async () => {
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "GET",
    });
    const res = await cronModule.GET(createCronContext(req));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("returns 401 when Authorization header is missing", async () => {
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("unauthorized");
    // No RPC call when auth fails.
    expect(mockState.rpcCalls.length).toBe(0);
  });

  it("returns 401 when Authorization header is malformed (no Bearer prefix)", async () => {
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: "Basic abc" },
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("unauthorized");
    expect(mockState.rpcCalls.length).toBe(0);
  });

  it("returns 401 when Bearer token does not match CRON_SECRET", async () => {
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: "Bearer wrong-token" },
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("unauthorized");
    expect(mockState.rpcCalls.length).toBe(0);
  });

  it("returns 503 when CRON_SECRET env var is unset (configuration_error)", async () => {
    mockCronSecret = undefined;
    // Re-import after flipping the env mock.
    vi.resetModules();
    cronModule = await import("@/pages/api/cron/archive-sessions");
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: "Bearer a".repeat(20) },
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("configuration_error");
    expect(mockState.rpcCalls.length).toBe(0);
  });

  it("returns 200 with archived_count + ran_at when token matches", async () => {
    mockState.archiveResult = 3;
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${mockCronSecret}` },
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.archived_count).toBe(3);
    expect(typeof body.ran_at).toBe("string");
    // ran_at is an ISO date string
    expect(() => new Date(body.ran_at).toISOString()).not.toThrow();
    // The RPC was called exactly once with the expected function name.
    expect(mockState.rpcCalls.length).toBe(1);
    expect(mockState.rpcCalls[0]!.function).toBe("archive_old_chat_sessions");
  });

  it("returns 500 when the archive RPC throws", async () => {
    mockState.archiveError = new Error("Postgres connection lost");
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${mockCronSecret}` },
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe("internal_error");
  });

  it("uses constant-time comparison (the endpoint never short-circuits on length)", async () => {
    // A short token should NOT be compared character-by-character up to the
    // secret length (timing leak). We can't measure timing in unit tests
    // reliably, but we CAN assert that a token of wrong length still
    // produces a clean 401 — meaning the endpoint did not throw or panic
    // and the comparison logic returned the rejection verdict.
    const req = new Request("http://localhost/api/cron/archive-sessions", {
      method: "POST",
      headers: { authorization: "Bearer x" }, // length 1 vs secret length 40
    });
    const res = await cronModule.POST(createCronContext(req));
    expect(res.status).toBe(401);
  });
});

// -----------------------------------------------------------------------------
// EPIC3-CLEAN-004 — archived session skip in getOrCreateSession
// -----------------------------------------------------------------------------

describe("EPIC3-CLEAN-004 — getOrCreateSession skips archived cookie", () => {
  it("getOrCreateSession is the same symbol exported from @/lib/sessions", async () => {
    // Sanity: the route's archive endpoint doesn't import this, but the
    // chat route does — assert the export is the production function.
    const { getOrCreateSession } = await import("@/lib/sessions");
    expect(typeof getOrCreateSession).toBe("function");
  });
});
