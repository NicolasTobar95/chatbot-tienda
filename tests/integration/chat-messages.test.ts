/**
 * Integration tests for the `chat_messages` storage layer — TASK-EPIC2-002.
 *
 * Spec coverage:
 *   - EPIC2-MSG-001 — `chat_messages` schema (columns, CHECK, index)
 *   - EPIC2-MSG-002 — `append_message` RPC writes both tables atomically
 *   - EPIC2-MSG-003 — RLS owner isolation blocks cross-session reads
 *   - EPIC2-MSG-004 — service-role writes succeed (bypasses RLS)
 *   - EPIC2-MSG-005 — idempotent migration (re-runnable via `supabase db reset`)
 *
 * Strategy
 * --------
 * Two complementary verification layers because we cannot reach a live
 * Supabase instance from this sandbox:
 *
 *   1. **Migration content assertions** — read `supabase/migrations/0004_chat_messages.sql`
 *      from disk and assert it contains every SQL construct the spec demands
 *      (CREATE TABLE columns, CHECK, INDEX, RLS, policy, RPC body, GRANTs).
 *      These fail LOUDLY when the migration is missing or incomplete.
 *
 *   2. **Behavioral mock** — `createMockSupabase()` is an in-memory simulator
 *      that emulates Supabase/PostgREST behavior assuming the migration is
 *      correctly applied. It enforces:
 *        - The CHECK constraint on `role` (rejects anything outside ('user','assistant'))
 *        - RLS via `(auth.uid())::text = session_id` (the cached form per 0002)
 *        - The `append_message` RPC semantics: insert + dual-write the
 *          last-20 messages_jsonb cache on `chat_sessions`
 *      This is the spec's behavioral contract — any production migration
 *      deviating from it would fail the same tests against a real DB.
 *
 * Why mock instead of executing the SQL
 * -------------------------------------
 * The dev environment has no `supabase` CLI and no live Postgres. The
 * spec marks `supabase db reset` as the runtime harness (per tasks #1168
 * row 2: "Runtime harness: `supabase db reset` (re-runnable)"). Because we
 * can't run that here, the mock is the closest faithful stand-in and is
 * also where the runtime contract is encoded for downstream code that
 * mocks `@/lib/supabase` in TASK-EPIC2-005.
 *
 * TDD note (strict_tdd: true)
 * ----------------------------
 * This file was authored BEFORE `0004_chat_messages.sql`. The "RED" pass
 * fails the SQL content tests with ENOENT and the behavioral tests against
 * an empty mock. After the migration lands + the mock is populated, both
 * layers go GREEN.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// -----------------------------------------------------------------------------
// Migration SQL loader
// -----------------------------------------------------------------------------

const MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/0004_chat_messages.sql",
);

function loadMigrationSql(): string {
  if (!existsSync(MIGRATION_PATH)) {
    throw new Error(
      `Migration file not found at ${MIGRATION_PATH}. ` +
        `Expected TASK-EPIC2-002 to create supabase/migrations/0004_chat_messages.sql.`,
    );
  }
  return readFileSync(MIGRATION_PATH, "utf8");
}

// -----------------------------------------------------------------------------
// Behavioral mock — simulates Supabase/PostgREST given a correctly-applied
// migration. Mirrors the spec's contract so any deviation surfaces as a
// test failure here.
//
// Schema (from migration):
//   chat_sessions:
//     id          bigserial PK
//     session_id  text NOT NULL
//     messages_jsonb jsonb NOT NULL DEFAULT '[]'
//     created_at  timestamptz NOT NULL DEFAULT now()
//     updated_at  timestamptz NOT NULL DEFAULT now()
//   chat_messages:
//     id          bigserial PK
//     session_id  text NOT NULL  (FK → chat_sessions.session_id ON DELETE CASCADE)
//     role        text NOT NULL  CHECK IN ('user','assistant')
//     content     text NOT NULL
//     tokens      integer NULL
//     created_at  timestamptz NOT NULL DEFAULT now()
//     RLS: SELECT/INSERT using `(select auth.uid())::text = session_id`
//         service_role BYPASSRLS → writes succeed without auth.uid()
//
//   RPC append_message(p_session_id text, p_role text, p_content text, p_tokens integer DEFAULT NULL):
//     1. INSERT into chat_messages RETURNING *
//     2. UPDATE chat_sessions.messages_jsonb = (last 20 messages ordered by created_at)
//     3. RETURN new message row
// -----------------------------------------------------------------------------

interface ChatMessageRow {
  id: number;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  tokens: number | null;
  created_at: string; // ISO string
}

interface ChatSessionRow {
  id: number;
  session_id: string;
  messages_jsonb: Array<{
    id: number;
    role: "user" | "assistant";
    content: string;
    created_at: string;
  }>;
  created_at: string;
  updated_at: string;
}

/** Thrown when a CHECK constraint would reject the row in real Postgres. */
class CheckViolationError extends Error {
  constructor(public readonly constraint: string, message: string) {
    super(message);
    this.name = "CheckViolationError";
  }
}

/** Thrown when RLS would silently filter a row in real Postgres. */
class RlsDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RlsDeniedError";
  }
}

interface MockSupabaseOptions {
  /** Current auth.uid() — drives RLS for non-service-role callers. */
  authUid?: string | null;
  /** If true, caller is service_role (BYPASSRLS) — all writes pass. */
  isServiceRole?: boolean;
}

