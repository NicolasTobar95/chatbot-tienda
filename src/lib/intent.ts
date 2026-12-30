/**
 * Intent router — classifies each message with text rules, without AI.
 *
 * The first version asked Gemini and added between 2 and 37 seconds to every
 * message. These rules take milliseconds. Whatever matches no rule is `GENERAL`.
 *
 * Pure: no database, clock or network.
 */

import { resolveCategory } from "@/lib/search-terms";

/**
 * The ten supported intents. `GENERAL` is the safe fallback for anything
 * the classifier cannot confidently assign.
 */
export const INTENTS = [
  "PRODUCT_SEARCH",
  "PRODUCT_RECOMMENDATION",
  "PC_BUILD",
  "ORDER_STATUS",
  "ORDER_DETAILS",
  "RETURN_REQUEST",
  "SHIPPING_INFO",
  "POLICY",
  "ESCALATION",
  "GENERAL",
] as const;

/** Union type derived from `INTENTS` — the single source of truth. */
export type Intent = (typeof INTENTS)[number];

/**
 * Fallback intent when classification fails or returns an out-of-vocabulary
 * value. Guaranteed valid because it is a member of `INTENTS`.
 */
export const FALLBACK_INTENT: Intent = "GENERAL";

/** Return shape of `classifyIntent`. */
export interface ClassifiedIntent {
  intent: Intent;
  requirements: Record<string, unknown>;
}

/**
 * Lowercases and strips diacritics so matching is case- and accent-insensitive
 * (e.g. "Refrigeración" matches "refrigeracion").
 */
