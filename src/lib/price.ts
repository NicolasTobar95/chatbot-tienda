/**
 * Price normalization for the catalog import.
 *
 * The catalog CSV `datos/productos.csv` ships prices in five formats:
 *   1. Plain:            "1749.49"
 *   2. US thousands:     "1,308.84"
 *   3. EU thousands+dec: "1.275,13"
 *   4. Ambiguous EU:     "1.599.49"          (rightmost .49 is the decimal)
 *   5. Plain integer:    "1270"
 *
 * Algorithm (single pass, no regex hot-loop):
 *   - Find the LAST separator (`.` or `,`).
 *   - If the last separator is a `,` → EU format:
 *       strip all `.` (thousands), then turn that last `,` into `.`.
 *   - If the last separator is a `.`:
 *       - Single `.`  → US format. Strip any `,` thousands; parseFloat.
 *       - Multiple `.` → "ambiguous EU thousands only". Rightmost `.` is the
 *         decimal mark; everything before is a concatenated thousands group.
 *   - No separator at all → plain integer.
 *   - Round to 2 decimal places for currency-stable storage in
 *     `numeric(12,2)` columns.
 *
 * Idempotent: `normalizePrice(String(normalizePrice(x))) === normalizePrice(x)`
 * because once a value is normalized it has at most one `.` and no `,`.
 *
 * Throws `PriceNormalizationError` (with the original `raw` attached) for:
 *   - empty / whitespace-only input
 *   - non-numeric input
 *   - negative numbers (DB CHECK constraint: `precio >= 0`)
 */

export class PriceNormalizationError extends Error {
  constructor(
    message: string,
    public readonly raw: string,
  ) {
    super(message);
    this.name = "PriceNormalizationError";
  }
}

/**
 * Normalize a price string from any of the 5 CSV format classes to a
 * currency-stable `number` (2 decimal places, non-negative).
 */
export function normalizePrice(raw: string): number {
  if (typeof raw !== "string") {
    throw new PriceNormalizationError(
      `normalizePrice expects a string, got ${typeof raw}`,
      String(raw),
    );
  }

  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new PriceNormalizationError("Empty price string", raw);
  }

  const lastDot = trimmed.lastIndexOf(".");
  const lastComma = trimmed.lastIndexOf(",");
  let cleaned: string;

  if (lastComma > lastDot) {
    // EU format — last comma is the decimal mark; all dots are thousands.
    // Example: "1.275,13" → strip dots → "1275,13" → swap comma → "1275.13"
    cleaned = trimmed.replace(/\./g, "").replace(",", ".");
  } else if (lastDot !== -1) {
    // Dot is the rightmost separator (or only separator). Could be:
    //   - US format:    "1,308.84" — single dot, optional commas
    //   - Plain:        "1992.7"   — single dot, no commas
    //   - Ambiguous EU: "1.599.49" — multiple dots, rightmost is decimal
    if (countOccurrences(trimmed, ".") > 1) {
      // Ambiguous: split on the LAST dot, remove all leading dots, rejoin.
      const head = trimmed.slice(0, lastDot).replace(/\./g, "");
      const tail = trimmed.slice(lastDot + 1);
      cleaned = `${head}.${tail}`;
    } else {
      // US / plain — remove any commas, keep the single dot, parseFloat.
      cleaned = trimmed.replace(/,/g, "");
    }
  } else {
    // No separator at all — plain integer ("1270") or no-comma plain ("abc"?
    // parseFloat will return NaN, caught below).
    cleaned = trimmed;
  }

  const value = Number.parseFloat(cleaned);
  if (!Number.isFinite(value)) {
    throw new PriceNormalizationError(
      `Cannot parse price "${raw}" → cleaned="${cleaned}"`,
      raw,
    );
  }
  // parseFloat is lenient — it stops at the first non-numeric char and
  // returns whatever it parsed (e.g., "13x8.84" → 13). Reject any input
  // whose cleaned form isn't a fully-numeric literal so callers can trust
  // the result is exactly what was in the cell.
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    throw new PriceNormalizationError(
      `Non-numeric characters in price "${raw}" → cleaned="${cleaned}"`,
      raw,
    );
  }
  if (value < 0) {
    throw new PriceNormalizationError(
      `Negative price not allowed (DB CHECK precio >= 0): "${raw}"`,
      raw,
    );
  }

  // Currency-stable 2-decimal rounding. Math.round(x * 100) / 100 is the
  // canonical pattern for currency; it can introduce a single-ULP drift
  // (e.g., 1.005 → 1.00 due to FP) but matches Postgres numeric(12,2).
  return Math.round(value * 100) / 100;
}

/**
 * UI-side currency formatter: Chilean pesos have no decimals ("$449.990").
 */
export function formatPrice(value: number, locale = "es-CL"): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "CLP",
  }).format(value);
}

// ----------------------------------------------------------------------------
// Internal helpers — kept module-private so callers don't grow a surface.
// ----------------------------------------------------------------------------

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = haystack.indexOf(needle);
  while (pos !== -1) {
    count += 1;
    pos = haystack.indexOf(needle, pos + 1);
  }
  return count;
}
