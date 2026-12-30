/**
 * Unit tests for `src/lib/recommendation-rules.ts` — Phase 6 (rec #9 + #11).
 *
 * Spec coverage:
 *   - The 8 recommendation rules are present as typed data, with unique
 *     ids/slugs and non-empty neutral-Spanish directives.
 *   - `MAX_RECOMMENDATIONS` is the single source of truth and stays
 *     consistent with `MAX_RESULTS` in `@/lib/products` (alias) — drift
 *     between the two modules is a test failure.
 *   - Code-side enforcement helpers behave per the rules they encode:
 *     `filterInStock` (rule 1), `filterWithinBudget` (rules 2-3),
 *     `capRecommendations` (rule 4), and their composition.
 *   - `RECOMMENDATION_GUARDRAILS` in `@/lib/prompts` RENDERS every manifest
 *     directive verbatim (single source of truth contract) and
 *     `BASE_SYSTEM_PROMPT` includes the block.
 *   - `CONFIRMATION_POLICY` (#11 scaffolding) is exported with the
 *     propose -> confirm -> execute contract in neutral Spanish.
 */

import { describe, expect, it } from "vitest";
import {
  CONFIRMATION_POLICY,
  MAX_RECOMMENDATIONS,
  RECOMMENDATION_RULES,
  capRecommendations,
  enforceRecommendationGuardrails,
  filterInStock,
  filterWithinBudget,
} from "@/lib/recommendation-rules";
import {
  BASE_SYSTEM_PROMPT,
  RECOMMENDATION_GUARDRAILS,
} from "@/lib/prompts";
import { MAX_RESULTS } from "@/lib/products";

// ---------------------------------------------------------------------------
// Manifest shape — all 8 rules present
// ---------------------------------------------------------------------------

describe("RECOMMENDATION_RULES manifest", () => {
  it("encodes exactly 8 rules", () => {
    expect(RECOMMENDATION_RULES).toHaveLength(8);
  });

  it("uses canonical ids 1..8 without gaps or duplicates", () => {
    const ids = RECOMMENDATION_RULES.map((r) => r.id);
    expect(ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("has unique non-empty slugs", () => {
    const slugs = RECOMMENDATION_RULES.map((r) => r.slug);
    expect(new Set(slugs).size).toBe(8);
    for (const slug of slugs) expect(slug.length).toBeGreaterThan(0);
  });

  it("every rule carries a non-empty directive", () => {
    for (const rule of RECOMMENDATION_RULES) {
      expect(rule.directive.length).toBeGreaterThan(0);
      expect(rule.title.length).toBeGreaterThan(0);
    }
  });

  it.each([
    [1, "never-out-of-stock"],
    [2, "respect-explicit-requirements"],
    [3, "budget-needs-explanation"],
    [4, "max-options"],
    [5, "explain-the-why"],
    [6, "no-invented-features"],
    [7, "live-price-and-stock"],
    [8, "commercial-priorities-last"],
  ])("rule %i has slug %s", (id, slug) => {
    const rule = RECOMMENDATION_RULES.find((r) => r.id === id);
    expect(rule?.slug).toBe(slug);
  });

  it("directives are neutral Spanish (no voseo markers)", () => {
    const joined = RECOMMENDATION_RULES.map((r) => r.directive).join(" ");
    expect(joined).not.toMatch(/respondé|mostrás|conocé|usá|devolvé|explicá|mirá|decime/);
  });
});

// ---------------------------------------------------------------------------
// Constants consistency — single source of truth across modules
// ---------------------------------------------------------------------------

describe("MAX_RECOMMENDATIONS consistency", () => {
  it("equals 5 (plan rule: max 5 options)", () => {
    expect(MAX_RECOMMENDATIONS).toBe(5);
  });

  it("is aliased by products.MAX_RESULTS (no duplicated constant)", () => {
    expect(MAX_RESULTS).toBe(MAX_RECOMMENDATIONS);
  });

  it("the max-options directive interpolates the same constant", () => {
    const rule = RECOMMENDATION_RULES.find((r) => r.slug === "max-options");
    expect(rule?.directive).toContain(String(MAX_RECOMMENDATIONS));
  });
});

// ---------------------------------------------------------------------------
// Code-side enforcement helpers
// ---------------------------------------------------------------------------

interface Row {
  nombre: string;
  precio: number;
  stock?: number | null;
}

const ROWS: Row[] = [
  { nombre: "a", precio: 100, stock: 5 },
  { nombre: "b", precio: 200, stock: 1 },
  { nombre: "c", precio: 300, stock: 0 },
  { nombre: "d", precio: 50 }, // missing stock treated as unavailable
];

describe("filterInStock (rule 1)", () => {
  it("drops rows with stock <= 0 or missing stock", () => {
    expect(filterInStock(ROWS).map((r) => r.nombre)).toEqual(["a", "b"]);
  });

  it("keeps everything when all rows are in stock", () => {
    expect(filterInStock([{ nombre: "x", precio: 10, stock: 3 }])).toHaveLength(1);
  });
});

describe("filterWithinBudget (rules 2-3)", () => {
  it("keeps only rows at or under the budget (inclusive)", () => {
    expect(filterWithinBudget(ROWS, 100).map((r) => r.nombre)).toEqual(["a", "d"]);
  });

  it("does not filter when no budget was stated", () => {
    expect(filterWithinBudget(ROWS)).toEqual([...ROWS]);
  });
});

describe("capRecommendations (rule 4)", () => {
  it("caps the list at MAX_RECOMMENDATIONS", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ nombre: `p${i}`, precio: i }));
    expect(capRecommendations(many)).toHaveLength(MAX_RECOMMENDATIONS);
  });

  it("leaves short lists untouched", () => {
    expect(capRecommendations(ROWS.slice(0, 2))).toHaveLength(2);
  });
});

