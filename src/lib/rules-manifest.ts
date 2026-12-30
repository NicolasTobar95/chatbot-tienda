/**
 * Business rules — how each rule of the database becomes a line of the prompt.
 *
 * `RULES_MANIFEST` has one formatter per known `clave`. An unknown one is sent as
 * JSON, so the store can add rules without a new deploy.
 *
 * At most `MAX_RULES_INJECTED` rules are sent. When there are more, the prompt
 * says so.
 */

import type { BusinessRule } from "@/lib/schemas";
import { DATETIME_TIMEZONE } from "@/lib/prompts";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Canonical rule types. The manifest's `type` field maps to one of these —
 * the LLM and downstream analytics both depend on a closed set.
 */
export type RuleType = "discount" | "policy" | "holiday" | "promo";

/**
 * Manifest entry — declarative definition of how one `clave` renders.
 *
 * `type` is used for sorting and downstream grouping; `label` is human-
 * readable metadata the caller may use for display/analytics; and
 * `formatForPrompt` is the pure transform applied to the DB row's
 * `valor_json` (opaque JSONB) to produce the prompt-ready string.
 */
export interface RuleManifestEntry {
  type: RuleType;
  label: string;
  formatForPrompt: (valor_json: any) => string;
}

/**
 * Typed rule — the loader's output shape. Carries the manifest `label`
 * (so callers can group / filter without re-importing the manifest) and
 * the pre-rendered `formatted` line.
 */
export interface FormattedRule {
  clave: string;
  label: string;
  formatted: string;
}

/**
 * Loader return shape. `totalCount` is the un-capped count of active
 * rules; `shownCount` equals `rules.length` (≤ `MAX_RULES_INJECTED`).
 * The caller emits the cap sentinel when `totalCount > shownCount`.
 */
export interface LoadActiveRulesResult {
  rules: FormattedRule[];
  totalCount: number;
  shownCount: number;
}

// ---------------------------------------------------------------------------
// Supabase-like client — narrow type, only the chain `loadActiveRules`
// actually uses. Lets the function be exercised with a ~30-line mock
// instead of dragging in `@supabase/supabase-js`'s generic tree.
// ---------------------------------------------------------------------------

export interface RulesSupabaseLike {
  from: (table: string) => {
    select: (cols: string) => RulesFilterBuilder;
  };
}

