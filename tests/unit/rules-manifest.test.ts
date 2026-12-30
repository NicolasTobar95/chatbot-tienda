/**
 * Unit tests for `src/lib/rules-manifest.ts`.
 *
 * Spec coverage: EPIC3-RULES-001..005
 *   - EPIC3-RULES-001: RULES_MANIFEST typed map (4 canonical entries)
 *   - EPIC3-RULES-002: formatForPrompt renders each canonical type
 *   - EPIC3-RULES-003: MAX_RULES_INJECTED = 20 cap with sentinel
 *   - EPIC3-RULES-004: loadActiveRules filters by active date window
 *   - EPIC3-RULES-005: empty state and unknown-clave fallback
 *
 * TDD note (strict_tdd: true)
 * ----------------------------
 * This file is written FIRST, before `src/lib/rules-manifest.ts` exists.
 * The RED phase fails with "Cannot find module '@/lib/rules-manifest'" — the
 * gate that proves tests are written first. After the module lands, GREEN.
 *
 * Pure-function tests (`RULES_MANIFEST`, `formatForPrompt`, sentinel
 * formatting) inject every input — no mocks. Loader tests use an in-memory
 * `MockSupabase` that mirrors the pattern in `tests/unit/context.test.ts`.
 */

import { describe, expect, it } from "vitest";
import {
  RULES_MANIFEST,
  MAX_RULES_INJECTED,
  loadActiveRules,
} from "@/lib/rules-manifest";
import type {
  FormattedRule,
  RuleManifestEntry,
  RuleType,
} from "@/lib/rules-manifest";

// ---------------------------------------------------------------------------
// EPIC3-RULES-001 — RULES_MANIFEST shape (4 canonical entries, typed map)
// ---------------------------------------------------------------------------