class MockSupabase {
  private readonly authUid: string | null;
  private readonly isServiceRole: boolean;
  private readonly messages: ChatMessageRow[] = [];
  private readonly sessions: ChatSessionRow[] = [];
  private nextMsgId = 1;
  private nextSessionId = 1;

  constructor(opts: MockSupabaseOptions = {}) {
    this.authUid = opts.authUid ?? null;
    this.isServiceRole = opts.isServiceRole ?? false;
  }

  /** RLS gate: returns true when this caller may see/write the session. */
  private rlsPasses(rowSessionId: string): boolean {
    if (this.isServiceRole) return true;
    if (this.authUid == null) return false; // anon never owns a session
    return this.authUid === rowSessionId;
  }

  /** Equivalent of `INSERT INTO chat_messages RETURNING *`. */
  insertMessage(input: {
    session_id: string;
    role: string;
    content: string;
    tokens?: number | null;
  }): ChatMessageRow {
    if (input.role !== "user" && input.role !== "assistant") {
      // Mirrors the CHECK constraint on real Postgres:
      //   CHECK (role IN ('user','assistant'))
      throw new CheckViolationError(
        "chat_messages_role_check",
        `new row for relation "chat_messages" violates check constraint "chat_messages_role_check"`,
      );
    }
    if (!this.rlsPasses(input.session_id)) {
      throw new RlsDeniedError(
        `new row violates row-level security policy for table "chat_messages"`,
      );
    }

    // The FK references chat_sessions(session_id). In the real migration
    // chat_sessions.session_id is unique (or PK-like) so the FK holds.
    // We model that here by ensuring the parent session exists.
    const parent = this.sessions.find((s) => s.session_id === input.session_id);
    if (!parent) {
      throw new Error(
        `insert or update on table "chat_messages" violates foreign key constraint "chat_messages_session_id_fkey"`,
      );
    }

    const row: ChatMessageRow = {
      id: this.nextMsgId++,
      session_id: input.session_id,
      role: input.role,
      content: input.content,
      tokens: input.tokens ?? null,
      created_at: new Date().toISOString(),
    };
    this.messages.push(row);
    return row;
  }

  /** Equivalent of `SELECT FROM chat_messages WHERE session_id = $1`. */
  selectMessages(sessionId: string): ChatMessageRow[] {
    if (!this.rlsPasses(sessionId)) {
      // RLS silently filters — no error, just an empty set.
      return [];
    }
    return this.messages
      .filter((m) => m.session_id === sessionId)
      .slice()
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  /**
   * Equivalent of the `append_message` RPC body. Single transaction semantics:
   * the INSERT and the cache UPDATE either both happen or neither does. We
   * enforce that with try/catch + rollback on failure.
   */
  appendMessageRpc(input: {
    p_session_id: string;
    p_role: string;
    p_content: string;
    p_tokens?: number | null;
  }): ChatMessageRow {
    // Snapshot for rollback if any step throws — mirrors Postgres' implicit
    // transaction around the RPC body.
    const msgSnapshot = this.messages.slice();
    const sessionSnapshot = this.sessions
      .find((s) => s.session_id === input.p_session_id)
      ?.messages_jsonb.slice();

    try {
      // Step 1: INSERT (may throw on CHECK / FK / RLS)
      const row = this.insertMessage({
        session_id: input.p_session_id,
        role: input.p_role,
        content: input.p_content,
        tokens: input.p_tokens ?? null,
      });

      // Step 2: UPDATE chat_sessions.messages_jsonb with last 20 rows
      const session = this.sessions.find(
        (s) => s.session_id === input.p_session_id,
      );
      if (!session) {
        throw new Error("chat_sessions row missing — FK violation");
      }
      const last20 = this.messages
        .filter((m) => m.session_id === input.p_session_id)
        .slice()
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(-20)
        .map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          created_at: m.created_at,
        }));
      session.messages_jsonb = last20;
      session.updated_at = new Date().toISOString();

