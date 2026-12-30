/**
 * Unit tests for `src/lib/products.ts` — `searchProducts`.
 *
 * Spec coverage:
 *   - EPIC4-TOOL-001 — `BuscarProductosInputSchema` + `BuscarProductosOutputSchema`
 *     validate query + optional filters; output caps at 5.
 *   - EPIC4-TOOL-002 — `searchProducts(supabase, input)` query composer:
 *     accent-insensitive name match + categoria ilike + optional filters,
 *     returns `[]` on no-match, defensively parses before any DB call.
 *   - EPIC4-TOOL-003 — derived `shortDescription = "${categoria} · SKU ${id}"`.
 *   - EPIC4-TOOL-004 — pure / no I/O outside the query (deterministic).
 *   - EPIC4-TOOL-005 — server-only guard rejects browser-bundle import.
 *
 * Strategy: pure unit tests with a Supabase mock that records the RPC call
 * so we can assert the function name and parameters exactly. The mock
 * resolves with a configurable row set.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BuscarProductosInputSchema,
  BuscarProductosOutputSchema,
  ProductSchema,
  StockRowSchema,
  type Product,
  type StockRow,
} from "@/lib/schemas";
import {
  searchProducts,
  getProduct,
  checkStock,
  compareProducts,
  MAX_RESULTS,
} from "@/lib/products";

// ----------------------------------------------------------------------------
// Supabase mock for the Phase 3 product RPCs (get_product / check_stock /
// compare_products) — records the function name + args like the search mock.
// ----------------------------------------------------------------------------

function makeProductRpcMock(rows: unknown = [], error: unknown = null): {
  client: { rpc: ReturnType<typeof vi.fn> };
  rpcCalls: Array<{ function: string; args: Record<string, unknown> }>;
} {
  const rpcCalls: Array<{ function: string; args: Record<string, unknown> }> = [];
  const rpc = vi.fn(async (functionName: string, args: Record<string, unknown>) => {
    rpcCalls.push({ function: functionName, args });
    return Promise.resolve({ data: rows, error });
  });
  return { client: { rpc }, rpcCalls };
}

// A valid StockRow fixture for check_stock tests.
const STOCK_ROW: StockRow = {
  id: 5,
  nombre: "Tarjeta Gráfica RTX 4060",
  categoria: "Tarjetas Gráficas",
  stock: 12,
};

// ----------------------------------------------------------------------------
// Supabase mock for RPC-based search — records the function name and args
// ----------------------------------------------------------------------------

interface RpcCall {
  function: string;
  args: Record<string, unknown>;
}

function makeSupabaseMock(rows: Product[] = []): {
  client: { rpc: ReturnType<typeof vi.fn> };
  rpcCalls: RpcCall[];
} {
  const rpcCalls: RpcCall[] = [];

  const rpc = vi.fn(async (functionName: string, args: Record<string, unknown>) => {
    rpcCalls.push({ function: functionName, args });
    return Promise.resolve({ data: rows, error: null });
  });

  const client = { rpc };
  return { client, rpcCalls };
}

// Supabase mock that returns a configurable response PER RPC invocation, so
// tests can simulate a 0-row first call followed by a fallback call.
function makeSequencedSupabaseMock(
  responses: Array<{ data?: unknown[] | null; error?: unknown | null }>,
): {
  client: { rpc: ReturnType<typeof vi.fn> };
  rpcCalls: RpcCall[];
} {
  const rpcCalls: RpcCall[] = [];
  let callIndex = 0;

  const rpc = vi.fn(async (functionName: string, args: Record<string, unknown>) => {
    rpcCalls.push({ function: functionName, args });
    const response = responses[callIndex] ?? { data: [], error: null };
    callIndex += 1;
    return Promise.resolve(response);
  });

  const client = { rpc };
  return { client, rpcCalls };
}

// Sample fixtures — minimal valid Product rows for derived-description tests.
const ROW_GPU: Product = {
  id: 5,
  nombre: "Tarjeta Gráfica RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 12,
  fecha_ingreso: "2025-08-15",
  created_at: "2025-08-15T12:00:00.000Z",
  updated_at: "2025-08-15T12:00:00.000Z",
};

const ROW_SSD: Product = {
  id: 11,
  nombre: "SSD NVMe 1TB",
  categoria: "Almacenamiento",
  precio: 89.5,
  stock: 30,
  fecha_ingreso: "2025-01-10",
  created_at: "2025-01-10T08:00:00.000Z",
  updated_at: "2025-01-10T08:00:00.000Z",
};

const ROW_RAM: Product = {
  id: 21,
  nombre: "Kingston Fury Beast 16GB DDR4 3200MHz",
  categoria: "Memorias RAM",
  precio: 79.99,
  stock: 25,
  fecha_ingreso: "2025-03-01",
  created_at: "2025-03-01T09:00:00.000Z",
  updated_at: "2025-03-01T09:00:00.000Z",
};

// =============================================================================
// EPIC4-TOOL-001 — Input / Output Zod schemas
// =============================================================================

describe("BuscarProductosInputSchema (EPIC4-TOOL-001)", () => {
  it("accepts a minimal { query } payload (happy path)", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "rtx" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.query).toBe("rtx");
      expect(result.data.categoria).toBeUndefined();
      expect(result.data.precio_max).toBeUndefined();
      expect(result.data.stock_min).toBeUndefined();
    }
  });

  it("accepts all optional filters together", () => {
    const result = BuscarProductosInputSchema.safeParse({
      query: "ssd",
      categoria: "Almacenamiento",
      precio_max: 500,
      stock_min: 10,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.categoria).toBe("Almacenamiento");
      expect(result.data.precio_max).toBe(500);
      expect(result.data.stock_min).toBe(10);
    }
  });

  it("rejects an empty query (ZodError on path ['query'])", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "query")).toBe(true);
    }
  });

  it("rejects missing query (ZodError on path ['query'])", () => {
    const result = BuscarProductosInputSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "query")).toBe(true);
    }
  });

  it("rejects a non-positive precio_max (DB enforces positive precio)", () => {
    expect(
      BuscarProductosInputSchema.safeParse({ query: "x", precio_max: 0 }).success
    ).toBe(false);
    expect(
      BuscarProductosInputSchema.safeParse({ query: "x", precio_max: -5 }).success
    ).toBe(false);
  });

  it("rejects a negative stock_min (DB CHECK stock >= 0)", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "x", stock_min: -1 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path[0] === "stock_min")).toBe(true);
    }
  });

  it("rejects a fractional stock_min (must be int)", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "x", stock_min: 1.5 });
    expect(result.success).toBe(false);
  });

  it("accepts a limit within 1..5 (inclusive)", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 1 }).success).toBe(true);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 3 }).success).toBe(true);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 5 }).success).toBe(true);
  });

  it("treats limit as optional (omitted is allowed)", () => {
    const result = BuscarProductosInputSchema.safeParse({ query: "x" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.limit).toBeUndefined();
    }
  });

  it("rejects limit out of range (0, 6) and negative", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 0 }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 6 }).success).toBe(false);
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: -1 }).success).toBe(false);
  });

  it("rejects a fractional limit (must be int)", () => {
    expect(BuscarProductosInputSchema.safeParse({ query: "x", limit: 2.5 }).success).toBe(false);
  });
});

describe("BuscarProductosOutputSchema (EPIC4-TOOL-001 / EPIC4-TOOL-002)", () => {
  it("accepts a single-row array", () => {
    const result = BuscarProductosOutputSchema.safeParse([ROW_GPU]);
    expect(result.success).toBe(true);
  });

  it("accepts a 5-row array (boundary)", () => {
    const result = BuscarProductosOutputSchema.safeParse([
      ROW_GPU,
      ROW_SSD,
      ROW_GPU,
      ROW_SSD,
      ROW_GPU,
    ]);
    expect(result.success).toBe(true);
  });

  it("accepts a 6-row array (cap is SQL-enforced via .limit(5), not schema)", () => {
    // The orchestrator's spec defines the output schema as a plain
    // `z.array(ProductSchema)` — the hard cap of 5 is enforced by the
    // Supabase `.limit(5)` call in `searchProducts`, not by the schema.
    // The schema's role here is to validate the SHAPE of each row, not
    // to second-guess the SQL-side cap. Verify the schema accepts more
    // rows so callers can round-trip the canonical `Product[]` form.
    const result = BuscarProductosOutputSchema.safeParse([
      ROW_GPU,
      ROW_SSD,
      ROW_GPU,
      ROW_SSD,
      ROW_GPU,
      ROW_SSD,
    ]);
    expect(result.success).toBe(true);
  });

  it("rejects an invalid Product row (drift prevention)", () => {
    const result = BuscarProductosOutputSchema.safeParse([
      { ...ROW_GPU, precio: -1 },
    ]);
    expect(result.success).toBe(false);
  });

  it("round-trips a ProductSchema-shaped row byte-faithfully", () => {
    // Guard against silent field dropping between production and schema.
    const result = BuscarProductosOutputSchema.safeParse([ROW_GPU]);
    if (!result.success) throw new Error("expected parse success");
    expect(ProductSchema.safeParse(result.data[0]).success).toBe(true);
  });
});

// =============================================================================
// EPIC4-TOOL-002 — searchProducts query composer
// =============================================================================

describe("searchProducts — query composition (EPIC4-TOOL-002)", () => {
  it("calls the search_products RPC function with the query", async () => {
    // Use a query that doesn't trigger auto-category detection
    const { client, rpcCalls } = makeSupabaseMock([]);
    await searchProducts(client as never, { query: "xyz123" });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("search_products");
    expect(rpcCalls[0]!.args.search_query).toBe("xyz123");
    expect(rpcCalls[0]!.args.search_categoria).toBeNull();
    expect(rpcCalls[0]!.args.max_price).toBeNull();
    expect(rpcCalls[0]!.args.min_stock).toBeNull();
    expect(rpcCalls[0]!.args.sort_by).toBeNull();
  });

  it("passes explicit categoria filter to the RPC function (overrides auto-detect)", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ROW_GPU]);
    await searchProducts(client as never, {
      query: "rtx",
      categoria: "Procesadores", // Explicit categoria should be respected
    });

    // A row is returned on the first call, so no category fallback fires.
    expect(rpcCalls).toHaveLength(1);
    // Explicit categoria takes precedence over auto-detect
    expect(rpcCalls[0]!.args.search_categoria).toBe("Procesadores");
  });

  it("omits the categoria filter when neither explicit nor auto-detected", async () => {
    // Use a query with no category alias
    const { client, rpcCalls } = makeSupabaseMock([]);
    await searchProducts(client as never, { query: "xyz123" });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_categoria).toBeNull();
  });

  it("passes precio_max filter to the RPC function", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    // Use query without alias to avoid auto-expansion
    await searchProducts(client as never, { query: "xyz123", precio_max: 500 });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.max_price).toBe(500);
  });

  it("passes stock_min filter to the RPC function", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    // Use query without alias to avoid auto-expansion
    await searchProducts(client as never, { query: "xyz123", stock_min: 10 });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.min_stock).toBe(10);
  });

  it("passes sort: price_asc to the RPC as sort_by", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    await searchProducts(client as never, { query: "xyz123", sort: "price_asc" });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.sort_by).toBe("price_asc");
  });

  it("passes sort: price_desc to the RPC as sort_by", async () => {
    const { client, rpcCalls } = makeSupabaseMock([]);
    await searchProducts(client as never, { query: "xyz123", sort: "price_desc" });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.sort_by).toBe("price_desc");
  });

  it("does not slice results based on sort (SQL handles ordering)", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, {
      query: "xyz123",
      sort: "price_asc",
    });

    // sort is forwarded to the RPC; the TS layer returns whatever rows the
    // RPC gave (ordering is the database's job, not a TS-side sort/slice).
    expect(rpcCalls[0]!.args.sort_by).toBe("price_asc");
    expect(result).toHaveLength(2);
  });

  it("returns the rows provided by the RPC function", async () => {
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "xyz123" });
    expect(result).toHaveLength(2);
  });

  it("auto-detects category from query aliases (search-terms dictionary)", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ROW_GPU]);
    // "rtx" should auto-detect as Tarjetas Gráficas
    await searchProducts(client as never, { query: "rtx" });

    // A row is returned on the first call, so no category fallback fires.
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_query).toBe("rtx");
    expect(rpcCalls[0]!.args.search_categoria).toBe("Tarjetas Gráficas");
  });

  it("auto-expands generic query terms to specific search terms", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ROW_SSD]);
    // "ssd" should expand to "NVMe" and detect Almacenamiento category
    await searchProducts(client as never, { query: "ssd" });

    // A row is returned on the first call, so no category fallback fires.
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_query).toBe("NVMe");
    expect(rpcCalls[0]!.args.search_categoria).toBe("Almacenamiento");
  });

  it("explicit categoria overrides auto-detection", async () => {
    const { client, rpcCalls } = makeSupabaseMock([ROW_GPU]);
    // Even though "rtx" would auto-detect as Tarjetas Gráficas,
    // explicit categoria should win
    await searchProducts(client as never, {
      query: "rtx",
      categoria: "Procesadores",
    });

    // A row is returned on the first call, so no category fallback fires.
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_categoria).toBe("Procesadores");
  });

  it("returns [] on empty result set (EPIC4-TOOL-002 zero-match)", async () => {
    const { client } = makeSupabaseMock([]);
    const result = await searchProducts(client as never, { query: "xyz123nothing" });
    expect(result).toEqual([]);
  });

  it("exposes MAX_RESULTS === 5 (cap documented in TS; enforced by SQL LIMIT 5)", () => {
    // The real row cap lives in the `public.search_products` SQL function
    // (migration 0019 sets `LIMIT 5`). MAX_RESULTS is the TS-side mirror used
    // for sanity assertions. Phase 0 changed it from 5 -> 3; this change
    // returns it to 5 (migration 0019).
    expect(MAX_RESULTS).toBe(5);
  });

  it("returns at most the rows the RPC gave (cap lives in SQL, not TS)", async () => {
    // The orchestrator cap is SQL-enforced (`LIMIT 5`); this test documents
    // that searchProducts never ADDS rows beyond what the RPC returned.
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "xyz123" });
    expect(result.length).toBeLessThanOrEqual(2);
  });

  it("drops out-of-stock rows as defense-in-depth (stock <= 0)", async () => {
    const OOS_ROW: Product = { ...ROW_GPU, id: 99, stock: 0 };
    const { client } = makeSupabaseMock([OOS_ROW, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "xyz123" });
    expect(result).toHaveLength(1);
    expect(result[0]!.stock).toBeGreaterThan(0);
  });

  it("returns [] (NOT throw) when RPC resolves with data: null", async () => {
    // Defensive: some PostgREST error shapes come back with data: null but
    // error: null too. searchProducts must normalize to an empty array either way.
    const { client, rpcCalls } = makeSupabaseMock([]);
    rpcCalls.length = 0; // Clear the mock
    // Override the mock to return null data
    (client.rpc as any).mockImplementationOnce(async () =>
      Promise.resolve({ data: null, error: null })
    );
    const result = await searchProducts(client as never, { query: "rtx" });
    expect(result).toEqual([]);
  });

  it("throws a ZodError before touching the DB when input is invalid", async () => {
    // Two layered checks: (1) it throws ZodError, (2) zero DB calls happened.
    const { client, rpcCalls } = makeSupabaseMock([]);
    const invalid = {
      query: "",
      precio_max: -5,
    } as unknown as Parameters<typeof searchProducts>[1];

    await expect(searchProducts(client as never, invalid)).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});

// =============================================================================
// EPIC4-TOOL-003 — derived shortDescription
// =============================================================================

describe("searchProducts — derived shortDescription (EPIC4-TOOL-003)", () => {
  it("appends shortDescription = `${categoria} · SKU ${id}` to each row", async () => {
    const { client } = makeSupabaseMock([ROW_GPU]);
    const [product] = await searchProducts(client as never, { query: "rtx" });

    expect(product).toBeDefined();
    expect(product!.shortDescription).toBe("Tarjetas Gráficas · SKU 5");
  });

  it("preserves the original Product fields byte-faithfully alongside shortDescription", async () => {
    const { client } = makeSupabaseMock([ROW_GPU]);
    const [product] = await searchProducts(client as never, { query: "rtx" });

    expect(product).toMatchObject({
      id: ROW_GPU.id,
      nombre: ROW_GPU.nombre,
      categoria: ROW_GPU.categoria,
      precio: ROW_GPU.precio,
      stock: ROW_GPU.stock,
      fecha_ingreso: ROW_GPU.fecha_ingreso,
    });
  });

  it("derives a shortDescription per row when multiple are returned", async () => {
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "test" });

    expect(result[0]!.shortDescription).toBe("Tarjetas Gráficas · SKU 5");
    expect(result[1]!.shortDescription).toBe("Almacenamiento · SKU 11");
  });
});

// =============================================================================
// Bug 2 — TS-side defense-in-depth category filter
// =============================================================================

describe("searchProducts — category filter (Bug 2)", () => {
  it("drops a returned row whose categoria is unrelated to the resolved category", async () => {
    // "tarjeta" resolves to Tarjetas Gráficas; the mock returns an unrelated
    // SSD (Almacenamiento) alongside a GPU. The SSD must be dropped.
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "tarjeta" });
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(ROW_GPU.id);
    expect(result[0]!.categoria).toBe("Tarjetas Gráficas");
  });

  it("keeps rows when the resolved category matches the product categoria (accent-insensitive)", async () => {
    const { client } = makeSupabaseMock([ROW_GPU]);
    const result = await searchProducts(client as never, { query: "tarjeta" });
    expect(result).toHaveLength(1);
    expect(result[0]!.categoria).toBe("Tarjetas Gráficas");
  });

  it("does NOT filter when no categoria was resolved (null/undefined)", async () => {
    // "xyz123" has no category alias, so normalized.categoria is undefined —
    // the filter must be skipped and both rows returned.
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "xyz123" });
    expect(result).toHaveLength(2);
  });

  it("filters by the Refrigeración category via the new aliases", async () => {
    const FAN_ROW: Product = {
      ...ROW_GPU,
      id: 77,
      nombre: "Ventilador RGB 120mm",
      categoria: "Refrigeración",
    };
    const { client } = makeSupabaseMock([FAN_ROW, ROW_SSD]);
    const result = await searchProducts(client as never, { query: "ventilador" });
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(77);
    expect(result[0]!.categoria).toBe("Refrigeración");
  });
});

// =============================================================================
// Category-only fallback — 0 rows on a category-resolved query
// =============================================================================

describe("searchProducts — category-only fallback", () => {
  it("issues a second RPC with search_query null when first returns 0 rows and a categoria is resolved, using its rows", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null }, // first call: text-match fails, 0 rows
      { data: [ROW_RAM], error: null }, // fallback: category browse returns the RAM
    ]);
    const result = await searchProducts(client as never, { query: "ram" });

    expect(rpcCalls).toHaveLength(2);
    // First call keeps the expanded query + resolved categoria.
    expect(rpcCalls[0]!.function).toBe("search_products");
    expect(rpcCalls[0]!.args.search_query).toBe("Memorias RAM");
    expect(rpcCalls[0]!.args.search_categoria).toBe("Memorias RAM");
    // Fallback nulls out the query but keeps the categoria (and price/stock).
    expect(rpcCalls[1]!.function).toBe("search_products");
    expect(rpcCalls[1]!.args.search_query).toBeNull();
    expect(rpcCalls[1]!.args.search_categoria).toBe("Memorias RAM");
    expect(rpcCalls[1]!.args.max_price).toBeNull();
    expect(rpcCalls[1]!.args.min_stock).toBeNull();
    expect(rpcCalls[1]!.args.sort_by).toBeNull();
    // The returned products come from the fallback call.
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(ROW_RAM.id);
    expect(result[0]!.shortDescription).toBe("Memorias RAM · SKU 21");
  });

  it("propagates precio_max and stock_min to the fallback RPC", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
      { data: [ROW_RAM], error: null },
    ]);
    await searchProducts(client as never, {
      query: "ram",
      precio_max: 600,
      stock_min: 5,
    });

    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]!.args.max_price).toBe(600);
    expect(rpcCalls[1]!.args.min_stock).toBe(5);
  });

  it("propagates sort to the fallback RPC as sort_by", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
      { data: [ROW_RAM], error: null },
    ]);
    const result = await searchProducts(client as never, {
      query: "ram",
      sort: "price_asc",
    });

    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[0]!.args.sort_by).toBe("price_asc");
    expect(rpcCalls[1]!.args.sort_by).toBe("price_asc");
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(ROW_RAM.id);
  });

  it("does NOT fall back when the first RPC returns rows (single call)", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [ROW_GPU], error: null },
    ]);
    await searchProducts(client as never, { query: "tarjeta" });

    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_query).toBe("RTX");
  });

  it("does NOT fall back when no categoria is resolved (plain text search)", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
    ]);
    const result = await searchProducts(client as never, { query: "xyz123" });

    // "xyz123" has no category alias → no fallback, empty result.
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args.search_categoria).toBeNull();
    expect(result).toEqual([]);
  });

  it("falls back even when the explicit categoria differs from the query text", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
      { data: [ROW_SSD], error: null },
    ]);
    const result = await searchProducts(client as never, {
      query: "xyz123",
      categoria: "Almacenamiento",
    });

    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]!.args.search_query).toBeNull();
    expect(rpcCalls[1]!.args.search_categoria).toBe("Almacenamiento");
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(ROW_SSD.id);
  });

  it("falls back to an empty array when the fallback RPC also returns 0 rows", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
      { data: [], error: null },
    ]);
    const result = await searchProducts(client as never, { query: "ram" });

    expect(rpcCalls).toHaveLength(2);
    expect(result).toEqual([]);
  });

  it("does NOT fall back when the fallback RPC errors (keeps the original 0-row result)", async () => {
    const { client, rpcCalls } = makeSequencedSupabaseMock([
      { data: [], error: null },
      { data: null, error: { message: "boom" } },
    ]);
    const result = await searchProducts(client as never, { query: "ram" });

    expect(rpcCalls).toHaveLength(2);
    // Fallback error is logged, not thrown; original empty result returned.
    expect(result).toEqual([]);
  });
});

// =============================================================================
// searchProducts — variable result count via `limit` (1..5)
// =============================================================================

describe("searchProducts — limit (variable result count)", () => {
  const THREE_ROWS = [ROW_GPU, ROW_SSD, ROW_RAM];

  it("slices results to the requested limit", async () => {
    const { client } = makeSupabaseMock(THREE_ROWS);
    const result = await searchProducts(client as never, {
      query: "xyz123",
      limit: 2,
    });
    expect(result).toHaveLength(2);
    expect(result[0]!.id).toBe(ROW_GPU.id);
    expect(result[1]!.id).toBe(ROW_SSD.id);
  });

  it("returns a single row when limit is 1", async () => {
    const { client } = makeSupabaseMock(THREE_ROWS);
    const result = await searchProducts(client as never, {
      query: "xyz123",
      limit: 1,
    });
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(ROW_GPU.id);
  });

  it("returns all rows when limit is omitted (keeps current max-5 behavior)", async () => {
    const { client } = makeSupabaseMock(THREE_ROWS);
    const result = await searchProducts(client as never, { query: "xyz123" });
    expect(result).toHaveLength(3);
  });

  it("returns as many as available when limit exceeds the row count", async () => {
    const { client } = makeSupabaseMock(THREE_ROWS);
    const result = await searchProducts(client as never, {
      query: "xyz123",
      limit: 5,
    });
    expect(result).toHaveLength(3);
  });

  it("slices AFTER guardrails and category filtering", async () => {
    // "tarjeta" resolves to Tarjetas Gráficas; the SSD must be dropped by the
    // category filter, leaving one GPU. limit 5 must not resurrect the SSD.
    const { client } = makeSupabaseMock(THREE_ROWS);
    const result = await searchProducts(client as never, {
      query: "tarjeta",
      limit: 5,
    });
    expect(result).toHaveLength(1);
    expect(result[0]!.categoria).toBe("Tarjetas Gráficas");
  });
});

// =============================================================================
// EPIC4-TOOL-004 — pure / no I/O outside the query (deterministic)
// =============================================================================

describe("searchProducts — determinism (EPIC4-TOOL-004)", () => {
  it("returns deeply equal arrays on repeat calls with the same input", async () => {
    const { client } = makeSupabaseMock([ROW_GPU, ROW_SSD]);
    const input = { query: "test" };
    const a = await searchProducts(client as never, input);
    const b = await searchProducts(client as never, input);
    expect(a).toEqual(b);
  });
});

// =============================================================================
// EPIC4-TOOL-005 — server-only guard
// =============================================================================

describe("products.ts — server-only guard (EPIC4-TOOL-005)", () => {
  const ORIGINAL_WINDOW = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (ORIGINAL_WINDOW === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = ORIGINAL_WINDOW;
    }
  });

  it("module file imports cleanly under the node test environment", async () => {
    // Sanity check: in the node env the module loads without throwing
    // (proves the guard does NOT fire server-side).
    const mod = await import("@/lib/products");
    expect(typeof mod.searchProducts).toBe("function");
  });

  it("throws a descriptive error when imported in a browser-like env", async () => {
    // Simulate a browser bundle by setting `window` BEFORE re-importing the
    // module. We use a per-test dynamic import so the module-level guard
    // actually executes against the patched global.
    (globalThis as { window?: unknown }).window = {};
    vi.resetModules();
    await expect(import("@/lib/products")).rejects.toThrow(
      /must NEVER be imported from a browser-reachable module/i
    );
    vi.resetModules();
  });
});

// =============================================================================
// Smoke / safety — module exports the typed surface
// =============================================================================

describe("products.ts — exports", () => {
  it("exports searchProducts as a function", () => {
    expect(typeof searchProducts).toBe("function");
  });
});

// =============================================================================
// Phase 3 — get_product / check_stock / compare_products executors
// =============================================================================

describe("getProduct (Phase 3)", () => {
  it("calls the get_product RPC with p_product_id and returns the row", async () => {
    const { client, rpcCalls } = makeProductRpcMock([ROW_GPU]);
    const result = await getProduct(client as never, { product_id: 5 });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("get_product");
    expect(rpcCalls[0]!.args.p_product_id).toBe(5);
    expect(result).not.toBeNull();
    expect(result!.id).toBe(5);
  });

  it("returns null when no row matches (no throw)", async () => {
    const { client } = makeProductRpcMock([]);
    const result = await getProduct(client as never, { product_id: 999 });
    expect(result).toBeNull();
  });

  it("rejects an invalid (non-positive) product_id via Zod", async () => {
    const { client, rpcCalls } = makeProductRpcMock([]);
    await expect(
      getProduct(client as never, { product_id: 0 } as never),
    ).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("checkStock (Phase 3)", () => {
  it("calls check_stock by id and validates the StockRow output", async () => {
    const { client, rpcCalls } = makeProductRpcMock([STOCK_ROW]);
    const result = await checkStock(client as never, { product_id: 5 });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("check_stock");
    expect(rpcCalls[0]!.args.p_product_id).toBe(5);
    expect(StockRowSchema.safeParse(result[0]!).success).toBe(true);
    expect(result[0]!.stock).toBe(12);
  });

  it("calls check_stock by name when no id supplied", async () => {
    const { client, rpcCalls } = makeProductRpcMock([STOCK_ROW]);
    await checkStock(client as never, { name: "RTX" });
    expect(rpcCalls[0]!.args.p_name).toBe("RTX");
    expect(rpcCalls[0]!.args.p_product_id).toBeNull();
  });

  it("returns [] (NOT throw) when neither id nor name is supplied", async () => {
    const { client, rpcCalls } = makeProductRpcMock([STOCK_ROW]);
    const result = await checkStock(client as never, {});
    expect(rpcCalls).toHaveLength(0);
    expect(result).toEqual([]);
  });

  it("returns [] on empty result set", async () => {
    const { client } = makeProductRpcMock([]);
    const result = await checkStock(client as never, { product_id: 1 });
    expect(result).toEqual([]);
  });
});

describe("compareProducts (Phase 3)", () => {
  it("calls compare_products with the id array and returns Product rows", async () => {
    const { client, rpcCalls } = makeProductRpcMock([ROW_GPU, ROW_SSD]);
    const result = await compareProducts(client as never, { product_ids: [5, 11] });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.function).toBe("compare_products");
    expect(rpcCalls[0]!.args.p_ids).toEqual([5, 11]);
    expect(result).toHaveLength(2);
    expect(ProductSchema.safeParse(result[0]!).success).toBe(true);
  });

  it("returns [] on empty result set", async () => {
    const { client } = makeProductRpcMock([]);
    const result = await compareProducts(client as never, { product_ids: [1] });
    expect(result).toEqual([]);
  });

  it("rejects an empty id list via Zod (min(1))", async () => {
    const { client, rpcCalls } = makeProductRpcMock([]);
    await expect(
      compareProducts(client as never, { product_ids: [] } as never),
    ).rejects.toThrow();
    expect(rpcCalls).toHaveLength(0);
  });
});