describe("RULES_MANIFEST (EPIC3-RULES-001)", () => {
  it("exports exactly the four canonical claves", () => {
    expect(Object.keys(RULES_MANIFEST).sort()).toEqual([
      "descuento_porcentaje",
      "envio_gratis_desde",
      "feriado",
      "promo_codigo",
    ]);
  });

  it("descuento_porcentaje entry has type='discount' and label='Descuento porcentual'", () => {
    const entry: RuleManifestEntry | undefined = RULES_MANIFEST.descuento_porcentaje;
    expect(entry).toBeDefined();
    expect(entry!.type).toBe<RuleType>("discount");
    expect(entry!.label).toBe("Descuento porcentual");
    expect(typeof entry!.formatForPrompt).toBe("function");
  });

  it("envio_gratis_desde entry has type='policy' and label='Envío gratis'", () => {
    const entry = RULES_MANIFEST.envio_gratis_desde;
    expect(entry!.type).toBe<RuleType>("policy");
    expect(entry!.label).toBe("Envío gratis");
    expect(typeof entry!.formatForPrompt).toBe("function");
  });

  it("feriado entry has type='holiday' and label='Feriado'", () => {
    const entry = RULES_MANIFEST.feriado;
    expect(entry!.type).toBe<RuleType>("holiday");
    expect(entry!.label).toBe("Feriado");
    expect(typeof entry!.formatForPrompt).toBe("function");
  });

  it("promo_codigo entry has type='promo' and label='Código promocional'", () => {
    const entry = RULES_MANIFEST.promo_codigo;
    expect(entry!.type).toBe<RuleType>("promo");
    expect(entry!.label).toBe("Código promocional");
    expect(typeof entry!.formatForPrompt).toBe("function");
  });

  it("RULES_MANIFEST is frozen — no per-request allocation / no mutation", () => {
    expect(Object.isFrozen(RULES_MANIFEST)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// EPIC3-RULES-002 — formatForPrompt renders each canonical type
// ---------------------------------------------------------------------------

describe("formatForPrompt (EPIC3-RULES-002)", () => {
  it("descuento_porcentaje renders 'Descuento: {porcentaje}% en {categoria}'", () => {
    const entry = RULES_MANIFEST.descuento_porcentaje!;
    const out = entry.formatForPrompt({ porcentaje: 15, categoria: "Tarjetas Gráficas" });
    expect(out).toBe("Descuento: 15% en Tarjetas Gráficas");
  });

  it("envio_gratis_desde renders 'Envío gratis en compras > ${monto}'", () => {
    const entry = RULES_MANIFEST.envio_gratis_desde!;
    const out = entry.formatForPrompt({ monto: 50000 });
    expect(out).toBe("Envío gratis en compras > $50000");
  });

  it("feriado renders 'Feriado: {fecha} - {descripcion}'", () => {
    const entry = RULES_MANIFEST.feriado!;
    const out = entry.formatForPrompt({
      fecha: "2026-08-15",
      descripcion: "Día de la independencia",
    });
    expect(out).toBe("Feriado: 2026-08-15 - Día de la independencia");
  });

  it("promo_codigo renders 'Promo {codigo}: {descripcion}'", () => {
    const entry = RULES_MANIFEST.promo_codigo!;
    const out = entry.formatForPrompt({
      codigo: "VERANO20",
      descripcion: "20% off en toda la tienda",
    });
    expect(out).toBe("Promo VERANO20: 20% off en toda la tienda");
  });

  it("formatForPrompt is pure — same input ⇒ same output", () => {
    const entry = RULES_MANIFEST.descuento_porcentaje!;
    const v = { porcentaje: 10, categoria: "RAM" };
    expect(entry.formatForPrompt(v)).toBe(entry.formatForPrompt(v));
  });

  it("each formatter falls back to 'N/A' for missing properties (defensive)", () => {
    // Partially-populated valor_json must not crash mid-prompt. This is
    // a defensive guard against malformed DB rows; the manifest entries
    // use `?? "N/A"` so any missing property yields a readable prompt
    // line instead of `undefined`.
    expect(RULES_MANIFEST.descuento_porcentaje!.formatForPrompt({ porcentaje: 5 }))
      .toBe("Descuento: 5% en N/A");
    expect(RULES_MANIFEST.envio_gratis_desde!.formatForPrompt({}))
      .toBe("Envío gratis en compras > $0");
    expect(RULES_MANIFEST.feriado!.formatForPrompt({ fecha: "2026-08-15" }))
      .toBe("Feriado: 2026-08-15 - N/A");
    expect(RULES_MANIFEST.promo_codigo!.formatForPrompt({ codigo: "SALE" }))
      .toBe("Promo SALE: N/A");
  });
});

// ---------------------------------------------------------------------------
// EPIC3-RULES-003 — MAX_RULES_INJECTED = 20 cap
// ---------------------------------------------------------------------------

describe("MAX_RULES_INJECTED (EPIC3-RULES-003)", () => {
  it("is exported as 20", () => {
    expect(MAX_RULES_INJECTED).toBe(20);
  });
});

// ===========================================================================
// Mock Supabase — minimal chain for the loadActiveRules query path
// (.from().select().eq().lte().or()). Mirrors the pattern used by
// tests/unit/context.test.ts but kept local to avoid cross-file coupling.
// ===========================================================================

interface RuleFilterBuilder {
  eq: (col: string, val: unknown) => RuleFilterBuilder;
  lte: (col: string, val: unknown) => RuleFilterBuilder;
  or: (expr: string) => RuleFilterBuilder;
  then: <T>(resolve: (v: { data: unknown[]; error: null }) => T) => Promise<T>;
}

function makeMockSupabase(
  rows: Record<string, unknown>[],
): { from: (t: string) => { select: (_: string) => RuleFilterBuilder } } {
  function builder(rows: Record<string, unknown>[]): RuleFilterBuilder {
    let state = rows.slice();
    const b: RuleFilterBuilder = {
      eq(col, val) {
        state = state.filter((r) => r[col] === val);
        return b;
      },
      lte(col, val) {
        state = state.filter((r) => String(r[col] ?? "") <= String(val ?? ""));
        return b;
      },
      or(expr) {
        // Supports the single PostgREST pattern the loader uses:
        //   "vigente_hasta.is.null,vigente_hasta.gte.<today>"
        const parts = expr.split(",");
        state = state.filter((r) =>
          parts.some((p) => {
            const m = p.match(/^(\w+)\.(\w+)\.(.+)$/);
            if (!m) return false;
            const [, col, op, val] = m as unknown as [string, string, string, string];
            const cell = r[col] as string | null | undefined;
            switch (op) {
              case "is":
                return val === "null" ? cell == null : String(cell) === val;
              case "gte":
                return cell != null && String(cell) >= val;
              case "lte":
                return cell != null && String(cell) <= val;
              case "eq":
                return String(cell) === val;
              default:
                return false;
            }
          }),
        );
        return b;
      },
      then(resolve) {
        return Promise.resolve(resolve({ data: state, error: null }));
      },
    };
    return b;
  }
  return {
    from(_t: string) {
      return {
        select(_cols: string) {
          return builder(rows);
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// EPIC3-RULES-004 — loadActiveRules filters by active date window
// ---------------------------------------------------------------------------

describe("loadActiveRules date filtering (EPIC3-RULES-004)", () => {
  it("returns only rules whose date window covers today", async () => {
    const today = "2026-08-20";
    const rows = [
      // active=false → excluded
      { id: 1, clave: "inactiva", valor_json: {}, descripcion: null,
        vigente_desde: "2026-01-01", vigente_hasta: null, active: false },
      // future start → excluded
      { id: 2, clave: "futura", valor_json: {}, descripcion: null,
        vigente_desde: "2026-09-01", vigente_hasta: null, active: true },
      // expired → excluded
      { id: 3, clave: "expirada", valor_json: {}, descripcion: null,
        vigente_desde: "2026-01-01", vigente_hasta: "2026-07-31", active: true },
      // open-ended → included
      { id: 4, clave: "vigente_abierta", valor_json: { ok: true },
        descripcion: "vige", vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
      // bounded, includes today → included
      { id: 5, clave: "vigente_cerrada", valor_json: { ok: true },
        descripcion: "vige", vigente_desde: "2026-08-01",
        vigente_hasta: "2026-08-31", active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, today);
    const claves = result.rules.map((r) => r.clave).sort();
    expect(claves).toEqual(["vigente_abierta", "vigente_cerrada"]);
  });

  it("includes rules whose window starts before today (vigente_desde <= today)", async () => {
    const rows = [
      { id: 1, clave: "descuento_porcentaje", valor_json: { porcentaje: 10, categoria: "RAM" },
        descripcion: null, vigente_desde: "2020-01-01", vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]!.clave).toBe("descuento_porcentaje");
  });

  it("excludes rules whose vigente_hasta is strictly before today", async () => {
    const rows = [
      { id: 1, clave: "envio_gratis_desde", valor_json: { monto: 50000 },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: "2026-08-15", active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    expect(result.rules).toEqual([]);
  });

  it("returns empty when the business_rules table is empty", async () => {
    const result = await loadActiveRules(makeMockSupabase([]) as never, "2026-08-20");
    expect(result).toEqual({ rules: [], totalCount: 0, shownCount: 0 });
  });
});

// ---------------------------------------------------------------------------
// EPIC3-RULES-003 + EPIC3-RULES-004 — cap at MAX_RULES_INJECTED with sentinel
// ---------------------------------------------------------------------------

describe("loadActiveRules cap (EPIC3-RULES-003)", () => {
  function seedRules(count: number): Record<string, unknown>[] {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < count; i++) {
      rows.push({
        id: i + 1,
        clave: `regla_${String(i).padStart(3, "0")}`,
        valor_json: { idx: i },
        descripcion: `regla ${i}`,
        vigente_desde: "2026-01-01",
        vigente_hasta: null,
        active: true,
      });
    }
    return rows;
  }

  it("returns at most MAX_RULES_INJECTED (=20) rules when more are active", async () => {
    const result = await loadActiveRules(makeMockSupabase(seedRules(25)) as never, "2026-08-20");
    expect(result.rules).toHaveLength(20);
    expect(result.shownCount).toBe(20);
    expect(result.totalCount).toBe(25);
  });

  it("returns all rules when total is under the cap, no truncation", async () => {
    const result = await loadActiveRules(makeMockSupabase(seedRules(5)) as never, "2026-08-20");
    expect(result.rules).toHaveLength(5);
    expect(result.shownCount).toBe(5);
    expect(result.totalCount).toBe(5);
  });

  it("returns exactly MAX_RULES_INJECTED rules at the boundary", async () => {
    const result = await loadActiveRules(makeMockSupabase(seedRules(20)) as never, "2026-08-20");
    expect(result.rules).toHaveLength(20);
    expect(result.shownCount).toBe(20);
    expect(result.totalCount).toBe(20);
  });

  it("returns exactly one rule past the boundary — the cap holds at 20", async () => {
    const result = await loadActiveRules(makeMockSupabase(seedRules(21)) as never, "2026-08-20");
    expect(result.rules).toHaveLength(20);
    expect(result.totalCount).toBe(21);
  });
});

// ---------------------------------------------------------------------------
// EPIC3-RULES-005 — typed FormattedRule shape + unknown clave fallback
// ---------------------------------------------------------------------------

describe("FormattedRule shape (EPIC3-RULES-005)", () => {
  it("known clave → label from manifest + formatted from formatForPrompt", async () => {
    const rows = [
      { id: 1, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 15, categoria: "Tarjetas Gráficas" },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    const rule = result.rules[0]!;
    expect(rule).toEqual<FormattedRule>({
      clave: "descuento_porcentaje",
      label: "Descuento porcentual",
      formatted: "Descuento: 15% en Tarjetas Gráficas",
    });
  });

  it("unknown clave → label is empty string + formatted is raw JSON (forward-compat)", async () => {
    const rows = [
      { id: 1, clave: "regla_nueva", valor_json: { foo: 1, bar: "baz" },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    const rule = result.rules[0]!;
    expect(rule.clave).toBe("regla_nueva");
    expect(rule.label).toBe("");
    expect(rule.formatted).toBe('{"foo":1,"bar":"baz"}');
  });

  it("mixed known + unknown claves — each routed correctly", async () => {
    const rows = [
      { id: 1, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 10, categoria: "RAM" },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
      { id: 2, clave: "regla_nueva", valor_json: { x: 1 },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    expect(result.rules).toHaveLength(2);
    const descuento = result.rules.find((r) => r.clave === "descuento_porcentaje")!;
    expect(descuento.label).toBe("Descuento porcentual");
    expect(descuento.formatted).toBe("Descuento: 10% en RAM");
    const unknown = result.rules.find((r) => r.clave === "regla_nueva")!;
    expect(unknown.label).toBe("");
    expect(unknown.formatted).toBe('{"x":1}');
  });
});

// ---------------------------------------------------------------------------
// Sort order — manifest type order (discount → policy → holiday → promo)
// then clave ASC, with unknown claves LAST (NULLS LAST semantics)
// ---------------------------------------------------------------------------

describe("loadActiveRules sort order (EPIC3-RULES-004)", () => {
  it("sorts known types in canonical order: discount → policy → holiday → promo", async () => {
    const rows = [
      { id: 1, clave: "promo_codigo", valor_json: { codigo: "X", descripcion: "x" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      { id: 2, clave: "feriado", valor_json: { fecha: "2026-08-15", descripcion: "d" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      { id: 3, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 5, categoria: "GPU" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      { id: 4, clave: "envio_gratis_desde", valor_json: { monto: 1000 },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    const claves = result.rules.map((r) => r.clave);
    expect(claves).toEqual([
      "descuento_porcentaje", // discount first
      "envio_gratis_desde",    // policy second
      "feriado",               // holiday third
      "promo_codigo",          // promo fourth
    ]);
  });

  it("sorts by clave ASC within the same type", async () => {
    // Two discount rules with different claves → alphabetical order.
    const rows = [
      { id: 1, clave: "descuento_z", valor_json: { porcentaje: 1, categoria: "x" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      { id: 2, clave: "descuento_a", valor_json: { porcentaje: 2, categoria: "y" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    const claves = result.rules.map((r) => r.clave);
    expect(claves).toEqual(["descuento_a", "descuento_z"]);
  });

  it("places unknown claves LAST (NULLS LAST semantics)", async () => {
    const rows = [
      { id: 1, clave: "regla_nueva", valor_json: { x: 1 },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      { id: 2, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 1, categoria: "x" },
        descripcion: null, vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    const claves = result.rules.map((r) => r.clave);
    expect(claves).toEqual(["descuento_porcentaje", "regla_nueva"]);
  });
});

// ---------------------------------------------------------------------------
// today parameter injection — Date objects are normalized to YYYY-MM-DD
// ---------------------------------------------------------------------------

describe("loadActiveRules today parameter (EPIC3-RULES-004)", () => {
  it("accepts a Date object and formats it as YYYY-MM-DD for the query", async () => {
    // Capture the actual value passed to .lte() to verify the format.
    let captured: Record<string, unknown> = {};
    function builder(rows: Record<string, unknown>[]): RuleFilterBuilder {
      let state = rows.slice();
      const b: RuleFilterBuilder = {
        eq(col, val) { state = state.filter((r) => r[col] === val); return b; },
        lte(col, val) {
          captured = { col, val: String(val) };
          state = state.filter((r) => String(r[col] ?? "") <= String(val ?? ""));
          return b;
        },
        or(expr) {
          // Reuse the parser logic from makeMockSupabase.
          const parts = expr.split(",");
          state = state.filter((r) =>
            parts.some((p) => {
              const m = p.match(/^(\w+)\.(\w+)\.(.+)$/);
              if (!m) return false;
              const [, col, op, val] = m as unknown as [string, string, string, string];
              const cell = r[col] as string | null | undefined;
              if (op === "is" && val === "null") return cell == null;
              if (op === "gte" && cell != null) return String(cell) >= val;
              return true;
            }),
          );
          return b;
        },
        then(resolve) { return Promise.resolve(resolve({ data: state, error: null })); },
      };
      return b;
    }
    const rows = [
      { id: 1, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 1, categoria: "x" },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
    ];
    await loadActiveRules(
      { from: () => ({ select: () => builder(rows) }) } as never,
      new Date("2026-08-20T15:30:00.000Z"),
    );
    expect(captured.col).toBe("vigente_desde");
    expect(captured.val).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("accepts a string (YYYY-MM-DD) directly", async () => {
    const rows: Record<string, unknown>[] = [
      { id: 1, clave: "descuento_porcentaje",
        valor_json: { porcentaje: 1, categoria: "x" },
        descripcion: null, vigente_desde: "2026-01-01",
        vigente_hasta: null, active: true },
    ];
    const result = await loadActiveRules(makeMockSupabase(rows) as never, "2026-08-20");
    expect(result.rules).toHaveLength(1);
  });
});
