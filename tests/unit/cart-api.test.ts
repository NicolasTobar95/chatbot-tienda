/**
 * Unit tests for `POST /api/cart` — fast-path client-side cart mutations.
 *
 * Strategy: mock `@/lib/supabase.getServerSupabase` (returns a fake client
 * backing the ownership probe + `loadState`/`saveState` read/write) and
 * `@/lib/products.getProduct` (the add resolution). The route module is
 * imported dynamically after the mocks settle (vitest hoists `vi.mock`).
 *
 * Covers:
 *   - add      — IDEMPOTENT: product resolved via getProduct and appended with
 *                imagen_url; if already present the cart is returned unchanged.
 *   - increment— bumps an existing line's cantidad (or appends when missing).
 *   - remove   — item filtered out of the seeded cart.
 *   - clear    — cart emptied.
 *   - ownership deny — device_id mismatch → `{ cart: [] }`, no mutation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { APIRoute } from "astro";
import type { CartItem } from "@/lib/schemas";

let mockGetServerSupabase: ReturnType<typeof vi.fn>;
let mockGetProduct: ReturnType<typeof vi.fn>;

vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

vi.mock("@/lib/products", () => ({
  getProduct: (...args: unknown[]) =>
    mockGetProduct(...(args as Parameters<typeof mockGetProduct>)),
}));

const itemA: CartItem = {
  product_id: 1,
  nombre: "Producto A",
  categoria: "GPU",
  precio: 10,
  cantidad: 1,
  imagen_url: null,
};

const productRow = {
  id: 42,
  nombre: "Producto 42",
  categoria: "RAM",
  precio: 99,
  stock: 5,
  fecha_ingreso: "2025-01-01",
  imagen_url: "https://example.com/p42.jpg",
};

type Store = {
  sessionRow: { device_id?: string | null } | null;
  conversationState: unknown;
};

function makeSupabaseMock(store: Store) {
  return {
    from: vi.fn((table: string) => {
      if (table !== "chat_sessions") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: vi.fn((cols: string) => ({
          eq: vi.fn((_col: string, _value: string) => ({
            maybeSingle: vi.fn(async () => {
              if (cols.includes("device_id")) {
                return { data: store.sessionRow, error: null };
              }
              if (cols.includes("conversation_state")) {
                return {
                  data: { conversation_state: store.conversationState },
                  error: null,
                };
              }
              return { data: null, error: null };
            }),
          })),
        })),
        update: vi.fn((payload: { conversation_state: unknown }) => {
          store.conversationState = payload.conversation_state;
          return {
            eq: vi.fn(async () => ({ data: null, error: null })),
          };
        }),
      };
    }),
  };
}

function createContext(url: string, cookieSessionId: string | undefined, body: unknown): any {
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
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
    props: {},
    locals: {},
    redirect: () => new Response(),
  };
}

describe("POST /api/cart", () => {
  let routeModule: { POST: APIRoute };
  let store: Store;

  beforeEach(async () => {
    store = {
      sessionRow: { device_id: "dev-1" },
      conversationState: { intent: null, state: {}, stage: "NEW" },
    };
    mockGetServerSupabase = vi.fn(() => makeSupabaseMock(store));
    mockGetProduct = vi.fn(async () => productRow);
    routeModule = await import("@/pages/api/cart");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("adds a product (resolved via getProduct) when the device owns the session", async () => {
    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "add",
          product_id: 42,
        },
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cart).toEqual([
      {
        product_id: 42,
        nombre: "Producto 42",
        categoria: "RAM",
        precio: 99,
        cantidad: 1,
        imagen_url: "https://example.com/p42.jpg",
      },
    ]);
    expect(mockGetProduct).toHaveBeenCalledWith(
      expect.anything(),
      { product_id: 42 },
    );
  });

  it("adds a product with an explicit cantidad via the increment action (resolved via getProduct)", async () => {
    store.conversationState = {
      intent: null,
      state: {},
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "increment",
          product_id: 42,
          cantidad: 3,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([
      {
        product_id: 42,
        nombre: "Producto 42",
        categoria: "RAM",
        precio: 99,
        cantidad: 3,
        imagen_url: "https://example.com/p42.jpg",
      },
    ]);
  });

  it("add is IDEMPOTENT for an already-present product (cart unchanged, no duplicate, no quantity change)", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [itemA] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "add",
          product_id: 1,
        },
      ),
    );
    const body = await res.json();
    // The client button's `add` must NOT increment an existing line — it
    // returns the cart EXACTLY as-is (single line, cantidad: 1).
    expect(body.cart).toEqual([{ ...itemA, cantidad: 1 }]);
    expect(mockGetProduct).not.toHaveBeenCalled();
  });

  it("increment bumps the cantidad of an existing item by one", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [{ ...itemA, cantidad: 2 }] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "increment",
          product_id: 1,
          cantidad: 1,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([{ ...itemA, cantidad: 3 }]);
    expect(mockGetProduct).not.toHaveBeenCalled();
  });

  it("set_quantity sets an item's cantidad exactly", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [{ ...itemA, cantidad: 2 }] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "set_quantity",
          product_id: 1,
          cantidad: 5,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([{ ...itemA, cantidad: 5 }]);
  });

  it("set_quantity removes the item when cantidad is 0", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [itemA, { ...itemA, product_id: 2 }] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "set_quantity",
          product_id: 1,
          cantidad: 0,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([{ ...itemA, product_id: 2 }]);
  });

  it("set_quantity removes the item when cantidad is negative", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [itemA] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "set_quantity",
          product_id: 1,
          cantidad: -3,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([]);
  });

  it("removes a product from the seeded cart", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [itemA, { ...itemA, product_id: 2 }] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "remove",
          product_id: 1,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([{ ...itemA, product_id: 2 }]);
  });

  it("clears the seeded cart", async () => {
    store.conversationState = {
      intent: null,
      state: { cart: [itemA] },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        { session_id: "sess-1", device_id: "dev-1", action: "clear" },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([]);
  });

  it("allows when session_id matches the chat_session_id cookie", async () => {
    store.sessionRow = { device_id: "someone-else" };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        "sess-1",
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "clear",
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([]);
  });

  it("denies and returns { cart: [] } when device_id mismatches (no mutation)", async () => {
    store.sessionRow = { device_id: "dev-owner" };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-intruder",
          action: "add",
          product_id: 42,
        },
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cart).toEqual([]);
    expect(mockGetProduct).not.toHaveBeenCalled();
  });

  it("normalizes a legacy cart row lacking cantidad before mutating", async () => {
    // A row persisted before `cantidad` existed has no quantity field. The
    // route must normalize it to `cantidad: 1` on read so add/set_quantity/
    // clear operate on a safe shape and the returned cart is total-safe.
    store.conversationState = {
      intent: null,
      state: {
        cart: [
          {
            product_id: 1,
            nombre: "Producto A",
            categoria: "GPU",
            precio: 10,
            imagen_url: null,
          },
        ],
      },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "increment",
          product_id: 1,
          cantidad: 1,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([
      {
        product_id: 1,
        nombre: "Producto A",
        categoria: "GPU",
        precio: 10,
        cantidad: 2,
        imagen_url: null,
      },
    ]);
  });

  it("set_quantity works on a legacy cart row lacking cantidad", async () => {
    store.conversationState = {
      intent: null,
      state: {
        cart: [
          {
            product_id: 1,
            nombre: "Producto A",
            categoria: "GPU",
            precio: 10,
            imagen_url: null,
          },
        ],
      },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        {
          session_id: "sess-1",
          device_id: "dev-1",
          action: "set_quantity",
          product_id: 1,
          cantidad: 5,
        },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([
      {
        product_id: 1,
        nombre: "Producto A",
        categoria: "GPU",
        precio: 10,
        cantidad: 5,
        imagen_url: null,
      },
    ]);
  });

  it("clear works on a cart seeded with a legacy row lacking cantidad", async () => {
    store.conversationState = {
      intent: null,
      state: {
        cart: [
          {
            product_id: 1,
            nombre: "Producto A",
            categoria: "GPU",
            precio: 10,
            imagen_url: null,
          },
        ],
      },
      stage: "NEW",
    };

    const res = await routeModule.POST(
      createContext(
        "http://localhost/api/cart",
        undefined,
        { session_id: "sess-1", device_id: "dev-1", action: "clear" },
      ),
    );
    const body = await res.json();
    expect(body.cart).toEqual([]);
  });
});