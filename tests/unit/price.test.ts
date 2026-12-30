/**
 * Unit tests for `src/lib/price.ts` — `normalizePrice`.
 *
 * Spec coverage:
 *   - EPIC1-SEED-002 — handles all 5 observed format classes from
 *     `datos/productos.csv`:
 *       1. Plain:            "1749.49"  → 1749.49
 *       2. US thousands:     "1,308.84" → 1308.84
 *       3. EU thousands+dec: "1.275,13" → 1275.13
 *       4. Ambiguous EU:     "1.599.49" → 1599.49  (rightmost .49 is decimal)
 *       5. Plain integer:    "1270"     → 1270
 *
 * Strategy: pure-function tests in the `unit` project (node env). Each format
 * class is exercised via `it.each` so adding more cases is one line. We also
 * assert:
 *   - Idempotence on already-normalized values
 *   - 2-decimal precision on currency storage
 *   - Descriptive `PriceNormalizationError` on invalid input
 *   - Whitespace tolerance (CSV cells may have leading/trailing spaces)
 */

import { describe, expect, it } from "vitest";
import { PriceNormalizationError, normalizePrice } from "@/lib/price";

// ----------------------------------------------------------------------------
// Happy path — all 5 format classes.
// ----------------------------------------------------------------------------

describe("normalizePrice — EPIC1-SEED-002 format classes", () => {
  it.each([
    // [label,                     input,            expected]
    ["plain dot-decimal",         "1749.49",         1749.49],
    ["US comma thousands",        "1,308.84",        1308.84],
    ["EU thousands + decimal",    "1.275,13",        1275.13],
    ["ambiguous EU thousands",    "1.599.49",        1599.49],
    ["plain integer",             "1270",            1270],
    ["plain single-decimal",      "1992.7",          1992.7],
    ["US thousands + half-penny", "10,000.50",       10000.50],
    ["EU thousands + half-penny", "10.000,50",       10000.50],
    ["EU large thousands",        "1.234.567,89",    1234567.89],
    ["US large thousands",        "1,234,567.89",    1234567.89],
    ["zero (free / promo)",       "0",               0],
  ])("parses %s (%s) → %s", (_label, input, expected) => {
    expect(normalizePrice(input)).toBe(expected);
  });
});

// ----------------------------------------------------------------------------
// Precision — currency-stable output.
// ----------------------------------------------------------------------------

describe("normalizePrice — 2-decimal precision", () => {
  it("rounds 3-decimal values down at the 2-decimal boundary (FP quirk)", () => {
    // 1.005 in IEEE-754 is stored as 1.00499999999999989, so
    // Math.round(1.005 * 100) = Math.round(100.49999…) = 100.
    // This means "1.005" → 1.00, NOT 1.01. Documenting the actual
    // behavior so future maintainers don't assume banker-style rounding.
    expect(normalizePrice("1.005")).toBe(1);
  });

  it("keeps exactly-2-decimal inputs bitwise-equal (no float drift)", () => {
    // 1749.49 must round-trip without adding FP noise like 1749.4900000000002.
    const result = normalizePrice("1749.49");
    expect(Object.is(result, 1749.49)).toBe(true);
  });

  it("rounds half-penny values correctly (US half-up via Math.round)", () => {
    // 0.005 * 100 = 0.5 (FP-exact), Math.round(0.5) = 1 → 0.01.
    expect(normalizePrice("0.005")).toBe(0.01);
  });

  it("preserves trailing-zero stripping (100.00 → 100)", () => {
    // 2-decimal rounding drops the trailing zero; the number is still 100.
    expect(normalizePrice("100.00")).toBe(100);
    expect(normalizePrice("100.10")).toBe(100.1);
  });
});

// ----------------------------------------------------------------------------
// Idempotence — calling on an already-normalized value returns the same value.
// ----------------------------------------------------------------------------

describe("normalizePrice — idempotent", () => {
  it.each([
    ["1749.49"],
    ["1308.84"],
    ["1275.13"],
    ["1599.49"],
    ["1270"],
    ["0"],
  ])("normalizePrice(%s) === normalizePrice(normalizePrice(%s))", (input) => {
    const once = normalizePrice(input);
    const twice = normalizePrice(String(once));
    expect(twice).toBe(once);
  });
});

// ----------------------------------------------------------------------------
// Whitespace tolerance — CSV cells may have stray spaces from spreadsheet
// exports. We accept trimmed input without complaint.
// ----------------------------------------------------------------------------

describe("normalizePrice — whitespace tolerance", () => {
  it.each([
    ["  1749.49  ", 1749.49],
    ["\t1.275,13\t", 1275.13],
    ["\n1,308.84\n", 1308.84],
  ])("trims surrounding whitespace from %j", (input, expected) => {
    expect(normalizePrice(input)).toBe(expected);
  });
});

// ----------------------------------------------------------------------------
// Invalid input — throws `PriceNormalizationError` with the raw value
// attached so the seed script can build a `skip_reasons` entry.
// ----------------------------------------------------------------------------

describe("normalizePrice — invalid input", () => {
  it.each([
    ["empty string",   ""],
    ["whitespace only", "   "],
    ["non-numeric",     "abc"],
    ["only separator",  "."],
    ["only separator",  ","],
    ["non-numeric EU",  "x.275,13"],
    ["non-numeric US",  "1,3x8.84"],
  ])("throws PriceNormalizationError on %s (%j)", (_label, input) => {
    expect(() => normalizePrice(input)).toThrow(PriceNormalizationError);
  });

  it("attaches the raw input to the thrown error for upstream context", () => {
    try {
      normalizePrice("not-a-number");
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(PriceNormalizationError);
      // Type-narrowed access to the `raw` field declared on the class.
      expect((err as PriceNormalizationError).raw).toBe("not-a-number");
    }
  });

  it("rejects negative prices (DB CHECK precio >= 0)", () => {
    // "-100" parses as -100, which is < 0 — per spec EPIC1-SEED-003 the
    // seed MUST reject negative prices.
    expect(() => normalizePrice("-100")).toThrow(PriceNormalizationError);
  });
});
