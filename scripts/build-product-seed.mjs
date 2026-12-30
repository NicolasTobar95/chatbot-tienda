/**
 * build-product-seed.mjs
 * ----------------------------------------------------------------------------
 * Generates `supabase/migrations/0014_seed_products.sql` from the enriched
 * product CSV. No external dependencies — built-in `fs` only, with a small
 * RFC-4180-flavored, quote-aware CSV parser so fields containing commas
 * (e.g. `descripcion_corta`, `compatibilidad`) are read correctly.
 *
 * Transformations per row:
 *   - especificaciones: pipe-delimited -> Postgres text[] array literal
 *     ARRAY['a','b',...], each element trimmed; single quotes escaped ('
 *     -> '').
 *   - precio:           USD -> CLP. `precio = round(precio_usd * RATE, 2)`.
 *     RATE is a clearly-labeled constant below (CLP per 1 USD). Change it in
 *     ONE place to re-rate the whole catalog.
 *   - rating / garantia_meses: empty -> NULL.
 *   - all text values:  single quotes escaped for safe SQL literals.
 *
 * Output: TRUNCATE ... RESTART IDENTITY; then one INSERT per row.
 * ----------------------------------------------------------------------------
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");

// ===========================================================================
// CLP conversion rate. 1 USD = RATE CLP. Centralized so re-rating is trivial.
// ===========================================================================
const USD_TO_CLP_RATE = 1000;

const CSV_PATH = resolve(
  PROJECT_ROOT,
  "datos",
  "productos_enriquecido.csv",
);
const OUT_PATH = resolve(
  PROJECT_ROOT,
  "supabase",
  "migrations",
  "0014_seed_products.sql",
);

// ---------------------------------------------------------------------------
// Quote-aware CSV parser (RFC 4180: comma-delimited, double-quote encloses
// fields that may contain commas/newlines, doubled "" is an escaped quote).
// ---------------------------------------------------------------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const c = text[i];

    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }

    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\r") {
      i++;
      continue;
    }
    if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
      continue;
    }
    field += c;
    i++;
  }

  // Flush trailing field/row if file does not end with newline.
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// SQL literal helpers
// ---------------------------------------------------------------------------
function sqlText(value) {
  if (value == null || value === "") return "NULL";
  // Escape single quotes by doubling them.
  const escaped = value.replace(/'/g, "''");
  return `'${escaped}'`;
}

function sqlNum(value) {
  if (value == null || value === "") return "NULL";
  return `${value}`;
}

// Pipe-delimited especificaciones -> Postgres text[] array literal.
function sqlTextArray(value) {
  if (value == null || value === "") return "'{}'";
  const parts = value
    .split("|")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => `'${s.replace(/'/g, "''")}'`);
  if (parts.length === 0) return "'{}'";
  return `ARRAY[${parts.join(", ")}]`;
}

// ---------------------------------------------------------------------------
// Read + parse CSV
// ---------------------------------------------------------------------------
const raw = readFileSync(CSV_PATH, "utf8");
const rows = parseCsv(raw);
const header = rows[0].map((h) => h.trim());
const dataRows = rows.slice(1).filter((r) => r.length > 1 || (r.length === 1 && r[0].trim() !== ""));

const col = (name) => header.indexOf(name);

const INSERT_COLUMNS = [
  "sku",
  "nombre",
  "marca",
  "categoria",
  "descripcion",
  "especificaciones",
  "compatibilidad",
  "precio",
  "stock",
  "rating",
  "garantia_meses",
  "recomendado_para",
  "imagen_url",
  "imagen_verificada",
];

const lines = [];
lines.push("-- ============================================================================");
lines.push("-- Migration: 0014_seed_products");
lines.push("-- Change:    Seed enriched product catalog (52 rows) from CSV.");
lines.push("-- Task:      Enriched product CSV load — step 2 (seed).");
lines.push("-- Note:      precio is CLP = round(precio_usd * 1000, 2) (rate const in script).");
lines.push("-- ============================================================================");
lines.push("");
lines.push("TRUNCATE products RESTART IDENTITY;");
lines.push("");

const skipped = [];
for (const r of dataRows) {
  const get = (name) => {
    const idx = col(name);
    return idx >= 0 ? r[idx] : "";
  };

  const sku = get("sku");
  const nombre = get("nombre");
  const marca = get("marca");
  const categoria = get("categoria");
  const descripcion = get("descripcion_corta");
  const especificaciones = get("especificaciones");
  const compatibilidad = get("compatibilidad");
  const precioUsdRaw = get("precio_usd");
  const stockRaw = get("stock");
  const calificacion = get("calificacion");
  const garantia = get("garantia_meses");
  const recomendado = get("recomendado_para");
  const imagenUrl = get("imagen_url");
  const imagenVerif = get("imagen_verificada");

  if (!sku || !nombre) {
    skipped.push(r);
    continue;
  }

  // precio USD -> CLP
  let precioSql = "NULL";
  const usd = parseFloat(precioUsdRaw);
  if (!Number.isNaN(usd)) {
    const clp = Math.round(usd * USD_TO_CLP_RATE * 100) / 100;
    precioSql = clp.toFixed(2);
  }

  const stockSql = sqlNum(stockRaw);
  const ratingSql = sqlNum(calificacion);
  const garantiaSql = sqlNum(garantia);

  const values = [
    sqlText(sku),
    sqlText(nombre),
    sqlText(marca),
    sqlText(categoria),
    sqlText(descripcion),
    sqlTextArray(especificaciones),
    sqlText(compatibilidad),
    precioSql,
    stockSql,
    ratingSql,
    garantiaSql,
    sqlText(recomendado),
    sqlText(imagenUrl),
    sqlText(imagenVerif),
  ].join(", ");

  lines.push(
    `INSERT INTO products (${INSERT_COLUMNS.join(", ")}) VALUES (${values});`,
  );
}

lines.push("");
writeFileSync(OUT_PATH, lines.join("\n"), "utf8");

console.log(`Wrote ${OUT_PATH}`);
console.log(`Data rows parsed: ${dataRows.length}`);
console.log(`Rows written (INSERT): ${dataRows.length - skipped.length}`);
if (skipped.length) {
  console.warn(`SKIPPED ${skipped.length} rows (missing sku/nombre):`, skipped);
}
