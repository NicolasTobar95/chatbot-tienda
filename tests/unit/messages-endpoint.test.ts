/**
 * Unit tests for `GET /api/messages` — loading a past conversation's history.
 *
 * Strategy: mock `@/lib/supabase.getServerSupabase` (returns a fake client
 * backing `from('chat_sessions')` ownership probe) and
 * `@/lib/context.loadRecentMessages` (the loader that supplies the rows).
 * The route module is imported dynamically after the mocks settle (vitest
 * hoists `vi.mock`).
 *
 * Covers the four cases:
 *   - ownership allow  — device_id matches → mapped messages returned.
 *   - ownership allow  — session matches the `chat_session_id` cookie.
 *   - ownership deny   — device_id mismatch → `{ messages: [] }` (no leak).
 *   - missing session_id → `{ messages: [] }`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { APIRoute } from "astro";
import type { ChatMessageRow } from "@/lib/context";

// Module mocks — declared hoisted so the route import resolves to fakes.
let mockSupabase: any;
let mockGetServerSupabase: ReturnType<typeof vi.fn>;
let mockLoadRecentMessages: ReturnType<typeof vi.fn>;

vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

vi.mock("@/lib/context", () => ({
  loadRecentMessages: (...args: unknown[]) =>
    mockLoadRecentMessages(...(args as Parameters<typeof mockLoadRecentMessages>)),
}));

type SessionRow = { device_id?: string | null };

const rows: Record<string, SessionRow | null> = {};

function resetState() {
  for (const key of Object.keys(rows)) delete rows[key];
}

function makeSupabaseMock() {
  return {
    from: vi.fn((table: string) => {
      if (table !== "chat_sessions") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: vi.fn(() => ({
          eq: vi.fn((_col: string, value: string) => ({
            maybeSingle: vi.fn(async () => {
              const row = value in rows ? rows[value] : null;
              if (row === null || row === undefined) {
                return { data: null, error: null };
              }
              return { data: row, error: null };
            }),
          })),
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

const sampleRows: ChatMessageRow[] = [
  {
    id: 11,
    session_id: "sess-1",
    role: "user",
    content: "Hola",
    tokens: 3,
    created_at: "2026-08-20T10:00:00.000Z",
  },
  {
    id: 12,
    session_id: "sess-1",
    role: "assistant",
    content: "¿Qué buscas?",
    tokens: 5,
    created_at: "2026-08-20T10:00:01.000Z",
  },
];

describe("GET /api/messages", () => {
  let routeModule: { GET: APIRoute };

  beforeEach(async () => {
    resetState();
    mockSupabase = makeSupabaseMock();
    mockGetServerSupabase = vi.fn(() => mockSupabase);
    mockLoadRecentMessages = vi.fn(async () => sampleRows);
    routeModule = await import("@/pages/api/messages");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns [] when session_id is missing", async () => {
    const res = await routeModule.GET(
      createContext("http://localhost/api/messages?device_id=dev-1", undefined),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages).toEqual([]);
    expect(mockLoadRecentMessages).not.toHaveBeenCalled();
  });

  it("allows and maps rows when device_id matches", async () => {
    rows["sess-1"] = { device_id: "dev-1" };

    const res = await routeModule.GET(
      createContext(
        "http://localhost/api/messages?session_id=sess-1&device_id=dev-1",
        undefined,
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mockLoadRecentMessages).toHaveBeenCalledWith(mockSupabase, "sess-1");
    expect(body.messages).toEqual([
      { id: "11", role: "user", content: "Hola", created_at: "2026-08-20T10:00:00.000Z" },
      { id: "12", role: "assistant", content: "¿Qué buscas?", created_at: "2026-08-20T10:00:01.000Z" },
    ]);
  });

  it("allows when session_id matches the chat_session_id cookie", async () => {
    rows["sess-cookie"] = { device_id: "someone-else" };

    const res = await routeModule.GET(
      createContext(
        "http://localhost/api/messages?session_id=sess-cookie&device_id=dev-1",
        "sess-cookie",
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages).toHaveLength(2);
  });

  it("denies and returns [] when device_id mismatches (no leak)", async () => {
    rows["sess-1"] = { device_id: "dev-1" };

    const res = await routeModule.GET(
      createContext(
        "http://localhost/api/messages?session_id=sess-1&device_id=dev-2",
        undefined,
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages).toEqual([]);
    expect(mockLoadRecentMessages).not.toHaveBeenCalled();
  });

  it("denies and returns [] for an unknown session_id (no row)", async () => {
    const res = await routeModule.GET(
      createContext(
        "http://localhost/api/messages?session_id=ghost&device_id=dev-1",
        undefined,
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages).toEqual([]);
    expect(mockLoadRecentMessages).not.toHaveBeenCalled();
  });

  it("returns [] (and does not throw) when loadRecentMessages rejects", async () => {
    rows["sess-1"] = { device_id: "dev-1" };
    mockLoadRecentMessages = vi.fn(async () => {
      throw new Error("db down");
    });

    const res = await routeModule.GET(
      createContext(
        "http://localhost/api/messages?session_id=sess-1&device_id=dev-1",
        undefined,
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.messages).toEqual([]);
  });
});