/**
 * Seed-script integration test — Epic 1, TASK-EPIC1-002.
 *
 * Spec coverage: EPIC1-TEST-004 — "the test MUST mock the Supabase client
 * (`vi.mock`) and assert the seed script upserts the expected row count
 * with correct schema against a fixture CSV."
 *
 * Implementation contract:
 *   - The test imports the REAL `seedProducts` from `scripts/seed-products.ts`
 *     (replaces the inline `upsertFromFixture` stub from TASK-EPIC1-006).
 *   - The Supabase client is supplied as a parameter via `SeedOptions.client`
 *     so the test can inject the mock without polluting the script with
 *     `vi.mock` internals. (The script's CLI path still uses
 *     `getServerSupabase()` for production.)
 *   - `normalizePrice` is NOT mocked — we exercise the real algorithm to
 *     prove the script wires it correctly and the format-class outcomes
 *     round-trip end-to-end.
 *
 * Five-row fixture (one per price format class per EPIC1-SEED-002):
 *   1. plain:                "1749.49"   → 1749.49
 *   2. US thousands:         "1,308.84"  → 1308.84
 *   3. EU thousands+decimal: "1.275,13"  → 1275.13
 *   4. ambiguous EU:         "1.599.49"  → 1599.49   (rightmost .49 is decimal)
 *   5. plain integer:        "1270"      → 1270
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProductSchema, type Product } from "@/lib/schemas";

// ---------------------------------------------------------------------------
// Mock the Supabase client surface. The script's CLI path calls
// `getServerSupabase()`; the seed-script API accepts an explicit client via
// `SeedOptions.client` so this test injects the mock directly without
// going through the module mock factory. This keeps the test file focused
// on the seed-script contract, not the Supabase module wiring.
// ---------------------------------------------------------------------------

const mockUpsert = vi.fn().mockResolvedValue({ data: null, error: null });
const mockFrom = vi.fn(() => ({ upsert: mockUpsert }));

const mockClient = {
  from: mockFrom as unknown as (table: string) => {
    upsert: (
      row: Product | Product[],
      opts: { onConflict: string },
    ) => Promise<{ data: unknown; error: null }>;
  },
};

// Import AFTER mocks are wired.
// eslint-disable-next-line import/first
import { seedProducts, type CsvProductRow } from "../../scripts/seed-products";
// eslint-disable-next-line import/first
import { normalizePrice } from "@/lib/price";

// ---------------------------------------------------------------------------
// Fixture — one row per price format class.
// ---------------------------------------------------------------------------

const FIXTURE: readonly CsvProductRow[] = [
  {
    id: "2",
    nombre: "NVIDIA RTX 3060 Ti ASUS",
    categoria: "Tarjetas Gráficas",
    precio: "1749.49", // plain
    stock: "38",
    fecha_ingreso: "2023-03-30",
  },
  {
    id: "3",
    nombre: "Intel Core i7-12700K",
    categoria: "Procesadores",
    precio: "1.275,13", // EU thousands + decimal
    stock: "6",
    fecha_ingreso: "2023-02-18",
  },
  {
    id: "4",
    nombre: "Cooler Master TD500 Mesh",
    categoria: "Gabinetes",
    precio: "1,308.84", // US thousands
    stock: "7",
    fecha_ingreso: "2024-01-01",
  },
  {
    id: "5",
    nombre: "AMD Ryzen 7 5800X",
    categoria: "Procesadores",
    precio: "1.599.49", // ambiguous EU thousands
    stock: "24",
    fecha_ingreso: "2024-01-27",
  },
  {
    id: "6",
    nombre: "WD Black SN850 1TB",
    categoria: "Almacenamiento",
    precio: "1270", // plain integer
    stock: "15",
    fecha_ingreso: "2024-02-10",
  },
];

// ---------------------------------------------------------------------------
// Tests — EPIC1-TEST-004 scenario.
// ---------------------------------------------------------------------------

describe("seedProducts (EPIC1-TEST-004)", () => {
  beforeEach(() => {
    mockUpsert.mockClear();
    mockFrom.mockClear();
  });

  it("calls upsert once per fixture row with a Product-shaped payload", async () => {
    const report = await seedProducts(FIXTURE, { client: mockClient });

    expect(report.rowsIn).toBe(5);
    expect(report.rowsInserted + report.rowsUpdated).toBe(5);
    expect(report.rowsSkipped).toBe(0);
    expect(mockUpsert).toHaveBeenCalled();
    // Batch behavior: 5 rows fit in one batch (5 < batchSize 50).
    // We assert the call carries ALL 5 rows so a future "switch to per-row
    // upsert" breaks the test rather than silently regressing.
    expect(mockUpsert.mock.calls.length).toBe(1);
    const firstCall = mockUpsert.mock.calls[0];
    const payload = firstCall?.[0] as unknown;
    expect(Array.isArray(payload)).toBe(true);
    expect((payload as unknown[]).length).toBe(5);
  });

  it("upserts with onConflict:'id' so re-runs are idempotent (EPIC1-SEED-004)", async () => {
    await seedProducts(FIXTURE, { client: mockClient });

    for (const call of mockUpsert.mock.calls) {
      const opts = call[1] as { onConflict?: string } | undefined;
      expect(opts?.onConflict).toBe("id");
    }
  });

  it("payload matches the Product Zod schema (drift prevention)", async () => {
    await seedProducts(FIXTURE, { client: mockClient });

    // Each upsert receives an array of Product-shaped rows. Validate every
    // payload against the schema so a drift in the script breaks the test.
    let validatedPayloads = 0;
    for (const call of mockUpsert.mock.calls) {
      const payload = call[0] as unknown;
      const products = Array.isArray(payload) ? payload : [payload];
      for (const p of products) {
        const result = ProductSchema.safeParse(p);
        expect(result.success).toBe(true);
        if (result.success) validatedPayloads += 1;
      }
    }
    expect(validatedPayloads).toBe(5);
  });

  it("maps empty fecha_ingreso to null (EPIC1-SEED-003 scenario)", async () => {
    const firstRow = FIXTURE[0];
    if (!firstRow) throw new Error("FIXTURE must have at least one row");
    const rowsWithEmptyDate: CsvProductRow[] = [
      { ...firstRow, fecha_ingreso: "" },
    ];

    await seedProducts(rowsWithEmptyDate, { client: mockClient });

    // Collect all upserted products and find id=2.
    const allProducts: Product[] = [];
    for (const call of mockUpsert.mock.calls) {
      const payload = call[0] as unknown;
      const list = Array.isArray(payload) ? payload : [payload];
      for (const p of list) allProducts.push(p as Product);
    }
    const target = allProducts.find((p) => p.id === 2);
    expect(target).toBeDefined();
    expect(target?.fecha_ingreso).toBeNull();
  });

  it("normalizes every EPIC1-SEED-002 price format class correctly end-to-end", async () => {
    await seedProducts(FIXTURE, { client: mockClient });

    // Collect every upserted product and check the precio matches what
    // `normalizePrice` should produce for the matching CSV cell.
    const expectedById = new Map<number, number>([
      [2, 1749.49],
      [3, 1275.13],
      [4, 1308.84],
      [5, 1599.49],
      [6, 1270],
    ]);

    const upsertedProducts: Product[] = [];
    for (const call of mockUpsert.mock.calls) {
      const payload = call[0] as unknown;
      const list = Array.isArray(payload) ? payload : [payload];
      for (const p of list) upsertedProducts.push(p as Product);
    }

    expect(upsertedProducts).toHaveLength(5);
    for (const product of upsertedProducts) {
      const expected = expectedById.get(product.id);
      expect(expected).toBeDefined();
      expect(product.precio).toBe(expected);
    }
  });

  it("counts skipped rows when validation rejects a row (EPIC1-SEED-004)", async () => {
    // Row 99 has stock = "-5" which ProductSchema (z.number().int().min(0))
    // rejects → counted as skipped, not inserted.
    const invalidRow: CsvProductRow = {
      id: "99",
      nombre: "Broken Row",
      categoria: "Test",
      precio: "100.00",
      stock: "-5",
      fecha_ingreso: "2024-01-01",
    };

    const report = await seedProducts([...FIXTURE, invalidRow], {
      client: mockClient,
    });

    expect(report.rowsIn).toBe(6);
    expect(report.rowsSkipped).toBeGreaterThanOrEqual(1);
    const stockSkip = report.skipReasons.find((s) => s.id === "99");
    expect(stockSkip).toBeDefined();
    expect(stockSkip?.reason).toMatch(/stock|integer|min/i);
  });

  it("preserves accented categoria byte-faithfully (UTF-8 invariant EPIC1-SCHEMA-002)", async () => {
    await seedProducts(FIXTURE, { client: mockClient });

    const upsertedProducts: Product[] = [];
    for (const call of mockUpsert.mock.calls) {
      const payload = call[0] as unknown;
      const list = Array.isArray(payload) ? payload : [payload];
      for (const p of list) upsertedProducts.push(p as Product);
    }
    const target = upsertedProducts.find((p) => p.id === 2);
    expect(target?.categoria).toBe("Tarjetas Gráficas");
  });

  it("exposes the REAL normalizePrice for the 5 format classes (sanity)", () => {
    // Pure smoke assertion: the seed script wires the REAL `normalizePrice`
    // (not a mock), and the real function correctly handles every class.
    expect(normalizePrice("1749.49")).toBe(1749.49);
    expect(normalizePrice("1,308.84")).toBe(1308.84);
    expect(normalizePrice("1.275,13")).toBe(1275.13);
    expect(normalizePrice("1.599.49")).toBe(1599.49);
    expect(normalizePrice("1270")).toBe(1270);
  });
});
