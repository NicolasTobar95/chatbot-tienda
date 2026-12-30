/**
 * Search Terms Dictionary — Mapea términos de usuario a términos reales de la BD.
 *
 * Este diccionario normaliza las consultas del usuario a los términos que
 * realmente existen en la base de datos (nombres de productos y categorías).
 *
 * Uso: el tool `buscar_productos` recibe el input del LLM, lo pasa por este
 * diccionario antes de hacer la query RPC, expandiendo términos genéricos
 * a búsquedas más específicas.
 */

import { type BuscarProductosInput } from "@/lib/schemas";

// ---------------------------------------------------------------------------
// Diccionario de categorías - mapea términos usuario → categoría real en BD
// ---------------------------------------------------------------------------

export const CATEGORY_ALIASES: Record<string, string> = {
  // Tarjetas Gráficas
  "tarjeta grafica": "Tarjetas Gráficas",
  "tarjetas graficas": "Tarjetas Gráficas",
  "tarjeta de video": "Tarjetas Gráficas",
  "tarjetas de video": "Tarjetas Gráficas",
  "placa de video": "Tarjetas Gráficas",
  "placas de video": "Tarjetas Gráficas",
  "gpu": "Tarjetas Gráficas",
  "gpus": "Tarjetas Gráficas",
  "grafica": "Tarjetas Gráficas",
  "graficas": "Tarjetas Gráficas",
  "grafico": "Tarjetas Gráficas",
  "graficos": "Tarjetas Gráficas",
  "tarjeta": "Tarjetas Gráficas",
  "placa": "Tarjetas Gráficas",
  "video": "Tarjetas Gráficas",
  "video card": "Tarjetas Gráficas",
  "rtx": "Tarjetas Gráficas",
  "rx ": "Tarjetas Gráficas", // "rx 6700" etc

  // Procesadores
  "procesador": "Procesadores",
  "procesadores": "Procesadores",
  "cpu": "Procesadores",
  "cpus": "Procesadores",
  "microprocesador": "Procesadores",
  "microprocesadores": "Procesadores",
  "ryzen": "Procesadores",
  "intel core": "Procesadores",
  "intel": "Procesadores",
  "amd": "Procesadores",

  // Memorias RAM
  "memoria ram": "Memorias RAM",
  "memorias ram": "Memorias RAM",
  "ram": "Memorias RAM",
  "memoria": "Memorias RAM",

  // Almacenamiento
  "ssd": "Almacenamiento",
  "ssds": "Almacenamiento",
  "disco solido": "Almacenamiento",
  "discos solidos": "Almacenamiento",
  "nvme": "Almacenamiento",
  "m.2": "Almacenamiento",
  "disco duro": "Almacenamiento",
  "disco": "Almacenamiento",
  "hdd": "Almacenamiento",
  "almacenamiento": "Almacenamiento",

  // Motherboards / Tarjetas Madre
  "motherboard": "Tarjetas Madre",
  "motherboards": "Tarjetas Madre",
  "placa madre": "Tarjetas Madre",
  "placas madre": "Tarjetas Madre",
  "mainboard": "Tarjetas Madre",
  "placa base": "Tarjetas Madre",
  "placas base": "Tarjetas Madre",
  "tarjeta madre": "Tarjetas Madre",
  "tarjetas madre": "Tarjetas Madre",

  // Fuentes de Poder
  "fuente": "Fuentes de Poder",
  "fuentes": "Fuentes de Poder",
  "fuente de poder": "Fuentes de Poder",
  "fuentes de poder": "Fuentes de Poder",
  "psu": "Fuentes de Poder",
  "power supply": "Fuentes de Poder",

  // Gabinetes
  "gabinete": "Gabinetes",
  "gabinetes": "Gabinetes",
  "case": "Gabinetes",
  "chasis": "Gabinetes",
  "torre": "Gabinetes",

  // Refrigeración
  "ventilador": "Refrigeración",
  "ventiladores": "Refrigeración",
  "cooler": "Refrigeración",
  "coolers": "Refrigeración",
  "refrigeracion": "Refrigeración",
  "refrigeraciones": "Refrigeración",
  "refrigeracion liquida": "Refrigeración",
  "refrigeración": "Refrigeración",
  "refrigeración líquida": "Refrigeración",

  // Accesorios
  "accesorio": "Accesorios",
  "accesorios": "Accesorios",
  "periferico": "Accesorios",
  "perifericos": "Accesorios",
};