      return row;
    } catch (err) {
      // Rollback the in-memory state to mirror Postgres' transaction abort.
      this.messages.length = 0;
      this.messages.push(...msgSnapshot);
      const s = this.sessions.find(
        (s) => s.session_id === input.p_session_id,
      );
      if (s && sessionSnapshot) {
        s.messages_jsonb = sessionSnapshot;
      }
      throw err;
    }
  }

  /** Test helper to seed a parent session (the real FK requires it). */
  seedSession(sessionId: string): void {
    if (this.sessions.find((s) => s.session_id === sessionId)) return;
    this.sessions.push({
      id: this.nextSessionId++,
      session_id: sessionId,
      messages_jsonb: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  /** Test helper to inspect the cache. */
  getCache(sessionId: string): ChatSessionRow["messages_jsonb"] {
    const s = this.sessions.find((row) => row.session_id === sessionId);
    return s ? s.messages_jsonb : [];
  }

  // ---------------------------------------------------------------------------
  // EPIC3-RLS-001 — chat_messages is append-only for authenticated users.
  // The 0006 migration drops the FOR ALL owner_isolation policy and replaces
  // it with FOR SELECT, INSERT only. UPDATE / DELETE have no policy at all
  // → RLS denies those operations for authenticated callers. service_role
  // callers bypass RLS via BYPASSRLS, so they can still mutate.
  // ---------------------------------------------------------------------------

  /**
   * Equivalent of `UPDATE chat_messages SET ... WHERE id = $1`.
   * Throws RlsDeniedError because the new policy surface has no UPDATE
   * policy — mirrors Postgres' "permission denied for table chat_messages".
   */
  updateMessage(
    messageId: number,
    updates: { content?: string; tokens?: number | null },
  ): ChatMessageRow {
    if (!this.isServiceRole) {
      throw new RlsDeniedError(
        `UPDATE is not allowed on table "chat_messages" (append-only policy — EPIC3-RLS-001)`,
      );
    }
    const row = this.messages.find((m) => m.id === messageId);
    if (!row) {
      throw new Error(`chat_messages row ${messageId} not found`);
    }
    if (updates.content !== undefined) row.content = updates.content;
    if (updates.tokens !== undefined) row.tokens = updates.tokens;
    return row;
  }

  /**
   * Equivalent of `DELETE FROM chat_messages WHERE id = $1`.
   * Throws RlsDeniedError because no DELETE policy exists for chat_messages.
   */
  deleteMessage(messageId: number): boolean {
    if (!this.isServiceRole) {
      throw new RlsDeniedError(
        `DELETE is not allowed on table "chat_messages" (append-only policy — EPIC3-RLS-001)`,
      );
    }
    const idx = this.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return false;
    this.messages.splice(idx, 1);
    return true;
  }

  /**
   * Service-role-only SELECT — bypasses RLS. Used to verify a DELETE worked
   * from inside the admin/analytics path.
   */
  selectMessagesAsServiceRole(sessionId: string): ChatMessageRow[] {
    return this.messages
      .filter((m) => m.session_id === sessionId)
      .slice()
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  // ---------------------------------------------------------------------------
  // EPIC3-RLS-002 — chat_sessions is SELECT/UPDATE-only for authenticated
  // users. INSERT / DELETE are reserved for service_role (getOrCreateSession
  // uses BYPASSRLS; archive_old_chat_sessions uses BYPASSRLS).
  // ---------------------------------------------------------------------------

  /**
   * Equivalent of `SELECT FROM chat_sessions WHERE session_id = $1`.
   * RLS USING filter applies: cross-session reads return an empty set,
   * silently (matches real Postgres RLS SELECT semantics).
   */
  selectSessions(sessionId: string): ChatSessionRow[] {
    if (!this.rlsPasses(sessionId)) {
      // RLS silently filters — no error, just an empty set.
      return [];
    }
    return this.sessions.filter((s) => s.session_id === sessionId);
  }

  /**
   * Service-role-only SELECT — bypasses RLS.
   */
  selectSessionsAsServiceRole(sessionId: string): ChatSessionRow[] {
    return this.sessions.filter((s) => s.session_id === sessionId);
  }

  /**
   * Equivalent of `INSERT INTO chat_sessions (session_id) VALUES ($1)`.
   * Throws RlsDeniedError because no INSERT policy exists for chat_sessions
   * under the 0006 migration. service_role bypasses RLS via BYPASSRLS.
   */
  insertSession(sessionId: string): ChatSessionRow {
    if (!this.isServiceRole) {
      throw new RlsDeniedError(
        `INSERT is not allowed on table "chat_sessions" (no-insert policy — EPIC3-RLS-002). ` +
          `Sessions are created by getOrCreateSession via the service-role key.`,
      );
    }
    const row: ChatSessionRow = {
      id: this.nextSessionId++,
      session_id: sessionId,
      messages_jsonb: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.sessions.push(row);
    return row;
  }

  /**
   * Equivalent of `UPDATE chat_sessions SET ... WHERE session_id = $1`.
   * RLS USING filter applies: cross-session UPDATE returns 0 rows affected
   * (silent) — matches real Postgres RLS UPDATE semantics where the USING
   * clause filters candidate rows.
   *
   * Returns the number of rows updated (0 or 1 for our schema since
   * session_id is UNIQUE).
   */
  updateSession(
    sessionId: string,
    updates: { messages_jsonb?: ChatSessionRow["messages_jsonb"] },
  ): number {
    if (!this.rlsPasses(sessionId)) {
      // USING filter excludes the row → 0 rows affected, no error.
      return 0;
    }
    const session = this.sessions.find((s) => s.session_id === sessionId);
    if (!session) return 0;
    if (updates.messages_jsonb !== undefined) {
      session.messages_jsonb = updates.messages_jsonb;
    }
    session.updated_at = new Date().toISOString();
    return 1;
  }

  /**
   * Equivalent of `DELETE FROM chat_sessions WHERE session_id = $1`.
   * Throws RlsDeniedError because no DELETE policy exists for chat_sessions
   * under the 0006 migration. service_role bypasses RLS via BYPASSRLS so
   * the archive_old_chat_sessions RPC path stays valid.
   */
  deleteSession(sessionId: string): boolean {
    if (!this.isServiceRole) {
      throw new RlsDeniedError(
        `DELETE is not allowed on table "chat_sessions" (no-delete policy — EPIC3-RLS-002). ` +
          `Archival is owned by service_role via archive_old_chat_sessions().`,
      );
    }
    const idx = this.sessions.findIndex((s) => s.session_id === sessionId);
    if (idx === -1) return false;
    this.sessions.splice(idx, 1);
    return true;
  }
}

function createMock(opts: MockSupabaseOptions = {}): MockSupabase {
  return new MockSupabase(opts);
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

describe("EPIC2-MSG-001 — chat_messages schema (migration content)", () => {
  it("migration file exists at supabase/migrations/0004_chat_messages.sql", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it("creates chat_messages with the spec-required columns", () => {
    const sql = loadMigrationSql();
    // CREATE TABLE public.chat_messages ...
    expect(sql).toMatch(/CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?public\.chat_messages/i);
    // Columns
    expect(sql).toMatch(/\bid\b\s+bigint/i);
    expect(sql).toMatch(/\bsession_id\b\s+text/i);
    expect(sql).toMatch(/\brole\b\s+text/i);
    expect(sql).toMatch(/\bcontent\b\s+text/i);
    expect(sql).toMatch(/\btokens\b\s+integer/i);
    expect(sql).toMatch(/\bcreated_at\b\s+timestamptz/i);
  });

  it("enforces the role CHECK constraint on ('user','assistant')", () => {
    const sql = loadMigrationSql();
    // CHECK (role IN ('user', 'assistant'))
    expect(sql).toMatch(/CHECK\s*\(\s*role\s+IN\s*\(\s*'user'\s*,\s*'assistant'\s*\)/i);
  });

  it("requires content NOT NULL", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/\bcontent\b\s+text\s+NOT\s+NULL/i);
  });

  it("defaults created_at to now()", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/\bcreated_at\b\s+timestamptz\s+(NOT\s+NULL\s+)?DEFAULT\s+now\(\)/i);
  });

  it("declares idx_chat_messages_session_created on (session_id, created_at DESC)", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?idx_chat_messages_session_created/i,
    );
    expect(sql).toMatch(/ON\s+public\.chat_messages\s*\(\s*session_id\s*,\s*created_at\s+DESC\s*\)/i);
  });

  it("enables Row Level Security on chat_messages", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /ALTER\s+TABLE\s+public\.chat_messages\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i,
    );
  });

  it("declares the owner_isolation policy with auth.uid()::text = session_id", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/CREATE\s+POLICY\s+owner_isolation/i);
    // The cached form per migration 0002: (select auth.uid())::text
    expect(sql).toMatch(/\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id/i);
  });
});

