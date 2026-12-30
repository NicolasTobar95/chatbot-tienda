/**
 * Unit tests for `src/lib/schemas.ts`.
 *
 * Spec coverage:
 *   - EPIC1-SCHEMAS-001 — schemas are exported, inferred types compile, single
 *     source of truth (this file imports from the canonical module).
 *   - EPIC1-SCHEMAS-002 — Product parses nullable `fecha_ingreso`; rejects
 *     negative or string `precio`.
 *
 * Strategy: pure-schema tests, no DOM, no fetch. Vitest's default node env is
 * sufficient. We exercise `.safeParse()` rather than `.parse()` so each case
 * reads cleanly: `success: boolean` + `error.issues[]` for failures.
 */

import { describe, expect, it } from "vitest";
import {
  BusinessRuleSchema,
  BuscarProductosInputSchema,
  ChatRequestSchema,
  ChatSessionSchema,
  MessageSchema,
  OrderSchema,
  ProductSchema,
  RoleSchema,
  UserPreferenceSchema,
  UserPreferenceWriteSchema,
  AddToCartInputSchema,
  RemoveFromCartInputSchema,
  ClearCartInputSchema,
  ViewCartInputSchema,
  CartItemSchema,
  normalizeCart,
  type Product,
} from "@/lib/schemas";

// ----------------------------------------------------------------------------
// Product — EPIC1-SCHEMAS-002
// ----------------------------------------------------------------------------

const VALID_PRODUCT: Product = {
  id: 1,
  nombre: "RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 10,
  fecha_ingreso: "2025-08-15",
  created_at: "2025-08-15T12:00:00.000Z",
  updated_at: "2025-08-15T12:00:00.000Z",
};

describe("ProductSchema", () => {
  it("parses a valid product (EPIC1-SCHEMAS-002 happy path)", () => {
    const result = ProductSchema.safeParse(VALID_PRODUCT);
    expect(result.success).toBe(true);
  });

  it("accepts null fecha_ingreso (EPIC1-SCHEMAS-002 scenario)", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, fecha_ingreso: null });
    expect(result.success).toBe(true);
  });

  it("rejects negative precio (EPIC1-SCHEMAS-002 scenario)", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, precio: -1 });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path[0] === "precio");
      expect(issue).toBeDefined();
    }
  });

  it("rejects precio = 0 (positive() excludes zero)", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, precio: 0 });
    expect(result.success).toBe(false);
  });

  it("rejects string precio (EPIC1-SCHEMAS-002 scenario)", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, precio: "free" });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path[0] === "precio");
      expect(issue).toBeDefined();
    }
  });

  it("rejects invalid fecha_ingreso format (not YYYY-MM-DD)", () => {
    const result = ProductSchema.safeParse({
      ...VALID_PRODUCT,
      fecha_ingreso: "not-a-date",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path[0] === "fecha_ingreso");
      expect(issue).toBeDefined();
    }
  });

  it("rejects negative stock (DB CHECK constraint mirrored in schema)", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, stock: -3 });
    expect(result.success).toBe(false);
  });

  it("rejects empty nombre", () => {
    const result = ProductSchema.safeParse({ ...VALID_PRODUCT, nombre: "" });
    expect(result.success).toBe(false);
  });

  it("treats created_at / updated_at as optional (API may omit)", () => {
    const { created_at: _c, updated_at: _u, ...withoutTimestamps } = VALID_PRODUCT;
    const result = ProductSchema.safeParse(withoutTimestamps);
    expect(result.success).toBe(true);
  });

  it("preserves accented categoria byte-faithfully (UTF-8 invariant)", () => {
    const result = ProductSchema.safeParse({
      ...VALID_PRODUCT,
      categoria: "Tarjetas Gráficas",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.categoria).toBe("Tarjetas Gráficas");
    }
  });
});

// ----------------------------------------------------------------------------
// BuscarProductos — EPIC4-TOOL-001 (variable result count via `limit`)
// ----------------------------------------------------------------------------

describe("BuscarProductosInputSchema — limit (1..5)", () => {
  it("accepts a limit within 1..5", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 1 }).success).toBe(true);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 5 }).success).toBe(true);
  });

  it("rejects limit 0, 6, negative and fractional", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 0 }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 6 }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: -2 }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 2.5 }).success).toBe(false);
  });

  it("accepts sort price_asc and price_desc", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", sort: "price_asc" }).success).toBe(true);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", sort: "price_desc" }).success).toBe(true);
  });

  it("treats sort as optional (omitted is allowed)", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "x" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.sort).toBeUndefined();
    }
  });

  it("rejects invalid sort values (e.g. 'cheapest', 'price', 'expensive')", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", sort: "cheapest" }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", sort: "price" }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", sort: "expensive" }).success).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// Role + Message