describe("enforceRecommendationGuardrails (composition)", () => {
  it("applies stock -> budget -> cap in order", () => {
    const candidates: Row[] = [
      { nombre: "in-budget-1", precio: 100, stock: 2 },
      { nombre: "in-budget-2", precio: 150, stock: 4 },
      { nombre: "over-budget", precio: 900, stock: 4 },
      { nombre: "out-of-stock", precio: 80, stock: 0 },
      { nombre: "in-budget-3", precio: 120, stock: 9 },
    ];
    const result = enforceRecommendationGuardrails(candidates, 500);
    expect(result.map((r) => r.nombre)).toEqual([
      "in-budget-1",
      "in-budget-2",
      "in-budget-3",
    ]);
  });

  it("caps even when more than 5 valid candidates exist", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      nombre: `ok${i}`,
      precio: 10,
      stock: 1,
    }));
    expect(enforceRecommendationGuardrails(many)).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// Prompt rendering — guardrails derive from the manifest (sync contract)
// ---------------------------------------------------------------------------

describe("RECOMMENDATION_GUARDRAILS renders the manifest", () => {
  it("includes every rule directive verbatim", () => {
    for (const rule of RECOMMENDATION_RULES) {
      expect(RECOMMENDATION_GUARDRAILS).toContain(rule.directive);
    }
  });

  it("keeps the mandatory marker-format block ([PROD:<id>] / [CIERRE])", () => {
    expect(RECOMMENDATION_GUARDRAILS).toContain("[PROD:<id>]");
    expect(RECOMMENDATION_GUARDRAILS).toContain("[CIERRE]");
  });

  it("keeps the zero-results fallback (never invent products)", () => {
    expect(RECOMMENDATION_GUARDRAILS).toContain(
      "Nunca inventes un producto para llenar el vacío",
    );
  });

  it("BASE_SYSTEM_PROMPT includes RECOMMENDATION_GUARDRAILS verbatim", () => {
    expect(BASE_SYSTEM_PROMPT).toContain(RECOMMENDATION_GUARDRAILS);
  });
});

// ---------------------------------------------------------------------------
// CONFIRMATION_POLICY — forward-looking scaffolding (#11)
// ---------------------------------------------------------------------------

describe("CONFIRMATION_POLICY", () => {
  it("declares the propose -> confirm -> execute steps", () => {
    expect(CONFIRMATION_POLICY.steps).toEqual(["propose", "confirm", "execute"]);
  });

  it("directive requires explicit confirmation before executing", () => {
    const d = CONFIRMATION_POLICY.directive.toLowerCase();
    expect(d).toContain("confirmación explícita");
    expect(d).toContain("solo después");
  });

  it("directive is NOT part of BASE_SYSTEM_PROMPT yet (no mutating tools exist)", () => {
    // Appending it today would be dead weight and could invite hallucinated
    // "confirmation" behavior on read-only tools. It ships together with the
    // first mutating tool.
    expect(BASE_SYSTEM_PROMPT).not.toContain(CONFIRMATION_POLICY.directive);
  });
});