// ---------------------------------------------------------------------------
// Términos de búsqueda expandidos - mapea término genérico → array de queries específicas
// ---------------------------------------------------------------------------

export const SEARCH_EXPANSIONS: Record<string, string[]> = {
  "tarjeta grafica": ["RTX", "RX", "Tarjetas Gráficas"],
  "tarjetas graficas": ["RTX", "RX", "Tarjetas Gráficas"],
  "tarjeta de video": ["RTX", "RX", "Tarjetas Gráficas"],
  "placa de video": ["RTX", "RX", "Tarjetas Gráficas"],
  "gpu": ["RTX", "RX", "Tarjetas Gráficas"],
  "grafica": ["RTX", "RX", "Tarjetas Gráficas"],
  "grafico": ["RTX", "RX", "Tarjetas Gráficas"],
  "graficos": ["RTX", "RX", "Tarjetas Gráficas"],
  "tarjeta": ["RTX", "RX", "Tarjetas Gráficas"],
  "placa": ["RTX", "RX", "Tarjetas Gráficas"],
  "video": ["RTX", "RX", "Tarjetas Gráficas"],
  "video card": ["RTX", "RX", "Tarjetas Gráficas"],

  "procesador": ["Ryzen", "Intel Core", "Procesadores"],
  "cpu": ["Ryzen", "Intel Core", "Procesadores"],
  "ryzen": ["Ryzen", "Procesadores"],
  "intel": ["Intel Core", "Procesadores"],

  "memoria ram": ["Memorias RAM"],
  "ram": ["Memorias RAM"],

  "ssd": ["NVMe", "SSD", "Almacenamiento"],
  "nvme": ["NVMe", "Almacenamiento"],
  "disco solido": ["SSD", "Almacenamiento"],
  "hdd": ["HDD", "Almacenamiento"],
  "disco duro": ["HDD", "Almacenamiento"],

  "motherboard": ["Tarjetas Madre"],
  "placa madre": ["Tarjetas Madre"],
  "placa base": ["Tarjetas Madre"],
  "tarjeta madre": ["Tarjetas Madre"],

  "fuente": ["Fuentes de Poder"],
  "psu": ["Fuentes de Poder"],

  "gabinete": ["Gabinetes"],
  "case": ["Gabinetes"],

  "ventilador": ["Ventilador", "Refrigeración"],
  "ventiladores": ["Ventilador", "Refrigeración"],
  "cooler": ["Ventilador", "Refrigeración"],
  "coolers": ["Ventilador", "Refrigeración"],
  "refrigeracion": ["Ventilador", "Refrigeración"],
  "refrigeraciones": ["Ventilador", "Refrigeración"],
  "refrigeracion liquida": ["Ventilador", "Refrigeración"],
  "refrigeración": ["Ventilador", "Refrigeración"],
  "refrigeración líquida": ["Ventilador", "Refrigeración"],
};

// ---------------------------------------------------------------------------
// Category resolver — whole-word, case/accent-insensitive alias lookup
// ---------------------------------------------------------------------------

/**
 * Lowercases, trims, and strips diacritics (NFC → NFD) so matching is
 * case- and accent-insensitive (e.g. "Refrigeración" === "refrigeracion").
 */
function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Escapes regex special characters in a literal alias. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Precomputed resolver entries: original (trimmed) alias, its normalized form,
 * and the real category it maps to. Sorted by normalized length DESC so longer,
 * more specific aliases (e.g. "memoria ram") win over short generic ones (e.g.
 * "ram"). Aliases that are empty after trimming (e.g. trailing-space-only) are
 * skipped.
 */
const RESOLVER_ALIASES: { original: string; norm: string; category: string }[] = [];

for (const [alias, category] of Object.entries(CATEGORY_ALIASES)) {
  const norm = normalizeText(alias);
  if (norm.length === 0) continue;
  RESOLVER_ALIASES.push({ original: alias.trim(), norm, category });
}
RESOLVER_ALIASES.sort((a, b) => b.norm.length - a.norm.length);