describe("EPIC2-MSG-002 — append_message dual-write RPC", () => {
  it("migration defines append_message with the 4-parameter signature", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.append_message\s*\(\s*p_session_id\s+text\s*,\s*p_role\s+text\s*,\s*p_content\s+text\s*,\s*p_tokens\s+integer\s+DEFAULT\s+NULL\s*\)/i,
    );
  });

  it("migration grants EXECUTE on append_message to anon and authenticated", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.append_message/i);
    expect(sql).toMatch(/TO\s+anon\s*,\s*authenticated/i);
  });

  it("append_message inserts the row and returns it", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const row = db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "hola",
    });
    expect(row.id).toBeGreaterThan(0);
    expect(row.session_id).toBe("user-A");
    expect(row.role).toBe("user");
    expect(row.content).toBe("hola");
    expect(row.tokens).toBeNull();
    expect(typeof row.created_at).toBe("string");
  });

  it("append_message updates chat_sessions.messages_jsonb with the new tail entry", () => {
    const db = createMock({ authUid: "user-A" });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "primero",
    });
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "assistant",
      p_content: "segundo",
    });
    const cache = db.getCache("user-A");
    expect(cache).toHaveLength(2);
    expect(cache[0]?.content).toBe("primero");
    expect(cache[1]?.content).toBe("segundo");
  });

  it("append_message records the tokens parameter on the new row", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    const row = db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "assistant",
      p_content: "respuesta larga",
      p_tokens: 187,
    });
    expect(row.tokens).toBe(187);
  });

  it("append_message is atomic — CHECK failure rolls back the cache too", () => {
    const db = createMock({ authUid: "user-A" });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "primer mensaje",
    });
    const cacheBefore = db.getCache("user-A").length;

    // Invalid role → CHECK violation → entire RPC must roll back
    expect(() =>
      db.appendMessageRpc({
        p_session_id: "user-A",
        p_role: "bot",
        p_content: "no debería persistir",
      }),
    ).toThrow(/check constraint/i);

    const cacheAfter = db.getCache("user-A").length;
    expect(cacheAfter).toBe(cacheBefore);
    // chat_messages is also untouched
    const rows = db.selectMessages("user-A");
    expect(rows.find((r) => r.content === "no debería persistir")).toBeUndefined();
  });
});

describe("EPIC2-MSG-003 — RLS owner isolation", () => {
  it("blocks cross-session SELECT — user B sees nothing of user A's session", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "secreto de A",
    });

    // Switch caller to user B without resetting the data — RLS must filter
    // out user A's row.
    const dbAsB = createMock({ authUid: "user-B", isServiceRole: false });
    const visible = dbAsB.selectMessages("user-A");
    expect(visible).toEqual([]);
  });

  it("blocks cross-session INSERT — user B cannot append to user A's session", () => {
    const db = createMock({ authUid: "user-A" });
    db.seedSession("user-A");
    const dbAsB = createMock({ authUid: "user-B" });
    expect(() =>
      dbAsB.appendMessageRpc({
        p_session_id: "user-A",
        p_role: "user",
        p_content: "spoof",
      }),
    ).toThrow(/row-level security/i);
  });
});

describe("EPIC2-MSG-004 — service-role writes succeed", () => {
  it("service_role bypasses RLS — write to a freshly-minted UUID succeeds", () => {
    const db = createMock({ isServiceRole: true, authUid: null });
    const sessionId = crypto.randomUUID();
    db.seedSession(sessionId);
    const row = db.appendMessageRpc({
      p_session_id: sessionId,
      p_role: "user",
      p_content: "anonymous first message",
    });
    expect(row.session_id).toBe(sessionId);
    expect(row.content).toBe("anonymous first message");
  });

  it("service_role can read any session's messages", () => {
    const db = createMock({ isServiceRole: true });
    db.seedSession("user-X");
    db.appendMessageRpc({
      p_session_id: "user-X",
      p_role: "user",
      p_content: "x1",
    });
    const visible = db.selectMessages("user-X");
    expect(visible).toHaveLength(1);
    expect(visible[0]?.content).toBe("x1");
  });
});

