/**
 * Recommendation rules — one list for the prompt and for the code.
 *
 *   RECOMMENDATION_RULES   the 8 rules, rendered in the system prompt
 *   filterInStock, filterWithinBudget, capRecommendations
 *                          the ones that can be checked with data, applied to
 *                          every search by `enforceRecommendationGuardrails`
 *   CONFIRMATION_POLICY    propose → confirm → execute. Not in use: it is the
 *                          policy any future sensitive tool must follow (cancel
 *                          an order, charge). Today only the demo cart changes.
 */

/** The hard cap on options presented in a first recommendation answer. */
export const MAX_RECOMMENDATIONS = 5;

/** One encoded recommendation rule. */
export interface RecommendationRule {
  /** Canonical 1-based position (stable; tests assert 1..8). */
  id: number;
  /** Stable English key for code references and log lines. */
  slug: string;
  /** Short English label (code-facing documentation). */
  title: string;
  /**
   * Neutral Spanish directive rendered verbatim into
   * `RECOMMENDATION_GUARDRAILS` (LLM-facing copy).
   */
  directive: string;
}

/**
 * The 8 recommendation rules, in canonical order. The `directive`
 * strings go to the prompt as they are, and the tests check their wording.
 */
export const RECOMMENDATION_RULES: readonly RecommendationRule[] = [
  {
    id: 1,
    slug: "never-out-of-stock",
    title: "Never recommend out-of-stock products",
    directive:
      "Nunca recomendes productos sin stock (stock = 0); solo sugiere opciones disponibles.",
  },
  {
    id: 2,
    slug: "respect-explicit-requirements",
    title: "Respect explicit customer requirements",
    directive:
      "Respeta los requisitos explícitos del cliente: categoría, presupuesto y caso de uso.",
  },
  {
    id: 3,
    slug: "budget-needs-explanation",
    title: "Never exceed budget without explaining why",
    directive:
      "No superes el presupuesto indicado salvo que lo expliques claramente y justifiques la diferencia.",
  },
  {
    id: 4,
    slug: "max-options",
    title: "Present at most MAX_RECOMMENDATIONS options",
    directive: `Presenta como máximo ${MAX_RECOMMENDATIONS} opciones en la primera respuesta.`,
  },
  {
    id: 5,
    slug: "explain-the-why",
    title: "Explain WHY each pick",
    directive:
      "En tu mensaje introductorio, menciona brevemente por qué sugieres estas opciones (una o dos frases). No detalles cada producto: la tarjeta ya lo muestra.",
  },
  {
    id: 6,
    slug: "no-invented-features",
    title: "Never invent features or specs",
    directive:
      "No inventes características ni especificaciones; básate únicamente en los datos de la herramienta.",
  },
  {
    id: 7,
    slug: "live-price-and-stock",
    title: "Price/stock must come from live tool data",
    directive:
      "Fundamenta precio y stock siempre en los datos de buscar_productos.",
  },
  {
    id: 8,
    slug: "commercial-priorities-last",
    title: "Commercial priorities only AFTER customer requirements are met",
    directive:
      "Aplica prioridades comerciales solo DESPUÉS de cumplir los requisitos principales del cliente.",
  },
] as const;

// ---------------------------------------------------------------------------
// Code-side enforcement helpers (pure functions)
// ---------------------------------------------------------------------------

/** Minimal row shape the stock filter needs (`Product` satisfies it). */
interface HasStock {
  stock?: number | null;
}

/**
 * Rule 1 in code — drop rows with non-positive/missing stock. Mirrors the
 * SQL `AND stock > 0` filter inside `public.search_products` (migration
 * 0009); this is the defense-in-depth layer against a stale/changed RPC.
 */
export function filterInStock<T extends HasStock>(products: readonly T[]): T[] {
  return products.filter((p) => (p.stock ?? 0) > 0);
}

/** Minimal row shape the budget filter needs (`Product` satisfies it). */
interface HasPrecio {
  precio: number;
}

/**
 * Rules 2-3 in code — keep only rows within the customer's stated budget.
 * A missing/undefined budget disables the filter (nothing to enforce yet);
 * the comparison is inclusive so a product priced EXACTLY at the budget
 * survives.
 */
export function filterWithinBudget<T extends HasPrecio>(
  products: readonly T[],
  precioMax?: number,
): T[] {
  if (precioMax == null) return [...products];
  return products.filter((p) => p.precio <= precioMax);
}

/**
 * Rule 4 in code — cap the list at `MAX_RECOMMENDATIONS` options. Mirrors
 * the SQL `LIMIT 5`; this guards against a stale RPC returning more rows.
 */
export function capRecommendations<T>(products: readonly T[]): T[] {
  return products.slice(0, MAX_RECOMMENDATIONS);
}

/**
 * Compose all enforceable guardrails over a candidate product list:
 * stock -> budget -> cap. `searchProducts` applies this after the RPC call
 * so the tool result the LLM sees already satisfies the code-enforceable
 * subset of the manifest.
 */
export function enforceRecommendationGuardrails<T extends HasStock & HasPrecio>(
  products: readonly T[],
  precioMax?: number,
): T[] {
  return capRecommendations(filterWithinBudget(filterInStock(products), precioMax));
}

// ---------------------------------------------------------------------------
// CONFIRMATION_POLICY — not in use yet
// ---------------------------------------------------------------------------

/**
 * Policy for future sensitive tools: cancel an order, charge, change personal
 * data. None exists today; the cart tools only touch the demo cart.
 *
 *   1. PROPOSE: describe the exact action and its effect.
 *   2. CONFIRM: wait for an explicit yes. Silence or a change of topic is a no.
 *   3. EXECUTE: only then.
 *
 * The confirmation must be checked in code, in the module that makes the
 * change, and not only requested in the prompt.
 */
export const CONFIRMATION_POLICY = {
  id: "confirmation-policy",
  steps: ["propose", "confirm", "execute"] as const,
  /** Text for the system prompt once the first sensitive tool exists. */
  directive:
    "POLÍTICA DE CONFIRMACIÓN PARA ACCIONES SENSIBLES: antes de ejecutar una acción que modifique datos del cliente o genere pedidos o cargos, primero PROPÓN la acción y explica exactamente qué hará; espera una confirmación EXPLÍCITA del cliente; ejecútala SOLO después de recibir ese sí claro. Nunca ejecutes una acción sensible sin confirmación previa.",
} as const;

export type ConfirmationStep = (typeof CONFIRMATION_POLICY)["steps"][number];
