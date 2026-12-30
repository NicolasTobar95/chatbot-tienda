/**
 * Unit tests for `GET /api/products` — re-hydrate product recommendation
 * cards from persisted-history `[PROD:<id>]` markers.
 *
 * Strategy: mock `@/lib/supabase.getServerSupabase` and
 * `@/lib/products.compareProducts` so the route's DB boundary is faked. The
 * route module is imported dynamically after the mocks settle (vitest hoists
 * `vi.mock`).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { APIRoute } from "astro";

let mockCompareProducts: ReturnType<typeof vi.fn>;
let mockGetServerSupabase: ReturnType<typeof vi.fn>;

vi.mock("@/lib/supabase", () => ({
  getServerSupabase: () => mockGetServerSupabase(),
}));

vi.mock("@/lib/products", () => ({
  compareProducts: (...args: unknown[]) => mockCompareProducts(...args),
}));

function createContext(url: string): any {
  return { url: new URL(url) };
}

describe("GET /api/products", () => {
  let routeModule: { GET: APIRoute };

  beforeEach(async () => {
    mockCompareProducts = vi.fn();
    mockGetServerSupabase = vi.fn(() => ({}));
    routeModule = await import("@/pages/api/products");
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns mapped products for the given ids", async () => {
    const product = {
      id: 1,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      stock: 10,
      fecha_ingreso: "2025-08-15",
    };
    mockCompareProducts.mockResolvedValue([product]);

    const res = await routeModule.GET(
      createContext("http://localhost/api/products?ids=1,2"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body.products).toEqual([product]);
    expect(mockCompareProducts).toHaveBeenCalledWith(expect.anything(), {
      product_ids: [1, 2],
    });
  });

  it("returns { products: [] } when ids is empty", async () => {
    const res = await routeModule.GET(
      createContext("http://localhost/api/products?ids="),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).products).toEqual([]);
    expect(mockCompareProducts).not.toHaveBeenCalled();
  });

  it("returns { products: [] } when no ids param is present", async () => {
    const res = await routeModule.GET(
      createContext("http://localhost/api/products"),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).products).toEqual([]);
    expect(mockCompareProducts).not.toHaveBeenCalled();
  });

  it("returns { products: [] } when too many ids are requested", async () => {
    const many = Array.from({ length: 51 }, (_, i) => i + 1).join(",");
    const res = await routeModule.GET(
      createContext(`http://localhost/api/products?ids=${many}`),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).products).toEqual([]);
    expect(mockCompareProducts).not.toHaveBeenCalled();
  });
});