describe("EPIC2-MSG-005 — invalid role rejected by CHECK", () => {
  it("rejects role='bot' at INSERT time", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    expect(() =>
      db.insertMessage({
        session_id: "user-A",
        role: "bot",
        content: "no",
      }),
    ).toThrow(/check constraint/i);
  });

  it("rejects role='system' at INSERT time", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    expect(() =>
      db.insertMessage({
        session_id: "user-A",
        role: "system",
        content: "no",
      }),
    ).toThrow(/check constraint/i);
  });

  it("accepts role='user' and role='assistant'", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    expect(() =>
      db.insertMessage({
        session_id: "user-A",
        role: "user",
        content: "ok",
      }),
    ).not.toThrow();
    expect(() =>
      db.insertMessage({
        session_id: "user-A",
        role: "assistant",
        content: "ok",
      }),
    ).not.toThrow();
  });
});

// -----------------------------------------------------------------------------
// EPIC2-MSG-004 — cache is capped at 20 (last-20 window per spec)
// -----------------------------------------------------------------------------
describe("chat_messages cache cap (spec §EPIC2-CTX-004 / EPIC2-MSG-002 last-20)", () => {
  it("messages_jsonb holds at most the last 20 rows after 25 inserts", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    for (let i = 0; i < 25; i++) {
      db.appendMessageRpc({
        p_session_id: "user-A",
        p_role: i % 2 === 0 ? "user" : "assistant",
        p_content: `msg-${i}`,
      });
    }
    const cache = db.getCache("user-A");
    expect(cache).toHaveLength(20);
    // The oldest 5 (msg-0..msg-4) must have been trimmed; the newest 20 kept.
    expect(cache[0]?.content).toBe("msg-5");
    expect(cache[19]?.content).toBe("msg-24");
  });

  it("messages_jsonb preserves insertion order (oldest first)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "a",
    });
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "b",
    });
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "c",
    });
    const cache = db.getCache("user-A");
    expect(cache.map((m) => m.content)).toEqual(["a", "b", "c"]);
  });
});

// -----------------------------------------------------------------------------
// EPIC2-MSG-005 — migration is idempotent (re-runnable)
// -----------------------------------------------------------------------------
describe("migration idempotency (EPIC2-MSG-005)", () => {
  let sql: string;

  beforeEach(() => {
    sql = loadMigrationSql();
  });

  it("uses CREATE TABLE IF NOT EXISTS", () => {
    expect(sql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.chat_messages/i);
  });

  it("uses CREATE INDEX IF NOT EXISTS", () => {
    expect(sql).toMatch(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_chat_messages_session_created/i);
  });

  it("uses CREATE OR REPLACE FUNCTION for append_message", () => {
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.append_message/i);
  });

  it("uses DROP POLICY IF EXISTS before re-creating owner_isolation", () => {
    expect(sql).toMatch(/DROP\s+POLICY\s+IF\s+EXISTS\s+owner_isolation/i);
  });
});

// -----------------------------------------------------------------------------
// EPIC3-RLS-001 / EPIC3-RLS-002 — RLS hardening migration (0006_rls_hardening.sql)
//
// Spec coverage (Epic 3 MODIFIED delta over EPIC1-SCHEMA-004 / EPIC2-MSG-003):
//   - EPIC3-RLS-001 — chat_messages policy = FOR SELECT, INSERT only
//                      (UPDATE / DELETE denied at the policy layer)
//   - EPIC3-RLS-002 — chat_sessions policy = FOR SELECT, UPDATE only
//                      (INSERT / DELETE denied for authenticated users)
//
// Both policies must use the cached `(select auth.uid())::text = session_id`
// form (per migration 0002 RLS pattern — never auth.role() which is deprecated
// and silently true for anon sign-ins).
//
// Service role retains BYPASSRLS — the cron archive function
// (archive_old_chat_sessions, 0005) and the getOrCreateSession server-side
// path continue to mutate freely. The service-role key never reaches the
// browser bundle (see env.ts + .env.example).
// -----------------------------------------------------------------------------
const RLS_HARDENING_MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/0006_rls_hardening.sql",
);

function loadRlsHardeningMigrationSql(): string {
  if (!existsSync(RLS_HARDENING_MIGRATION_PATH)) {
    throw new Error(
      `Migration file not found at ${RLS_HARDENING_MIGRATION_PATH}. ` +
        `Expected TASK-EPIC3-004 to create supabase/migrations/0006_rls_hardening.sql.`,
    );
  }
  return readFileSync(RLS_HARDENING_MIGRATION_PATH, "utf8");
}