// ----------------------------------------------------------------------------

describe("RoleSchema", () => {
  it("accepts 'user' and 'assistant'", () => {
    expect(RoleSchema.safeParse("user").success).toBe(true);
    expect(RoleSchema.safeParse("assistant").success).toBe(true);
  });

  it("rejects other role strings", () => {
    expect(RoleSchema.safeParse("bot").success).toBe(false);
    expect(RoleSchema.safeParse("system").success).toBe(false);
    expect(RoleSchema.safeParse("").success).toBe(false);
  });
});

describe("MessageSchema (UI shape)", () => {
  it("parses a user message with timestamp", () => {
    const result = MessageSchema.safeParse({
      role: "user",
      content: "Hola",
      timestamp: "2025-08-15T12:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty content", () => {
    const result = MessageSchema.safeParse({
      role: "user",
      content: "",
      timestamp: "2025-08-15T12:00:00.000Z",
    });
    expect(result.success).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// ChatRequest — POST /api/chat input
// ----------------------------------------------------------------------------

describe("ChatRequestSchema", () => {
  it("parses a single-message request", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [{ role: "user", content: "Hola" }],
    });
    expect(result.success).toBe(true);
  });

  it("parses a multi-turn conversation", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [
        { role: "user", content: "Hola" },
        { role: "assistant", content: "¡Hola! ¿En qué te ayudo?" },
        { role: "user", content: "Busco una RTX" },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty messages array (EPIC1-API-001 scenario)", () => {
    const result = ChatRequestSchema.safeParse({ messages: [] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "messages")).toBe(true);
    }
  });

  it("rejects invalid role (EPIC1-API-001 scenario)", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [{ role: "bot", content: "Hola" }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find(
        (i) => i.path[0] === "messages" && i.path[1] === 0 && i.path[2] === "role"
      );
      expect(issue).toBeDefined();
    }
  });

  it("rejects empty content in any message", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [
        { role: "user", content: "Hola" },
        { role: "assistant", content: "" },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects missing messages field", () => {
    const result = ChatRequestSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  // -------------------------------------------------------------------------
  // EPIC2-API-001 — session_id is optional on the wire (anonymous sessions
  // start with no id; the server mints a UUID and sets a cookie).
  // -------------------------------------------------------------------------

  it("accepts a request with an optional session_id (EPIC2-API-001)", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [{ role: "user", content: "Hola" }],
      session_id: "550e8400-e29b-41d4-a716-446655440000",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.session_id).toBe("550e8400-e29b-41d4-a716-446655440000");
    }
  });

  it("accepts a request without session_id (anonymous flow)", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [{ role: "user", content: "Hola" }],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.session_id).toBeUndefined();
    }
  });

  it("rejects an empty session_id string (server only mints UUIDs)", () => {
    const result = ChatRequestSchema.safeParse({
      messages: [{ role: "user", content: "Hola" }],
      session_id: "",
    });
    expect(result.success).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// Other table schemas — mirror DB rows for typed API responses.
// ----------------------------------------------------------------------------

describe("BusinessRuleSchema", () => {
  it("parses a rule with open-ended vigente_hasta (null)", () => {
    const result = BusinessRuleSchema.safeParse({
      id: 1,
      clave: "shipping_policy",
      valor_json: { max_weight_kg: 25, free_above: 50000 },
      descripcion: "Política de envío estándar",
      vigente_desde: "2025-01-01",
      vigente_hasta: null,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty clave", () => {
    const result = BusinessRuleSchema.safeParse({
      id: 1,
      clave: "",
      valor_json: {},
      descripcion: null,
      vigente_desde: "2025-01-01",
      vigente_hasta: null,
    });
    expect(result.success).toBe(false);
  });
});

describe("UserPreferenceSchema", () => {
  it("parses a session preference", () => {
    const result = UserPreferenceSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      clave: "language",
      valor: "es-AR",
      created_at: "2025-08-15T12:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });
});

// ----------------------------------------------------------------------------
// UserPreferenceWriteSchema — EPIC3-PREFS-002 (write-side validation for the
// `saveUserPreference` helper). Validates the input shape before the helper
// touches the DB. Lives in `src/lib/preferences.ts` (where the helper can
// import it without a circular reference back to `@/lib/schemas`) and is
// re-exported here for callers that prefer the canonical schemas surface.
// ----------------------------------------------------------------------------

describe("UserPreferenceWriteSchema (EPIC3-PREFS-002)", () => {
  it("accepts a valid { clave, valor } payload (happy path)", () => {
    const result = UserPreferenceWriteSchema.safeParse({
      clave: "tema",
      valor: "oscuro",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ clave: "tema", valor: "oscuro" });
    }
  });

  it("rejects an empty clave (issue path ['clave'])", () => {
    const result = UserPreferenceWriteSchema.safeParse({
      clave: "",
      valor: "oscuro",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "clave")).toBe(true);
    }
  });

  it("rejects an empty valor (issue path ['valor'])", () => {
    const result = UserPreferenceWriteSchema.safeParse({
      clave: "tema",
      valor: "",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "valor")).toBe(true);
    }
  });

  it("rejects a missing clave field", () => {
    const result = UserPreferenceWriteSchema.safeParse({ valor: "oscuro" });
    expect(result.success).toBe(false);
  });

  it("rejects a missing valor field", () => {
    const result = UserPreferenceWriteSchema.safeParse({ clave: "tema" });
    expect(result.success).toBe(false);
  });

  it("rejects a non-string clave (type drift prevention)", () => {
    const result = UserPreferenceWriteSchema.safeParse({
      clave: 123,
      valor: "oscuro",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a non-string valor (type drift prevention)", () => {
    const result = UserPreferenceWriteSchema.safeParse({
      clave: "tema",
      valor: 123,
    });
    expect(result.success).toBe(false);
  });
});

describe("ChatSessionSchema", () => {
  it("parses a session with empty messages array", () => {
    const result = ChatSessionSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      messages_jsonb: [],
      created_at: "2025-08-15T12:00:00.000Z",
      updated_at: "2025-08-15T12:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("parses a session with messages_jsonb as unknown JSON", () => {
    const result = ChatSessionSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      messages_jsonb: { history: [{ role: "user", content: "x" }] },
    });
    expect(result.success).toBe(true);
  });
});

describe("OrderSchema", () => {
  it("parses an order in pending state", () => {
    const result = OrderSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      items_jsonb: [{ product_id: 1, nombre: "RTX 4060", precio: 599.99, qty: 1 }],
      total: 599.99,
      estado: "pending",
      created_at: "2025-08-15T12:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });

  it("allows total = 0 (free orders / promo)", () => {
    const result = OrderSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      items_jsonb: [],
      total: 0,
      estado: "paid",
    });
    expect(result.success).toBe(true);
  });

  it("rejects negative total", () => {
    const result = OrderSchema.safeParse({
      id: 1,
      session_id: "sess-abc",
      items_jsonb: [],
      total: -10,
      estado: "pending",
    });
    expect(result.success).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// Cart — per-conversation simulated shopping cart (Phase 8).
// ----------------------------------------------------------------------------

describe("Cart input schemas", () => {
  it("AddToCartInputSchema accepts a positive product_id", () => {
    expect(AddToCartInputSchema.safeParse({ product_id: 5 }).success).toBe(true);
  });

  it("AddToCartInputSchema rejects non-positive / fractional product_id", () => {
    expect(AddToCartInputSchema.safeParse({ product_id: 0 }).success).toBe(false);
    expect(AddToCartInputSchema.safeParse({ product_id: -1 }).success).toBe(false);
    expect(AddToCartInputSchema.safeParse({ product_id: 1.5 }).success).toBe(false);
  });

  it("AddToCartInputSchema rejects a missing product_id", () => {
    expect(AddToCartInputSchema.safeParse({}).success).toBe(false);
  });

  it("AddToCartInputSchema accepts an optional cantidad (default 1)", () => {
    const omitted = AddToCartInputSchema.safeParse({ product_id: 5 });
    expect(omitted.success).toBe(true);
    if (omitted.success) {
      expect(omitted.data.cantidad).toBe(1);
    }
    expect(
      AddToCartInputSchema.safeParse({ product_id: 5, cantidad: 4 }).success,
    ).toBe(true);
  });

  it("AddToCartInputSchema rejects a cantidad below 1", () => {
    expect(
      AddToCartInputSchema.safeParse({ product_id: 5, cantidad: 0 }).success,
    ).toBe(false);
    expect(
      AddToCartInputSchema.safeParse({ product_id: 5, cantidad: -2 }).success,
    ).toBe(false);
  });

  it("RemoveFromCartInputSchema accepts a positive product_id", () => {
    expect(RemoveFromCartInputSchema.safeParse({ product_id: 5 }).success).toBe(true);
  });

  it("RemoveFromCartInputSchema rejects a non-positive product_id", () => {
    expect(RemoveFromCartInputSchema.safeParse({ product_id: 0 }).success).toBe(false);
  });

  it("ClearCartInputSchema accepts an empty object", () => {
    expect(ClearCartInputSchema.safeParse({}).success).toBe(true);
  });

  it("ViewCartInputSchema accepts an empty object", () => {
    expect(ViewCartInputSchema.safeParse({}).success).toBe(true);
  });

  it("CartItemSchema parses a valid cart item (with nullable imagen_url)", () => {
    const result = CartItemSchema.safeParse({
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      cantidad: 2,
      imagen_url: "https://example.com/rtx4060.jpg",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.imagen_url).toBe("https://example.com/rtx4060.jpg");
      expect(result.data.cantidad).toBe(2);
    }
  });

  it("CartItemSchema accepts a null imagen_url (product without image)", () => {
    const result = CartItemSchema.safeParse({
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      cantidad: 1,
      imagen_url: null,
    });
    expect(result.success).toBe(true);
  });

  it("CartItemSchema rejects a missing imagen_url (required field)", () => {
    const result = CartItemSchema.safeParse({
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      cantidad: 1,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "imagen_url")).toBe(true);
    }
  });

  it("CartItemSchema rejects a negative precio", () => {
    const result = CartItemSchema.safeParse({
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: -1,
      cantidad: 1,
      imagen_url: null,
    });
    expect(result.success).toBe(false);
  });

  it("CartItemSchema tolerates a missing cantidad (legacy row → defaults to 1)", () => {
    const result = CartItemSchema.safeParse({
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      imagen_url: null,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.cantidad).toBe(1);
    }
  });

  it("CartItemSchema rejects a cantidad below 1", () => {
    expect(
      CartItemSchema.safeParse({
        product_id: 18,
        nombre: "RTX 4060",
        categoria: "Tarjetas Gráficas",
        precio: 599.99,
        cantidad: 0,
        imagen_url: null,
      }).success,
    ).toBe(false);
  });
});

// ----------------------------------------------------------------------------
// normalizeCart — legacy-cart robustness (missing `cantidad` → safe defaults).
// ----------------------------------------------------------------------------

describe("normalizeCart", () => {
  it("returns [] for a non-array or empty input", () => {
    expect(normalizeCart(undefined)).toEqual([]);
    expect(normalizeCart(null)).toEqual([]);
    expect(normalizeCart({})).toEqual([]);
    expect(normalizeCart("nope")).toEqual([]);
    expect(normalizeCart([])).toEqual([]);
  });

  it("normalizes a legacy row missing cantidad to cantidad: 1", () => {
    const result = normalizeCart([
      {
        product_id: 18,
        nombre: "RTX 4060",
        categoria: "Tarjetas Gráficas",
        precio: 599.99,
        imagen_url: "https://example.com/rtx4060.jpg",
      },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.cantidad).toBe(1);
    expect(result[0]!.precio).toBe(599.99);
    expect(result[0]!.imagen_url).toBe("https://example.com/rtx4060.jpg");
  });

  it("defaults a cantidad of 0 or 'abc' to 1", () => {
    const result = normalizeCart([
      {
        product_id: 1,
        nombre: "A",
        categoria: "C",
        precio: 10,
        cantidad: 0,
        imagen_url: null,
      },
      {
        product_id: 2,
        nombre: "B",
        categoria: "C",
        precio: 20,
        cantidad: "abc",
        imagen_url: null,
      },
    ]);
    expect(result[0]!.cantidad).toBe(1);
    expect(result[1]!.cantidad).toBe(1);
  });

  it("keeps a valid row's cantidad untouched", () => {
    const result = normalizeCart([
      {
        product_id: 18,
        nombre: "RTX 4060",
        categoria: "Tarjetas Gráficas",
        precio: 599.99,
        cantidad: 3,
        imagen_url: null,
      },
    ]);
    expect(result[0]!.cantidad).toBe(3);
  });

  it("falls back to safe defaults for garbage fields", () => {
    const result = normalizeCart([
      {
        product_id: "x",
        nombre: 123,
        categoria: null,
        precio: "abc",
        cantidad: -5,
      },
    ]);
    expect(result[0]!.product_id).toBe(0);
    expect(result[0]!.nombre).toBe("");
    expect(result[0]!.categoria).toBe("");
    expect(result[0]!.precio).toBe(0);
    expect(result[0]!.cantidad).toBe(1);
    expect(result[0]!.imagen_url).toBeNull();
  });
});

describe("normalizeCart — líneas repetidas", () => {
  it("deja una sola línea por producto, con la última cantidad", () => {
    const linea = { product_id: 21, nombre: "RTX 4090", categoria: "GPU", precio: 10, imagen_url: null };
    expect(normalizeCart([{ ...linea, cantidad: 1 }, { ...linea, cantidad: 2 }])).toEqual([{ ...linea, cantidad: 2 }]);
  });
});
