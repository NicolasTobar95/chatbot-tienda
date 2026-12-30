/**
 * CSV seed pipeline — TASK-EPIC1-002.
 *
 * Reads `datos/productos.csv` (UTF-8), normalizes prices via the
 * `normalizePrice` algorithm, validates each row against `ProductSchema`,
 * and idempotently upserts to Supabase `products` in batches.
 *
 * Spec coverage:
 *   - EPIC1-SEED-001 — UTF-8 CSV read via csv-parse/sync
 *   - EPIC1-SEED-002 — 5 format classes handled by `normalizePrice`
 *   - EPIC1-SEED-003 — Row validation: id in [2,250], precio NaN/<0 rejected,
 *     stock <0 rejected, fecha_ingreso '' → null, duplicate nombres allowed
 *   - EPIC1-SEED-004 — Upsert with `onConflict: 'id'` (idempotent re-runs)
 *   - EPIC1-SEED-005 — Summary report at exit; non-zero exit if validation
 *     errors occurred (canonical 249-row count assertion)
 *
 * Two entry points:
 *   - `seedProducts(rows, options)` — programmatic, takes pre-parsed rows.
 *     Used by `tests/integration/seed-products.test.ts` with a mock client.
 *   - `seedProductsFromCsv(csvPath, options)` — CLI, reads + parses + seeds.
 *
 * Run via: `pnpm tsx scripts/seed-products.ts` (or `node --import tsx ...`).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { ProductSchema, type Product } from "../src/lib/schemas";
import {
  PriceNormalizationError,
  normalizePrice,
} from "../src/lib/price";
import { getServerSupabase } from "../src/lib/supabase";

// ---------------------------------------------------------------------------
// Public types — exported for tests and downstream consumers.
// ---------------------------------------------------------------------------

/**
 * Shape of a single CSV row as parsed by csv-parse. All fields are strings
 * (CSV is text); coercion happens during validation.
 */
export interface CsvProductRow {
  id: string;
  nombre: string;
  categoria: string;
  precio: string;
  stock: string;
  fecha_ingreso: string;
}

/**
 * Minimal Supabase client surface the seed script consumes. Structural
 * typing means we don't pull `@supabase/supabase-js` types into every
 * test file — `as unknown as SupabaseClientLike` at the call site is
 * the only type ceremony needed.
 */
export interface SupabaseClientLike {
  from(table: "products"): {
    upsert(
      rows: Product | readonly Product[],
      opts: { onConflict: string },
    ): Promise<{ data: unknown; error: { message: string } | null }>;
  };
}

/**
 * Skip-reason entry — links a rejected CSV row back to its source line so
 * the operator can fix the catalog or the seed script and re-run.
 */
export interface SkipReason {
  row: number; // 1-indexed, matches CSV line number (header is row 1)
  id?: string; // CSV id cell when present (helps operator locate the row)
  reason: string; // human-readable, e.g. "invalid_precio: ..."
}

/**
 * Seed run summary — matches spec EPIC1-SEED-005.
 */
export interface SeedReport {
  rowsIn: number; // total CSV rows passed in (before validation)
  rowsInserted: number; // rows upserted successfully
  rowsUpdated: number; // 0 today; reserved for future split (see below)
  rowsSkipped: number; // rows rejected by validation (== skipReasons.length)
  skipReasons: SkipReason[];
}

/**
 * Options for `seedProducts` and `seedProductsFromCsv`.
 */
export interface SeedOptions {
  /** Supabase client to use; defaults to `getServerSupabase()`. Tests inject a mock. */
  client?: SupabaseClientLike;
  /** Batch size for upserts. Defaults to 50 per spec EPIC1-SEED NFR. */
  batchSize?: number;
  /** When true, skip the upsert call and only report what would happen. */
  dryRun?: boolean;
}

/**
 * Canonical CSV row count per the spec. The script asserts this at exit so
 * a partial load (e.g. mid-CSV crash) fails loudly.
 */
const CANONICAL_ROW_COUNT = 249;

// ---------------------------------------------------------------------------
// Core API — seedProducts (programmatic, testable).
// ---------------------------------------------------------------------------

/**
 * Validate + upsert a batch of pre-parsed CSV rows.
 *
 * Validation:
 *   1. id parses to integer in [2, 250] (CSV omits id=1 — see TASK-EPIC1-002 brief)
 *   2. precio passes `normalizePrice` (5 format classes)
 *   3. stock parses to non-negative integer in [0, 1000] (mirrors DB CHECK)
 *   4. fecha_ingreso is either empty (→ null) or YYYY-MM-DD (mirrors schema)
 *   5. Full row matches `ProductSchema` (drift prevention)
 *
 * Failures are collected into `skipReasons` (no exceptions thrown for
 * per-row errors) so the operator sees every bad row in one run.
 */