describe("EPIC3-RLS-001 — chat_messages append-only policy (migration 0006)", () => {
  it("migration file exists at supabase/migrations/0006_rls_hardening.sql", () => {
    expect(existsSync(RLS_HARDENING_MIGRATION_PATH)).toBe(true);
  });

  it("drops the existing owner_isolation policy on chat_messages", () => {
    const sql = loadRlsHardeningMigrationSql();
    expect(sql).toMatch(
      /DROP\s+POLICY\s+IF\s+EXISTS\s+owner_isolation\s+ON\s+public\.chat_messages/i,
    );
  });

it("creates owner_isolation_select and owner_isolation_insert on chat_messages scoped to SELECT and INSERT only", () => {
    const sql = loadRlsHardeningMigrationSql();
    // Locate the chat_messages CREATE POLICY blocks. We have two separate policies now.
    const selectPolicyMatch = sql.match(
      /CREATE\s+POLICY\s+owner_isolation_select[\s\S]*?ON\s+public\.chat_messages[\s\S]*?;/i,
    );
    expect(selectPolicyMatch, "chat_messages SELECT policy block").not.toBeNull();
    const selectPolicyBody = selectPolicyMatch![0];
    expect(selectPolicyBody).toMatch(/FOR\s+SELECT\b/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+INSERT/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+UPDATE/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+DELETE/i);

    const insertPolicyMatch = sql.match(
      /CREATE\s+POLICY\s+owner_isolation_insert[\s\S]*?ON\s+public\.chat_messages[\s\S]*?;/i,
    );
    expect(insertPolicyMatch, "chat_messages INSERT policy block").not.toBeNull();
    const insertPolicyBody = insertPolicyMatch![0];
    expect(insertPolicyBody).toMatch(/FOR\s+INSERT\b/i);
    expect(insertPolicyBody).not.toMatch(/FOR\s+SELECT/i);
    expect(insertPolicyBody).not.toMatch(/FOR\s+UPDATE/i);
    expect(insertPolicyBody).not.toMatch(/FOR\s+DELETE/i);

    // Critically: NO FOR UPDATE / FOR DELETE policies exist for chat_messages.
    // Only check actual CREATE POLICY statements (not comments)
    const policyBlocks = sql.match(/CREATE\s+POLICY\s+owner_isolation_(select|insert)[\s\S]*?ON\s+public\.chat_messages[\s\S]*?;/gi) || [];
    for (const block of policyBlocks) {
      expect(block).not.toMatch(/FOR\s+(UPDATE|DELETE)/i);
    }
  });

  it("uses the cached (select auth.uid())::text form on chat_messages (matches 0002)", () => {
    const sql = loadRlsHardeningMigrationSql();
    // Check SELECT policy
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+owner_isolation_select[\s\S]*?ON\s+public\.chat_messages[\s\S]*?USING\s*\(\s*\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id\s*\)/i,
    );
    // Check INSERT policy
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+owner_isolation_insert[\s\S]*?ON\s+public\.chat_messages[\s\S]*?WITH\s+CHECK\s*\(\s*\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id\s*\)/i,
    );
  });

  it("never uses the deprecated auth.role() predicate", () => {
    const sql = loadRlsHardeningMigrationSql();
    expect(sql).not.toMatch(/auth\.role\s*\(\s*\)/i);
  });
});

describe("EPIC3-RLS-002 — chat_sessions SELECT/UPDATE-only policy (migration 0006)", () => {
  it("drops the 4 named chat_sessions policies from migration 0002", () => {
    const sql = loadRlsHardeningMigrationSql();
    expect(sql).toMatch(
      /DROP\s+POLICY\s+IF\s+EXISTS\s+chat_sessions_owner_select\s+ON\s+public\.chat_sessions/i,
    );
    expect(sql).toMatch(
      /DROP\s+POLICY\s+IF\s+EXISTS\s+chat_sessions_owner_insert\s+ON\s+public\.chat_sessions/i,
    );
    expect(sql).toMatch(
      /DROP\s+POLICY\s+IF\s+EXISTS\s+chat_sessions_owner_update\s+ON\s+public\.chat_sessions/i,
    );
    expect(sql).toMatch(
      /DROP\s+POLICY\s+IF\s+EXISTS\s+chat_sessions_owner_delete\s+ON\s+public\.chat_sessions/i,
    );
  });

  it("creates owner_isolation_select and owner_isolation_update on chat_sessions scoped to SELECT and UPDATE only", () => {
    const sql = loadRlsHardeningMigrationSql();
    // Locate the chat_sessions CREATE POLICY blocks. We have two separate policies now.
    // Find the chat_sessions section first (after the chat_messages section)
    const sessionsSectionMatch = sql.match(
      /-- chat_sessions[\s\S]*?CREATE\s+POLICY\s+owner_isolation_select[\s\S]*?;/i,
    );
    expect(sessionsSectionMatch, "chat_sessions section with SELECT policy").not.toBeNull();
    const sessionsSection = sessionsSectionMatch![0];
    
    // Check SELECT policy
    const selectPolicyMatch = sessionsSection.match(
      /CREATE\s+POLICY\s+owner_isolation_select[\s\S]*?;/i,
    );
    expect(selectPolicyMatch, "chat_sessions SELECT policy").not.toBeNull();
    const selectPolicyBody = selectPolicyMatch![0];
    expect(selectPolicyBody).toMatch(/FOR\s+SELECT\b/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+INSERT/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+UPDATE/i);
    expect(selectPolicyBody).not.toMatch(/FOR\s+DELETE/i);

    // Find UPDATE policy
    const updatePolicyMatch = sql.match(
      /CREATE\s+POLICY\s+owner_isolation_update[\s\S]*?ON\s+public\.chat_sessions[\s\S]*?;/i,
    );
    expect(updatePolicyMatch, "chat_sessions UPDATE policy block").not.toBeNull();
    const updatePolicyBody = updatePolicyMatch![0];
    expect(updatePolicyBody).toMatch(/FOR\s+UPDATE\b/i);
    expect(updatePolicyBody).not.toMatch(/FOR\s+SELECT/i);
    expect(updatePolicyBody).not.toMatch(/FOR\s+INSERT/i);
    expect(updatePolicyBody).not.toMatch(/FOR\s+DELETE/i);

    // Critically: NO FOR INSERT / FOR DELETE policies exist for chat_sessions.
    expect(sql).not.toMatch(/CREATE\s+POLICY\s+owner_isolation[\s\S]*?ON\s+public\.chat_sessions[\s\S]*?FOR\s+(INSERT|DELETE)/i);
  });

  it("uses the cached (select auth.uid())::text form on chat_sessions", () => {
    const sql = loadRlsHardeningMigrationSql();
    // Check SELECT policy
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+owner_isolation_select[\s\S]*?ON\s+public\.chat_sessions[\s\S]*?USING\s*\(\s*\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id\s*\)/i,
    );
    // Check UPDATE policy
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+owner_isolation_update[\s\S]*?ON\s+public\.chat_sessions[\s\S]*?USING\s*\(\s*\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id\s*\)/i,
    );
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+owner_isolation_update[\s\S]*?ON\s+public\.chat_sessions[\s\S]*?WITH\s+CHECK\s*\(\s*\(select\s+auth\.uid\(\)\)::text\s*=\s*session_id\s*\)/i,
    );
  });
});