/**
 * Resolves any string (a query OR an explicit categoria) to the REAL category
 * name if it contains a known alias/real category as a whole word.
 * Uses a word-boundary regex so "ram" does NOT match inside "programa" but
 * DOES match in "tu ram mas barata" and in "ram".
 *
 * Returns the real category plus the matched original alias (useful to refine
 * the RPC query to a clean term). Returns null when nothing matches.
 */
export function resolveCategory(
  input: string,
): { category: string; alias: string } | null {
  const norm = normalizeText(input);
  if (norm.length === 0) return null;

  for (const entry of RESOLVER_ALIASES) {
    // Acepta el plural: "rams" y "memorias" no se reconocían y se buscaba sin categoría.
    const re = new RegExp(`\\b${escapeRegExp(entry.norm)}s?\\b`);
    if (re.test(norm)) {
      return { category: entry.category, alias: entry.original };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Normaliza el input del tool antes de buscar
// ---------------------------------------------------------------------------

/**
 * Normaliza y expande el input de búsqueda usando el diccionario.
 * Retorna el input modificado con query y categoria optimizados.
 *
 * - Una categoria explícita se resuelve a su nombre real (apodos como "ram"
 *   → "Memorias RAM"); si no se conoce, se conserva tal cual (best-effort).
 * - Sin categoria explícita, se detecta desde la query (primero el alias exacto,
 *   luego por palabra completa) y la query se refina al término limpio.
 * - La query resultante se expande si coincide con SEARCH_EXPANSIONS.
 */
export function normalizeSearchInput(input: BuscarProductosInput): BuscarProductosInput {
  const normalized = { ...input };
  const queryLower = input.query.toLowerCase().trim();

  // 1. Categoria explícita → resolver a nombre real si es conocida
  if (input.categoria !== undefined && input.categoria !== null) {
    const resolved = resolveCategory(input.categoria);
    normalized.categoria = resolved?.category ?? input.categoria;

    // Solo expandimos la query si tiene expansión, pero no tocamos la categoria
    if (SEARCH_EXPANSIONS[queryLower]) {
      const expansions = SEARCH_EXPANSIONS[queryLower];
      normalized.query = expansions[0] ?? normalized.query;
    }
    return normalized;
  }

  // 2. Sin categoria explícita → auto-detectar desde la query
  if (CATEGORY_ALIASES[queryLower]) {
    normalized.categoria = CATEGORY_ALIASES[queryLower];
  } else {
    const detected = resolveCategory(input.query);
    if (detected) {
      normalized.categoria = detected.category;
      normalized.query = detected.alias;
    }
  }

  // 3. Expansión de términos genéricos a queries más específicas
  const queryForExpansion = (normalized.query ?? "").toLowerCase().trim();
  if (SEARCH_EXPANSIONS[queryForExpansion]) {
    const expansions = SEARCH_EXPANSIONS[queryForExpansion];
    normalized.query = expansions[0] ?? normalized.query;
  }

  return normalized;
}

// ---------------------------------------------------------------------------
// Función helper para obtener sugerencias de categorías
// ---------------------------------------------------------------------------

export function getCategorySuggestions(query: string): string[] {
  const lower = query.toLowerCase().trim();
  const suggestions: string[] = [];

  for (const [alias, realCategory] of Object.entries(CATEGORY_ALIASES)) {
    if (alias.includes(lower) || lower.includes(alias)) {
      if (!suggestions.includes(realCategory)) {
        suggestions.push(realCategory);
      }
    }
  }

  return suggestions;
}

// ---------------------------------------------------------------------------
// Exporta todas las categorías reales para validación
// ---------------------------------------------------------------------------

export const VALID_CATEGORIES = [
  "Tarjetas Gráficas",
  "Procesadores",
  "Memorias RAM",
  "Almacenamiento",
  "Tarjetas Madre",
  "Fuentes de Poder",
  "Gabinetes",
  "Refrigeración",
  "Accesorios",
] as const;

export type ValidCategory = (typeof VALID_CATEGORIES)[number];

/**
 * Valida si una categoría es válida (existe en BD)
 */
export function isValidCategory(category: string): category is ValidCategory {
  return VALID_CATEGORIES.includes(category as ValidCategory);
}