function normalizeForMatch(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Escapes regex special characters in a literal token. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when any token appears as a substring. Used for multi-word phrases and
 * stems where word boundaries would be too strict.
 */
function hasAny(text: string, tokens: readonly string[]): boolean {
  return tokens.some((token) => text.includes(token));
}

/**
 * True when any token appears as a whole word (word boundaries). Used for
 * short, high-collision category terms (e.g. "ram" must not match "programa").
 */
function hasWord(text: string, tokens: readonly string[]): boolean {
  return tokens.some((token) =>
    new RegExp(`\\b${escapeRegExp(token)}\\b`).test(text),
  );
}

/**
 * True when any category word appears as a WHOLE word, tolerating a trailing
 * "s" plural (e.g. "ram" matches both "ram" and "rams", "torre" → "torre"/
 * "torres"). Words that already end in "s" are matched exactly. Without this,
 * "rams" fails `\bram\b` and the query falls to GENERAL (losing the tools).
 */
function hasCategory(text: string, words: readonly string[]): boolean {
  return words.some((word) => {
    const pattern = word.endsWith("s")
      ? `\\b${escapeRegExp(word)}\\b`
      : `\\b${escapeRegExp(word)}s?\\b`;
    return new RegExp(pattern).test(text);
  });
}

/**
 * True when any history message carries a product/catalog signal (category
 * word, search token, or a generic product/cart/build term). Used to keep the
 * catalog tools wired for SHORT ambiguous follow-ups in a product conversation.
 */
function historyHasProductSignal(history: readonly string[]): boolean {
  return history.some((msg) => {
    const t = normalizeForMatch(msg);
    return (
      hasAny(t, SEARCH_TOKENS) ||
      hasCategory(t, CATEGORY_WORDS) ||
      hasAny(t, ["producto", "productos", "precio", "carrito", "armar", "recomend"])
    );
  });
}

// ----------------------------------------------------------------------------
// Detection keywords. Detection ORDER matters — most specific first.
// All tokens are lowercase and diacritic-stripped (see normalizeForMatch).
// ----------------------------------------------------------------------------

const ESCALATION_TOKENS = [
  "hablar con un humano",
  "hablar con un agente",
  "agente humano",
  "soporte humano",
  "un humano",
  "persona real",
  "queja",
  "reclamo",
  "enojad",
  "muy frustrad",
  "mal servicio",
] as const;

const RETURN_TOKENS = [
  "devolver",
  "devolucion",
  "devolv",
  "reembols",
  "reembolso",
  "cambiar un producto",
  "cambiar el producto",
  "cambiar de producto",
  "cambiar la",
  "cambiar mi",
  "quiero cambiar",
  "hacer un cambio",
] as const;

const ORDER_DETAILS_TOKENS = [
  "detalle del pedido",
  "detalle de mi pedido",
  "detalle de pedido",
  "detalles del pedido",
  "detalle de mi envio",
  "detalle del envio",
  "contenido del pedido",
  "contenido de mi pedido",
  "que incluye mi pedido",
  "que trae mi pedido",
  "que contiene mi pedido",
  "items de mi pedido",
] as const;

const ORDER_STATUS_TOKENS = [
  "estado de mi pedido",
  "estado del pedido",
  "estado de pedido",
  "estado del envio",
  "estado de mi envio",
  "seguimiento",
  "donde esta mi pedido",
  "donde esta mi envio",
  "cuando llega mi pedido",
  "cuando llega mi envio",
  "como va mi pedido",
  "en que estado",
  "cuando me llega",
] as const;

const SHIPPING_TOKENS = [
  "envio",
  "envios",
  "costo de envio",
  "costos de envio",
  "tiempo de entrega",
  "tiempo de envio",
  "cuanto tarda",
  "cuanto demora",
  "plazo de entrega",
  "hacen envios",
  "cuanto sale el envio",
  "demoran",
  "envio gratis",
] as const;

const POLICY_TOKENS = [
  "garantia",
  "politica",
  "politicas",
  "terminos",
  "terminos y condiciones",
  "condiciones de",
] as const;

// Educational / how-to questions map to GENERAL (NOT a product intent) even
// though they mention category terms — checked BEFORE product classification.
// PC-build / guided assembly requests. Checked BEFORE `EDUCATIONAL_TOKENS`
// so imperative build requests ("quiero armar un pc") are NOT swallowed as
// educational → GENERAL (which would drop the store tools). Tokens are kept
// to action/desire phrasing: bare "armar un pc" / "armar mi pc" would collide
// with pure-educational questions like "¿Qué necesito para armar un PC
// completo?" and "Guíame para armar mi PC", which must stay GENERAL.
const PC_BUILD_TOKENS = [
  "quiero armar",
  "necesito armar",
  "ayudame a armar",
  "arma un pc",
  "arma una pc",
  "arma pc",
  "armar pc",
  "armado de pc",
  "pc completa",
  "pc gamer completa",
  "build a pc",
  "build pc",
] as const;

const EDUCATIONAL_TOKENS = [
  "que es un",
  "que es una",
  "que es la",
  "que es el",
  "que son",
  "que es",
  "que significa",
  "que quiere decir",
  "como elijo",
  "como elegir",
  "como se elige",
  "como se arma",
  "como armar",
  "para armar",
  "armar un",
  "armar una",
  "explicame",
  "explica que",
  "guia para",
  "guiam",
  "como se hace",
  "para que sirve",
  "para que sirven",
  "que componentes",
  "componentes para",
  "que necesito",
  "necesito para armar",
  "como funciona",
  "tutorial",
  "aprender a",
] as const;

const RECOMMENDATION_TOKENS = [
  "recomend",
  "me recomend",
  "cual me conviene",
  "que me conviene",
  "me conviene",
  "mejor opcion",
  "cual es mejor",
  "que es mejor",
  "mas barato",
  "mas barata",
  "barat",
  "presupuesto",
  "necesito comprar",
  "quiero comprar",
  "necesito una",
  "quiero una",
  "estoy buscando una",
  "para gaming",
  "para jugar",
  "para trabajar",
  "para editar",
  "que me compro",
] as const;

// Very broad — must catch product/catalog intents so the bot keeps the tools.
const SEARCH_TOKENS = [
  "buscar",
  "busco",
  "tenes",
  "tienen",
  "vendes",
  "venden",
  "mostra",
  "mostrame",
  // Standard Spanish forms (with "ue") so "muestrame"/"muestra" don't fall to
  // GENERAL and lose the catalog tools.
  "muestra",
  "muestrame",
  "muestras",
  "muestren",
  "mostrar",
  "veamos",
  "cuanto cuesta",
  "cuanto vale",
  "precio",
  "precios",
  "stock",
  "disponible",
  "disponibilidad",
  "catalogo",
  "en stock",
  "comprar",
  // Cart actions — must stay a product/catalog intent so the cart tools stay
  // wired (a GENERAL intent removes all tools).
  "carrito",
  "al carrito",
  "agregar al carrito",
  // Raíces: también "agrega", "agregame", "añade", "quita" y "vacía".
  "agrega",
  "anade",
  "anadi",
  "quita",
  "vacia",
  "poner al carrito",
  "quitar del carrito",
  "vaciar carrito",
] as const;

// Category words that alone signal a product/catalog intent. Word-boundary
// matched so short terms ("ram", "cpu") don't collide with unrelated words.
const CATEGORY_WORDS = [
  "ram",
  "memoria",
  "memorias",
  "gpu",
  "gpus",
  "tarjeta",
  "tarjetas",
  "placa",
  "placas",
  "grafica",
  "graficas",
  "grafico",
  "video",
  "procesador",
  "procesadores",
  "cpu",
  "cpus",
  "microprocesador",
  "ryzen",
  "intel",
  "amd",
  "ssd",
  "ssds",
  "disco",
  "discos",
  "nvme",
  "hdd",
  "fuente",
  "fuentes",
  "psu",
  "gabinete",
  "gabinetes",
  "case",
  "chasis",
  "torre",
  "ventilador",
  "ventiladores",
  "cooler",
  "coolers",
  "refrigeracion",
  "refrigeraciones",
  "mouse",
  "teclado",
  "teclados",
  "monitor",
  "monitores",
  "motherboard",
  "motherboards",
  "mainboard",
  "accesorio",
  "accesorios",
] as const;

// ----------------------------------------------------------------------------
// Slot extraction helpers.
// ----------------------------------------------------------------------------

/** Resolves a category term in the message to the REAL DB category name. */
function extractCategory(message: string): string | undefined {
  const resolved = resolveCategory(message);
  return resolved?.category;
}

/** Converts a raw budget string (possibly with thousand separators) to a number. */
function parseBudgetNumber(raw: string): number {
  return Number(raw.replace(/[.,]/g, ""));
}

/**
 * Extracts a numeric budget ceiling. Handles "hasta N", "N mil", "N dólares",
 * "N CLP", "$N", "€N" and a bare 3+ digit number as a last resort.
 */
function extractBudget(text: string): number | undefined {
  const mil = text.match(/(\d[\d.,]*)\s*mil/);
  if (mil) return parseBudgetNumber(mil[1]!) * 1000;

  const priced = text.match(
    /(?:hasta|de|por|en|maximo|max|usd|dolares?|ars|eur|\$|€)\s*(\d[\d.,]*)/,
  );
  if (priced) return parseBudgetNumber(priced[1]!);

  const bare = text.match(/\b(\d{3,})\b/);
  if (bare) return parseBudgetNumber(bare[1]!);
  return undefined;
}

/** Extracts an order identifier (e.g. "ORD-123" or an id following "pedido"). */
function extractOrderId(message: string): string | undefined {
  const ord = message.match(/ORD[-_]?\d+/i);
  if (ord) return ord[0];
  const pedido = message.match(
    /pedido\s*[#:]?\s*([A-Za-z0-9][A-Za-z0-9-]{2,})/i,
  );
  if (pedido) return pedido[1];
  return undefined;
}

/** Policy-area keywords (regex over diacritic-stripped, lowercase text). */
const POLICY_TOPICS: Array<[RegExp, string]> = [
  [/garant/i, "garantía"],
  [/devoluc/i, "devoluciones"],
  [/cambi/i, "cambios"],
  [/envi[o]/i, "envíos"],
  [/t[ée]rminos/i, "términos y condiciones"],
  [/politic/i, "políticas"],
];

/**
 * Classify a single user message into an `Intent` plus extracted slots.
 *
 * Deterministic heuristic (no network/LLM): the most specific intent is
 * checked first, then progressively broader product/catalog signals, ending
 * in `GENERAL`. Product queries always map to `PRODUCT_SEARCH` /
 * `PRODUCT_RECOMMENDATION` so the bot keeps its catalog tools wired.
 *
 * @param message The latest user turn (required).
 * @param history Optional prior user/assistant turns (text) — used to keep a
 *   SHORT ambiguous follow-up in a product conversation classified as a
 *   product intent (so the catalog tools stay wired).
 * @returns `{ intent, requirements }` — always a valid enum member.
 */
export async function classifyIntent(
  message: string,
  history?: string[],
): Promise<ClassifiedIntent> {
  const text = normalizeForMatch(message);

  let intent: Intent;
  if (hasAny(text, ESCALATION_TOKENS)) intent = "ESCALATION";
  else if (hasAny(text, RETURN_TOKENS)) intent = "RETURN_REQUEST";
  else if (hasAny(text, ORDER_DETAILS_TOKENS)) intent = "ORDER_DETAILS";
  else if (hasAny(text, ORDER_STATUS_TOKENS)) intent = "ORDER_STATUS";
  else if (hasAny(text, SHIPPING_TOKENS)) intent = "SHIPPING_INFO";
  else if (hasAny(text, POLICY_TOKENS)) intent = "POLICY";
  // PC-build requests are checked BEFORE the educational branch so imperative
  // build phrasing maps to PC_BUILD (keeping the store tools wired) instead of
  // being swallowed as educational → GENERAL.
  else if (hasAny(text, PC_BUILD_TOKENS)) intent = "PC_BUILD";
  // Word-boundary match: "que es" must NOT match "que esa"/"que este" (a
  // comparison follow-up like "más barata que esa?" is a product intent, not
  // an educational question). `\bque es\b` requires a non-word char after "es".
  else if (hasWord(text, EDUCATIONAL_TOKENS)) intent = "GENERAL";
  else if (hasAny(text, RECOMMENDATION_TOKENS)) intent = "PRODUCT_RECOMMENDATION";
  else if (hasAny(text, SEARCH_TOKENS) || hasCategory(text, CATEGORY_WORDS))
    intent = "PRODUCT_SEARCH";
  else intent = "GENERAL";

  // Context-aware fallback: a SHORT ambiguous follow-up (e.g. just "gaming",
  // "ambos", "sí") in a conversation that already discussed products/catalog
  // should keep the tools wired instead of dropping to GENERAL. Otherwise the
  // bot loses `buscar_productos` mid-conversation and stops showing products.
  if (intent === "GENERAL" && history && history.length > 0) {
    const isShort = text.split(/\s+/).filter(Boolean).length <= 4;
    if (isShort && historyHasProductSignal(history)) {
      intent = "PRODUCT_SEARCH";
    }
  }

  // Extract the slots that are cheaply available. Product intents carry
  // category/budget; order intents carry an order id; policy carries a topic.
  const requirements: Record<string, unknown> = {};
  if (intent === "PRODUCT_SEARCH" || intent === "PRODUCT_RECOMMENDATION") {
    const category = extractCategory(message);
    if (category) requirements.category = category;
    const budget = extractBudget(text);
    if (typeof budget === "number") requirements.budget_max = budget;
  } else if (intent === "ORDER_STATUS" || intent === "ORDER_DETAILS") {
    const orderId = extractOrderId(message);
    if (orderId) requirements.order_id = orderId;
  } else if (intent === "POLICY") {
    for (const [re, topic] of POLICY_TOPICS) {
      if (re.test(text)) {
        requirements.policy_topic = topic;
        break;
      }
    }
  }

  return { intent, requirements };
}