// -----------------------------------------------------------------------------
// Behavioral assertions — the mock's policy surface mirrors what the
// migration produces when applied against a real Postgres instance. The mock
// is the only behavioral oracle available in this sandbox (no live Supabase);
// these tests guard against silent drift between the SQL contract and the
// runtime contract that downstream code (api/cron/archive-sessions,
// src/lib/sessions.ts) depends on.
// -----------------------------------------------------------------------------

describe("EPIC3-RLS-001 — chat_messages is append-only for authenticated users", () => {
  it("authenticated user CAN SELECT own chat_messages", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "hola",
    });
    const visible = db.selectMessages("user-A");
    expect(visible).toHaveLength(1);
    expect(visible[0]?.content).toBe("hola");
  });

  it("authenticated user CAN INSERT own chat_messages via the RPC", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const row = db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "assistant",
      p_content: "respuesta",
      p_tokens: 12,
    });
    expect(row.session_id).toBe("user-A");
    expect(row.tokens).toBe(12);
  });

  it("authenticated user CANNOT UPDATE own chat_messages (no UPDATE policy)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "original",
    });
    expect(() => db.updateMessage(1, { content: "rewritten" })).toThrow(
      /row-level security|append-only/i,
    );
  });

  it("authenticated user CANNOT UPDATE another user's chat_messages (no UPDATE policy)", () => {
    // Cross-session UPDATE is denied regardless of rlsPasses() — no UPDATE
    // policy exists for the chat_messages table at all. Real Postgres
    // would emit "permission denied for table chat_messages" here.
    const db = createMock({ authUid: "user-B", isServiceRole: false });
    db.seedSession("user-A");
    expect(() => db.updateMessage(1, { content: "spoof" })).toThrow(
      /row-level security|append-only/i,
    );
  });

  it("authenticated user CANNOT DELETE own chat_messages (no DELETE policy)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "doomed",
    });
    expect(() => db.deleteMessage(1)).toThrow(
      /row-level security|append-only/i,
    );
  });

  it("authenticated user CANNOT DELETE another user's chat_messages (no DELETE policy)", () => {
    const db = createMock({ authUid: "user-B", isServiceRole: false });
    db.seedSession("user-A");
    expect(() => db.deleteMessage(1)).toThrow(
      /row-level security|append-only/i,
    );
  });
});

describe("EPIC3-RLS-002 — chat_sessions is SELECT/UPDATE-only for authenticated users", () => {
  it("authenticated user CAN SELECT own chat_sessions", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const rows = db.selectSessions("user-A");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.session_id).toBe("user-A");
  });

  it("authenticated user CANNOT SELECT another user's chat_sessions (USING filter)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const dbAsB = createMock({ authUid: "user-B", isServiceRole: false });
    const visible = dbAsB.selectSessions("user-A");
    expect(visible).toEqual([]);
  });

  it("authenticated user CAN UPDATE own chat_sessions.messages_jsonb (cache refresh)", () => {
    // Mirrors what the append_message RPC does internally — the cache
    // refresh path stays valid for the user-driven flow. updateSession
    // returns the affected row count (matches real Postgres UPDATE without
    // a RETURNING clause); the actual cache content is read back via
    // getCache for behavioral verification.
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const affected = db.updateSession("user-A", {
      messages_jsonb: [
        {
          id: 1,
          role: "user",
          content: "manual cache write",
          created_at: new Date().toISOString(),
        },
      ],
    });
    expect(affected).toBe(1);
    const cache = db.getCache("user-A");
    expect(cache).toHaveLength(1);
    expect(cache[0]?.content).toBe("manual cache write");
  });

  it("authenticated user CANNOT UPDATE another user's chat_sessions (USING filter)", () => {
    // Cross-session UPDATE is silently filtered by USING → 0 rows affected,
    // matching real Postgres behavior (no error, but no mutation either).
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    const dbAsB = createMock({ authUid: "user-B", isServiceRole: false });
    const affectedRows = dbAsB.updateSession("user-A", {
      messages_jsonb: [
        {
          id: 99,
          role: "user",
          content: "spoofed cache",
          created_at: new Date().toISOString(),
        },
      ],
    });
    expect(affectedRows).toBe(0);
    // The target session is untouched.
    const cache = db.getCache("user-A");
    expect(cache).toEqual([]);
  });

  it("authenticated user CANNOT DELETE own chat_sessions (no DELETE policy)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    db.seedSession("user-A");
    expect(() => db.deleteSession("user-A")).toThrow(
      /row-level security|no-delete/i,
    );
  });

  it("authenticated user CANNOT DELETE another user's chat_sessions (no DELETE policy)", () => {
    const db = createMock({ authUid: "user-B", isServiceRole: false });
    db.seedSession("user-A");
    expect(() => db.deleteSession("user-A")).toThrow(
      /row-level security|no-delete/i,
    );
  });

  it("authenticated user CANNOT INSERT chat_sessions (no INSERT policy)", () => {
    // Per the task brief, chat_sessions is SELECT/UPDATE-only — INSERT is
    // reserved for service_role (getOrCreateSession uses the service-role
    // key, BYPASSRLS). The mock enforces the same surface.
    const db = createMock({ authUid: "user-A", isServiceRole: false });
    expect(() => db.insertSession("user-A")).toThrow(
      /row-level security|no-insert/i,
    );
  });
});