export async function seedProducts(
  rows: readonly CsvProductRow[],
  options: SeedOptions = {},
): Promise<SeedReport> {
  const client = options.client ?? (getServerSupabase() as unknown as SupabaseClientLike);
  const batchSize = options.batchSize ?? 50;
  const dryRun = options.dryRun ?? false;

  const validProducts: Product[] = [];
  const skipReasons: SkipReason[] = [];

  for (let i = 0; i < rows.length; i++) {
    const csvRow = rows[i];
    // Header row is excluded by csv-parse, so i+2 = CSV line number (header + 1-based).
    const lineNo = i + 2;
    if (!csvRow) {
      skipReasons.push({ row: lineNo, reason: "empty row" });
      continue;
    }
    try {
      const product = validateRow(csvRow, lineNo);
      validProducts.push(product);
    } catch (err) {
      skipReasons.push({
        row: lineNo,
        id: csvRow.id || undefined,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Batch upsert — respects request-size limits (spec EPIC1-SEED NFR).
  let rowsInserted = 0;
  let rowsUpdated = 0;
  if (!dryRun && validProducts.length > 0) {
    for (let off = 0; off < validProducts.length; off += batchSize) {
      const batch = validProducts.slice(off, off + batchSize);
      const { error } = await client
        .from("products")
        .upsert(batch, { onConflict: "id" });
      if (error) {
        // Batch-level failure aborts the run — no partial state to recover.
        throw new Error(
          `Upsert failed for batch starting at offset ${off}: ${error.message}`,
        );
      }
      rowsInserted += batch.length;
      // Supabase's `.upsert()` doesn't tell us which rows were INSERT vs
      // UPDATE without a separate `.select()` round-trip. For the MVP
      // we report every upserted row as inserted; `rowsUpdated` stays 0
      // and is reserved for future analytics (e.g. counting diffs via
      // `xmax` from Postgres). The idempotency invariant (EPIC1-SEED-004)
      // is enforced by the canonical count assertion below, not here.
      rowsUpdated += 0;
    }
  }

  return {
    rowsIn: rows.length,
    rowsInserted,
    rowsUpdated,
    rowsSkipped: skipReasons.length,
    skipReasons,
  };
}

// ---------------------------------------------------------------------------
// CLI entry — seedProductsFromCsv (production path).
// ---------------------------------------------------------------------------

/**
 * Read + parse a UTF-8 CSV file, then run `seedProducts`.
 *
 * Encoding: explicitly UTF-8 (spec EPIC1-SEED-001) — opening the file in
 * Excel and re-saving as CP-1252 would corrupt `Tarjetas Gráficas`.
 */
export async function seedProductsFromCsv(
  csvPath: string,
  options: SeedOptions = {},
): Promise<SeedReport> {
  const absolutePath = resolve(csvPath);
  const content = readFileSync(absolutePath, "utf8");
  // csv-parse/sync — design decision #5 (lighter than papaparse).
  const rows = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: false, // we trim ourselves in validateRow so behavior is explicit
  }) as CsvProductRow[];
  return seedProducts(rows, options);
}

// ---------------------------------------------------------------------------
// Internal — row validation.
// ---------------------------------------------------------------------------

/**
 * Validate a single CSV row and return a Product-shaped object. Throws on
 * any validation failure with a descriptive message that goes straight
 * into `skipReasons`.
 */
function validateRow(csvRow: CsvProductRow, lineNo: number): Product {
  const idStr = (csvRow.id ?? "").trim();
  const id = Number.parseInt(idStr, 10);
  if (!Number.isFinite(id) || id < 2 || id > CANONICAL_ROW_COUNT + 1) {
    throw new Error(
      `invalid id (must be integer in [2, ${CANONICAL_ROW_COUNT + 1}]): "${idStr}"`,
    );
  }

  // Price normalization — most common failure source. We tag the failure
  // reason with `invalid_precio:` so the seed report is greppable.
  let precio: number;
  try {
    precio = normalizePrice((csvRow.precio ?? "").trim());
  } catch (err) {
    if (err instanceof PriceNormalizationError) {
      throw new Error(`invalid_precio: ${err.message}`);
    }
    throw err;
  }

  const stockStr = (csvRow.stock ?? "").trim();
  const stock = Number.parseInt(stockStr, 10);
  if (!Number.isFinite(stock) || stock < 0 || stock > 1000) {
    throw new Error(
      `invalid stock (must be integer in [0, 1000]): "${stockStr}"`,
    );
  }

  const fechaRaw = (csvRow.fecha_ingreso ?? "").trim();
  const fecha_ingreso: string | null = fechaRaw === "" ? null : fechaRaw;

  const candidate: Product = {
    id,
    nombre: (csvRow.nombre ?? "").trim(),
    categoria: (csvRow.categoria ?? "").trim(),
    precio,
    stock,
    fecha_ingreso,
  };

  // Schema validation — catches anything we missed (empty nombre, bad
  // fecha format, etc.). Uses safeParse so we can format the issue list
  // into a single descriptive message.
  const result = ProductSchema.safeParse(candidate);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const path = firstIssue?.path.join(".") ?? "(unknown)";
    throw new Error(`schema violation at ${path}: ${firstIssue?.message}`);
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// CLI — when this file is run directly via `tsx scripts/seed-products.ts`.
// ---------------------------------------------------------------------------

/**
 * `import.meta.url` equals the file URL of the entrypoint only when this
 * module is the entrypoint. We compare with `fileURLToPath` to avoid
 * platform-specific path differences (Windows backslashes vs POSIX).
 */
const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMainModule) {
  const csvPath = process.argv[2] ?? "datos/productos.csv";
  seedProductsFromCsv(csvPath)
    .then((report) => {
      // Structured summary on stdout — easy to parse in CI logs.
      console.log(JSON.stringify(report, null, 2));

      // Canonical count assertion — spec EPIC1-SEED-005. Any deviation
      // (e.g. partial load, schema mismatch) fails the run.
      const finalCount = report.rowsInserted + report.rowsUpdated;
      if (finalCount !== CANONICAL_ROW_COUNT) {
        console.error(
          `\nFAIL: canonical row count ${CANONICAL_ROW_COUNT} expected, got ${finalCount}.`,
        );
        process.exit(1);
      }
      if (report.rowsSkipped > 0) {
        console.error(
          `\nFAIL: ${report.rowsSkipped} row(s) skipped — fix catalog or seed script.`,
        );
        process.exit(1);
      }
    })
    .catch((err: unknown) => {
      console.error("\nSeed run failed:", err);
      process.exit(1);
    });
}
