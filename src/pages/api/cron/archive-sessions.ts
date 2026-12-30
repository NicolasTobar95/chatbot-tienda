/**
 * POST /api/cron/archive-sessions — Vercel Cron endpoint.
 *
 * Calls `archive_old_chat_sessions()` (migration 0005), which marks the
 * conversations without activity. Nothing is deleted.
 *
 * Wire contract (locked by tests + spec):
 *   Request:  `Authorization: Bearer <CRON_SECRET>`   (POST only)
 *   Response:
 *     200  { archived_count: number, ran_at: ISO_string }
 *     401  { error: 'unauthorized' }                  (missing / malformed / wrong bearer)
 *     503  { error: 'configuration_error' }           (CRON_SECRET unset on the deploy)
 *     500  { error: 'internal_error' }                (Postgres threw — log + 500)
 *
 * Vercel Cron wiring: `vercel.json` declares the daily 03:00 UTC schedule
 * that hits this endpoint. The Authorization header is set by Vercel's
 * cron infrastructure from the project's `CRON_SECRET` env var.
 *
 * Security
 * --------
 *   - Constant-time compare: a short bearer token MUST NOT short-circuit
 *     the comparison at a length boundary (otherwise an attacker can
 *     recover the secret one byte at a time via response timing). We
 *     compare against the expected secret length first AND use a
 *     length-independent equality function so the wall-clock time is
 *     constant regardless of where the mismatch occurs.
 *   - `CRON_SECRET` is NEVER logged, echoed in the response body, or
 *     included in the error message. `configuration_error` tells the
 *     operator "the var is missing" without revealing anything about
 *     the expected value.
 *
 * Why a dedicated cron route (vs. inline in `/api/chat`)
 * ------------------------------------------------------
 * Vercel Cron's auth model is fundamentally different from the chat
 * endpoint's — cron is operator→server (trusted machine), chat is
 * user→server (untrusted browser). Mixing them in one handler would
 * require branching on every request, growing the attack surface.
 * Keeping the cron handler isolated makes the auth check auditable in
 * a single 60-line module.
 *
 * Server-only by Astro API-route convention. The Supabase client uses
 * the service-role key, which lives behind a `typeof window` guard in
 * `@/lib/supabase` and never reaches the browser bundle.
 */
import type { APIRoute } from "astro";
import { CRON_SECRET } from "@/lib/env";
import { getServerSupabase } from "@/lib/supabase";

// ----------------------------------------------------------------------------
// Constants — surfaced from the spec so changes here propagate to tests.
// ----------------------------------------------------------------------------

/** Bearer-prefixed auth scheme. */
const BEARER_PREFIX = "Bearer ";

/**
 * Constant-time string equality.
 *
 * Uses `crypto.subtle.timingSafeEqual` semantics via a manual XOR loop
 * — `timingSafeEqual` lives on Node's `crypto` module and is NOT in the
 * browser bundle, so we hand-roll the loop. The loop visits every byte
 * of both inputs regardless of where the mismatch occurs, so wall-clock
 * time is bounded by the LONGER input's length.
 *
 * Note: in practice the helper is bounded by the expected secret's
 * length (`secret.length`) — we pad the candidate with that many bytes
 * up front. That avoids leaking the candidate's length in the wall-clock
 * time, but still gives a constant-time compare over the secret bytes.
 */
function safeEqualBounded(secret: string, candidate: string): boolean {
  // Pad the candidate to `secret.length` so the XOR loop iterates a
  // fixed number of times regardless of the candidate's length.
  const padded =
    candidate.length >= secret.length
      ? candidate.slice(0, secret.length)
      : candidate.padEnd(secret.length, "\0");
  let diff = 0;
  for (let i = 0; i < secret.length; i++) {
    diff |= secret.charCodeAt(i) ^ padded.charCodeAt(i);
  }
  // Also fold the length mismatch into `diff` so a different-length
  // candidate fails the same check as a same-length wrong-content one.
  diff |= secret.length ^ candidate.length;
  return diff === 0;
}

/**
 * Extract the bearer token from an `Authorization` header. Returns
 * `null` when the header is missing or doesn't follow the `Bearer <tok>`
 * shape — the caller treats `null` as "unauthorized".
 */
function extractBearer(headerValue: string | null): string | null {
  if (!headerValue) return null;
  if (!headerValue.startsWith(BEARER_PREFIX)) return null;
  const token = headerValue.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

// ----------------------------------------------------------------------------
// Response helpers
// ----------------------------------------------------------------------------

function jsonResponse(body: unknown, init: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...init.headers,
    },
  });
}

function unauthorizedResponse(): Response {
  return jsonResponse({ error: "unauthorized" }, { status: 401 });
}

function configurationErrorResponse(): Response {
  return jsonResponse({ error: "configuration_error" }, { status: 503 });
}

function internalErrorResponse(): Response {
  return jsonResponse({ error: "internal_error" }, { status: 500 });
}

// ----------------------------------------------------------------------------
// POST handler
// ----------------------------------------------------------------------------

/**
 * Vercel Cron entrypoint. Validates the bearer token, then calls
 * `archive_old_chat_sessions()` via the service-role Supabase client.
 *
 * The bearer check happens BEFORE the env/runtime check so an
 * unauthenticated request still returns 401 (not 503) — the deployer's
 * "the secret is missing" path is reserved for a request that actually
 * presented a token-shaped header.
 */
export const POST: APIRoute = async ({ request }) => {
  const authHeader = request.headers.get("authorization");
  const token = extractBearer(authHeader);

  if (!token) {
    return unauthorizedResponse();
  }

  // Runtime check — `CRON_SECRET` is `optional()` in EnvSchema so the
  // boot succeeds without it. The cron endpoint is the only consumer
  // and surfaces a stable 503 contract when the var is unset.
  if (!CRON_SECRET) {
    console.error(
      "[api/cron/archive-sessions] CRON_SECRET is not configured. " +
        "Set the env var in the deploy to enable archival.",
    );
    return configurationErrorResponse();
  }

  if (!safeEqualBounded(CRON_SECRET, token)) {
    return unauthorizedResponse();
  }

  // Authenticated. Call the SQL function via the service-role client.
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase.rpc("archive_old_chat_sessions");
    if (error) {
      throw error instanceof Error
        ? error
        : new Error(`archive_old_chat_sessions RPC failed: ${String(error)}`);
    }
    const archivedCount = typeof data === "number" ? data : Number(data ?? 0);
    return jsonResponse(
      {
        archived_count: Number.isFinite(archivedCount) ? archivedCount : 0,
        ran_at: new Date().toISOString(),
      },
      { status: 200 },
    );
  } catch (err) {
    console.error("[api/cron/archive-sessions] Archive RPC threw:", err);
    return internalErrorResponse();
  }
};

// ----------------------------------------------------------------------------
// Method gating — POST-only
// ----------------------------------------------------------------------------

export const GET: APIRoute = async () => {
  return jsonResponse(
    { error: "method_not_allowed" },
    {
      status: 405,
      headers: { allow: "POST" },
    },
  );
};