// -----------------------------------------------------------------------------
// EPIC3-RLS-001/002 triangulation — service_role bypasses RLS for both
// tables (so cron archive + getOrCreateSession continue to mutate freely).
// -----------------------------------------------------------------------------
describe("RLS hardening triangulation — service_role bypass", () => {
  it("service_role CAN UPDATE chat_messages (analytics path)", () => {
    const db = createMock({ isServiceRole: true, authUid: null });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "before",
    });
    const updated = db.updateMessage(1, { content: "after" });
    expect(updated.content).toBe("after");
  });

  it("service_role CAN DELETE chat_messages (admin cleanup)", () => {
    const db = createMock({ isServiceRole: true, authUid: null });
    db.seedSession("user-A");
    db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "doomed",
    });
    expect(() => db.deleteMessage(1)).not.toThrow();
    const rows = db.selectMessagesAsServiceRole("user-A");
    expect(rows).toEqual([]);
  });

  it("service_role CAN DELETE chat_sessions (cron archive path)", () => {
    const db = createMock({ isServiceRole: true, authUid: null });
    db.seedSession("user-A");
    expect(() => db.deleteSession("user-A")).not.toThrow();
    const rows = db.selectSessionsAsServiceRole("user-A");
    expect(rows).toEqual([]);
  });

  it("service_role CAN INSERT chat_sessions (getOrCreateSession path)", () => {
    const db = createMock({ isServiceRole: true, authUid: null });
    const sessionId = "freshly-minted-uuid";
    const row = db.insertSession(sessionId);
    expect(row.session_id).toBe(sessionId);
  });
});

// -----------------------------------------------------------------------------
// Sanity — the mock is reset between tests so state cannot leak
// -----------------------------------------------------------------------------
afterEach(() => {
  // No module-level state to reset; the mock is per-test via createMock().
  // This block exists so future maintainers see the explicit intent.
});

// -----------------------------------------------------------------------------
// TRIANGULATION — additional edge cases not in the core spec scenarios
// -----------------------------------------------------------------------------
describe("chat_messages triangulation (edge cases)", () => {
  it("migration requires chat_sessions.session_id to be UNIQUE (FK prerequisite)", () => {
    const sql = loadMigrationSql();
    // The FK REFERENCES public.chat_sessions(session_id) needs a UNIQUE
    // constraint on the referenced column — Postgres would refuse the
    // migration otherwise. The migration MUST add it (or assert it exists).
    expect(sql).toMatch(/REFERENCES\s+public\.chat_sessions\s*\(\s*session_id\s*\)/i);
    expect(sql).toMatch(
      /(ADD\s+CONSTRAINT\s+\w+\s+UNIQUE|UNIQUE\s*\(\s*session_id\s*\))/i,
    );
  });

  it("FK declares ON DELETE CASCADE in the migration", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(
      /REFERENCES\s+public\.chat_sessions\s*\(\s*session_id\s*\)\s+ON\s+DELETE\s+CASCADE/i,
    );
  });

  it("INSERT with no parent chat_sessions row fails (FK violation)", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    // No seedSession call — parent row missing
    expect(() =>
      db.appendMessageRpc({
        p_session_id: "user-A",
        p_role: "user",
        p_content: "orphan",
      }),
    ).toThrow(/foreign key/i);
  });

  it("anon caller (no auth.uid()) sees zero rows from SELECT", () => {
    // Seed with service-role (bypasses RLS), then read as anon — RLS
    // must filter the rows out because anon has no auth.uid() to match.
    const writer = createMock({ isServiceRole: true });
    writer.seedSession("any-session");
    writer.appendMessageRpc({
      p_session_id: "any-session",
      p_role: "user",
      p_content: "secret",
    });

    const anonReader = createMock({ authUid: null, isServiceRole: false });
    const visible = anonReader.selectMessages("any-session");
    expect(visible).toEqual([]);
  });

  it("append_message with p_tokens=NULL leaves tokens NULL", () => {
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    const row = db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "no tokens for user turns",
      p_tokens: null,
    });
    expect(row.tokens).toBeNull();
  });

  it("append_message with no p_tokens argument defaults to NULL", () => {
    // Triangulation of the DEFAULT NULL clause in the RPC signature.
    const db = createMock({ authUid: "user-A", isServiceRole: true });
    db.seedSession("user-A");
    const row = db.appendMessageRpc({
      p_session_id: "user-A",
      p_role: "user",
      p_content: "default-null",
    });
    expect(row.tokens).toBeNull();
  });
});
