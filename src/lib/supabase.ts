/**
 * Supabase client with the service-role key. Server-only.
 *
 * In demo mode it returns the in-memory database of `@/demo/base`.
 */

// Load `.env` into `process.env` (and validate) before any consumer reads the
// Supabase keys. `getServerSupabase` reads `process.env` directly (below); this
// import guarantees the file-backed env is populated no matter which route
// pulls in the client. Without it, a
// route that imports `@/lib/supabase` but not `@/lib/env` sees empty env.
import "@/lib/env";
import { modoDemo } from "@/demo/activo";
import { crearBaseDemo } from "@/demo/base";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Refuse to load in the browser bundle — the service-role key would leak.
if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/supabase (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

/**
 * Construct (or return cached) Supabase client with the service-role key.
 *
 * Caching matters because `createClient` is non-trivial (token refresh
 * timers, WebSocket setup) and we may call it from many request handlers.
 *
 * Throws if the env vars are missing — a misconfigured deploy should fail
 * loudly at the first DB call rather than silently 401-ing.
 */
let cachedClient: SupabaseClient | null = null;

export function getServerSupabase(): SupabaseClient {
  if (cachedClient) return cachedClient;
  if (modoDemo()) return (cachedClient = crearBaseDemo());

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment. " +
        "Copy .env.example to .env and fill in real values.",
    );
  }

  cachedClient = createClient(url, key, {
    auth: {
      // Server-side client — never persist sessions or auto-refresh tokens.
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedClient;
}

/**
 * Reset the cached client. Useful in tests where the env vars change
 * between cases, and in long-running processes that need to pick up
 * rotated credentials without a restart.
 */
export function resetServerSupabaseCache(): void {
  cachedClient = null;
}

export type { SupabaseClient };
