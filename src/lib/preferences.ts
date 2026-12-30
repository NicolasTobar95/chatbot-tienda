/**
 * Customer preferences — what the bot remembers between conversations.
 *
 * They belong to the device, not to the conversation. Saving the same `clave`
 * again replaces its value, with an atomic upsert on `(device_id, clave)`.
 */

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Schema — write-side validator
// ---------------------------------------------------------------------------

/**
 * Validates the input shape for `saveUserPreference`. Rejects empty
 * `clave` / empty `valor` (ZodError with path-tagged issues). The helper
 * itself parses against this schema before any DB call, so invalid input
 * produces zero Supabase writes.
 */
export const UserPreferenceWriteSchema = z.object({
  clave: z.string().min(1),
  valor: z.string().min(1),
});

/** Inferred type of `UserPreferenceWriteSchema` — ergonomic for callers. */
export type UserPreferenceWriteInput = z.infer<typeof UserPreferenceWriteSchema>;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Narrow Supabase-like client — only the chain `saveUserPreference` and
 * `getUserPreferences` actually use. Lets the functions be exercised in
 * tests with a small mock instead of dragging in `@supabase/supabase-js`'s
 * generic tree.
 *
 * The real `@supabase/supabase-js` `SupabaseClient` satisfies this same
 * `.from('user_preferences').upsert(...).select().single()` /
 * `.from('user_preferences').select('*').eq(...)` chain, so the functions
 * accept the production client directly (see `src/pages/api/chat.ts`).
 */
export interface PreferencesSupabaseLike {
  from: (table: string) => {
    upsert: (
      payload: Record<string, unknown>,
      options: { onConflict?: string },
    ) => {
      select: () => {
        single: () => Promise<{ data: PreferenceRow | null; error: null }>;
      };
    };
    select: (cols: string) => {
      eq: (
        col: string,
        val: unknown,
      ) => Promise<{ data: PreferenceRow[]; error: null }>;
    };
  };
}

/**
 * What the callers see: without the `id` or the dates of the row.
 */
export interface PreferenceRow {
  device_id: string;
  clave: string;
  valor: string;
}

// ---------------------------------------------------------------------------
// saveUserPreference — UPSERT helper
// ---------------------------------------------------------------------------

/**
 * Validate the input via `UserPreferenceWriteSchema`, then UPSERT the row
 * into `public.user_preferences` on the UNIQUE `(device_id, clave)`
 * constraint. Returns the post-write row projected to
 * `{ device_id, clave, valor }`.
 *
 * Validation is synchronous and runs BEFORE the DB call — invalid input
 * produces zero Supabase writes.
 *
 * Atomicity: the helper delegates INSERT-vs-UPDATE resolution to Postgres
 * via `ON CONFLICT (device_id, clave) DO UPDATE SET valor =
 * EXCLUDED.valor`. There is no read-then-write race: the conflict target
 * is enforced by the unique constraint, and `EXCLUDED.valor` is the new
 * value at the same row.
 */
export async function saveUserPreference(
  supabase: SupabaseClient,
  deviceId: string,
  clave: string,
  valor: string,
): Promise<PreferenceRow> {
  // Validate FIRST — Zod throws ZodError on empty clave / empty valor.
  UserPreferenceWriteSchema.parse({ clave, valor });

  const response = await supabase
    .from("user_preferences")
    .upsert(
      { device_id: deviceId, clave, valor },
      { onConflict: "device_id,clave" },
    )
    .select()
    .single();

  const row = response.data;
  if (!row) {
    // Defensive: Supabase returns data: null only when the upsert fails.
    // The mock surfaces this path via the `error` field; the real client
    // surfaces it via the same shape. We project the error message into
    // a typed throw so callers can distinguish from ZodError.
    throw new Error("saveUserPreference: upsert returned no row");
  }

  // Project to the caller-facing DTO — the helper never leaks DB internals
  // (id, created_at) outside the module boundary.
  return {
    device_id: row.device_id,
    clave: row.clave,
    valor: row.valor,
  };
}

// ---------------------------------------------------------------------------
// getUserPreferences — Read all prefs for a session
// ---------------------------------------------------------------------------

/**
 * Fetch every preference row for the given device and project to a
 * `Record<clave, valor>`. Returns `{}` when the device has no prefs.
 *
 * The projection drops duplicate `clave` collisions silently — the DB's
 * UNIQUE constraint on `(device_id, clave)` makes that impossible in
 * practice, so the projection is defensive only.
 */
export async function getUserPreferences(
  supabase: SupabaseClient,
  deviceId: string,
): Promise<Record<string, string>> {
  const result = await supabase
    .from("user_preferences")
    .select("*")
    .eq("device_id", deviceId);

  const rows = result.data ?? [];
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.clave] = row.valor;
  }
  return map;
}