interface RulesFilterBuilder {
  eq: (col: string, val: unknown) => RulesFilterBuilder;
  lte: (col: string, val: unknown) => RulesFilterBuilder;
  or: (expr: string) => Promise<{ data: BusinessRule[]; error: null }>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Maximum rules injected into the prompt. Bounds token usage regardless of
 * how many rules the marketing team adds to the DB.
 */
export const MAX_RULES_INJECTED = 20;

/**
 * Canonical type order for stable sort. Lower index = earlier in the
 * prompt. The order is fixed by  (`rule_type NULLS
 * LAST, clave ASC`) and used to drive the loader's sort.
 */
const TYPE_ORDER: Record<RuleType, number> = Object.freeze({
  discount: 0,
  policy: 1,
  holiday: 2,
  promo: 3,
}) as Record<RuleType, number>;

// ---------------------------------------------------------------------------
// RULES_MANIFEST — the four canonical entries
// ---------------------------------------------------------------------------

/**
 * Typed manifest of canonical business-rule claves. Each `formatForPrompt`
 * is pure (no I/O, no `Date.now()`); same input ⇒ same output. The
 * function bodies use `??` defaults so a partially-populated valor_json
 * doesn't crash mid-prompt.
 */
export const RULES_MANIFEST: Readonly<Record<string, RuleManifestEntry>> = Object.freeze({
  descuento_porcentaje: {
    type: "discount",
    label: "Descuento porcentual",
    formatForPrompt: (valor_json: any) =>
      `Descuento: ${valor_json?.porcentaje}% en ${valor_json?.categoria ?? "N/A"}`,
  },
  envio_gratis_desde: {
    type: "policy",
    label: "Envío gratis",
    formatForPrompt: (valor_json: any) =>
      `Envío gratis en compras > $${valor_json?.monto ?? 0}`,
  },
  feriado: {
    type: "holiday",
    label: "Feriado",
    formatForPrompt: (valor_json: any) =>
      `Feriado: ${valor_json?.fecha ?? "N/A"} - ${valor_json?.descripcion ?? "N/A"}`,
  },
  promo_codigo: {
    type: "promo",
    label: "Código promocional",
    formatForPrompt: (valor_json: any) =>
      `Promo ${valor_json?.codigo ?? "N/A"}: ${valor_json?.descripcion ?? "N/A"}`,
  },
});

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

/**
 * Fetch the currently-active business rules, render each through the
 * manifest, cap at `MAX_RULES_INJECTED`, and return the typed shape.
 *
 * "Active" filter (PostgREST):
 *   `active = true AND vigente_desde <= today
 *    AND (vigente_hasta IS NULL OR vigente_hasta >= today)`
 *
 * `today` accepts either a `Date` (formatted to YYYY-MM-DD in Chile via
 * `todayInChile`) or a pre-formatted `YYYY-MM-DD` string (for tests
 * that want byte-exact reproducibility). When omitted, defaults to
 * today in Chile.
 *
 * @returns `{ rules, totalCount, shownCount }` — `totalCount` is the
 *          uncapped count; `shownCount` ≤ `MAX_RULES_INJECTED`.
 */
export async function loadActiveRules(
  supabase: RulesSupabaseLike,
  today?: Date | string,
): Promise<LoadActiveRulesResult> {
  const todayStr =
    today === undefined
      ? todayInChile()
      : typeof today === "string"
        ? today
        : formatDateYYYYMMDD(today);

  const result = await supabase
    .from("business_rules")
    .select("*")
    .eq("active", true)
    .lte("vigente_desde", todayStr)
    .or(`vigente_hasta.is.null,vigente_hasta.gte.${todayStr}`);

  const allRules = result.data ?? [];
  const sorted = sortRules(allRules);
  const totalCount = sorted.length;
  const capped = sorted.slice(0, MAX_RULES_INJECTED);
  const rules = capped.map(formatRule);

  return { rules, totalCount, shownCount: rules.length };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Render one DB row to a `FormattedRule`. Known claves use the manifest's
 * label + formatter; unknown claves fall through to JSON-only rendering
 * with an empty label (forward-compat: marketing adds a new clave, no
 * code change required to keep the LLM grounded).
 */
function formatRule(rule: BusinessRule): FormattedRule {
  const entry = RULES_MANIFEST[rule.clave];
  if (entry) {
    return {
      clave: rule.clave,
      label: entry.label,
      formatted: entry.formatForPrompt(rule.valor_json),
    };
  }
  return {
    clave: rule.clave,
    label: "",
    formatted: JSON.stringify(rule.valor_json),
  };
}

/**
 * Sort by canonical type order (discount → policy → holiday → promo)
 * then by `clave ASC`. Unknown claves sort LAST (NULLS LAST semantics).
 */
function sortRules(rules: BusinessRule[]): BusinessRule[] {
  return rules.slice().sort((a, b) => {
    const ta = RULES_MANIFEST[a.clave]?.type;
    const tb = RULES_MANIFEST[b.clave]?.type;
    const aMissing = ta === undefined;
    const bMissing = tb === undefined;
    if (aMissing && bMissing) return a.clave.localeCompare(b.clave);
    if (aMissing) return 1; // unknown goes last
    if (bMissing) return -1;
    const cmp = TYPE_ORDER[ta] - TYPE_ORDER[tb];
    return cmp !== 0 ? cmp : a.clave.localeCompare(b.clave);
  });
}

/**
 * Format a Date as `YYYY-MM-DD` in Chile. Mirrors `todayInChile`
 * but for an injected Date — lets tests pin the calendar day without
 * freezing the wall clock.
 */
function formatDateYYYYMMDD(date: Date): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: DATETIME_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

/**
 * Today's date in Chile, formatted as `YYYY-MM-DD` for the
 * PostgREST filter. Local-not-UTC so a rule whose `vigente_hasta = today`
 * is treated as still active until the local day ends.
 */
function todayInChile(): string {
  return formatDateYYYYMMDD(new Date());
}
