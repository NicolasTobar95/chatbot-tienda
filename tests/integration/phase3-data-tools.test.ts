/**
 * Integration tests for the Phase 3 data-tool migration (0011_phase3_data_tools).
 *
 * Strategy (mirrors tests/integration/chat-messages.test.ts):
 *   1. Migration content assertions — read the SQL from disk and assert it
 *      declares every Phase 3 function, scopes EXECUTE to `service_role`
 *      only (REVOKED FROM PUBLIC so order/customer data is not publicly
 *      callable), and uses idempotent CREATE OR REPLACE.
 *   2. Cotización — se prueba con la base de la demo, que aplica las mismas
 *      reglas que la función SQL vigente (ver QUOTE_MIGRATION).
 */

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { crearBaseDemo } from "@/demo/base";
import { CATALOGO } from "@/demo/catalogo";
import { calculateQuote } from "@/lib/quoting";

const MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/0011_phase3_data_tools.sql",
);

const QUOTE_MIGRATION =
  "supabase/migrations/20261230000000_quote_iva_chile_and_customer_history.sql";

function loadMigrationSql(): string {
  if (!existsSync(MIGRATION_PATH)) {
    throw new Error(
      `Migration file not found at ${MIGRATION_PATH}. Expected Phase 3 to create it.`,
    );
  }
  return readFileSync(MIGRATION_PATH, "utf8");
}

describe("Phase 3 migration — content assertions", () => {
  it("migration file exists", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it("creates all 8 Phase 3 functions", () => {
    const sql = loadMigrationSql();
    for (const fn of [
      "public.get_product",
      "public.check_stock",
      "public.compare_products",
      "public.get_order_status",
      "public.get_order_details",
      "public.search_store_policies",
      "public.get_customer_context",
      "public.calculate_quote",
    ]) {
      expect(sql).toMatch(
        new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${fn.replace(".", "\\.")}\\s*\\(`, "i"),
      );
    }
  });

  it("uses CREATE OR REPLACE FUNCTION (idempotent)", () => {
    const sql = loadMigrationSql();
    expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.(get_product|calculate_quote)/i);
  });

  it("grants EXECUTE to service_role for every function", () => {
    const sql = loadMigrationSql();
    const grants = sql.match(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.\w+\s*\([^)]*\)\s+TO\s+service_role/gi) || [];
    expect(grants).toHaveLength(8);
  });

  it("revokes EXECUTE FROM PUBLIC for every function (no public exposure)", () => {
    const sql = loadMigrationSql();
    const revokes = sql.match(/REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.\w+\s*\([^)]*\)\s+FROM\s+PUBLIC/gi) || [];
    expect(revokes).toHaveLength(8);
  });

  it("never grants EXECUTE to anon or authenticated (customer data is private)", () => {
    const sql = loadMigrationSql();
    expect(sql).not.toMatch(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.(get_order_status|get_order_details|get_customer_context)\s*\([^)]*\)\s+TO\s+(anon|authenticated)/i);
  });

  it("notes the missing order_items / profiles tables in comments", () => {
    const sql = loadMigrationSql();
    // Documented rationale so future maintainers know the schema reality.
    expect(sql).toMatch(/NO separate order_items table/i);
    expect(sql).toMatch(/NO profiles\/customers table/i);
  });

});

describe("Migración de cotización e historial — contenido", () => {
  const sql = readFileSync(resolve(process.cwd(), QUOTE_MIGRATION), "utf8");

  it("calculate_quote usa IVA de 19 % incluido y envío de 4.990, gratis desde 100.000", () => {
    expect(sql).toMatch(/productos \/ 1\.19/);
    expect(sql).toMatch(/productos >= 100000 THEN 0 ELSE 4990/);
    expect(sql).not.toMatch(/0\.21/);
  });

  it("la política de envíos dice los mismos montos que la cotización", () => {
    expect(sql).toMatch(/'gratis_monto', 100000, 'costo_plano', 4990/);
  });

  it("get_customer_context busca los pedidos por el dispositivo", () => {
    expect(sql).toMatch(/s\.device_id = p_device_id/);
    expect(sql).not.toMatch(/o\.session_id = p_device_id/);
  });

  it("solo service_role puede ejecutar las dos funciones", () => {
    expect(sql.match(/REVOKE EXECUTE ON FUNCTION .* FROM PUBLIC/g)).toHaveLength(2);
    expect(sql.match(/GRANT EXECUTE ON FUNCTION .* TO service_role/g)).toHaveLength(2);
    expect(sql).not.toMatch(/TO (anon|authenticated)/);
  });
});

describe("calculate_quote — reglas de precio", () => {
  const base = crearBaseDemo();
  const barato = [...CATALOGO].sort((a, b) => a.precio - b.precio)[0]!;
  const caro = [...CATALOGO].sort((a, b) => b.precio - a.precio)[0]!;

  it("el IVA de 19 % ya está incluido en el precio y se cobra el envío", async () => {
    expect(barato.precio).toBeLessThan(100000);
    const q = await calculateQuote(base, { items: [{ product_id: barato.id, qty: 1 }] });
    expect(q.subtotal).toBe(Math.round(barato.precio / 1.19));
    expect(q.subtotal + q.tax).toBe(barato.precio);
    expect(q.shipping).toBe(4990);
    expect(q.total).toBe(barato.precio + 4990);
  });

  it("el envío es gratis desde $100.000", async () => {
    expect(caro.precio).toBeGreaterThanOrEqual(100000);
    const q = await calculateQuote(base, { items: [{ product_id: caro.id, qty: 2 }] });
    expect(q.shipping).toBe(0);
    expect(q.total).toBe(caro.precio * 2);
  });

  it("omite los productos que no existen", async () => {
    const q = await calculateQuote(base, { items: [{ product_id: 123456, qty: 1 }] });
    expect(q).toEqual({ items: [], subtotal: 0, tax: 0, shipping: 0, total: 0 });
  });
});
