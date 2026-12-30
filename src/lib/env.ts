/**
 * Environment variables, validated with Zod when the app starts.
 *
 * A misconfigured deploy fails at once, with every missing key in a single
 * message. The demo needs none: it uses fixed values (see `ENV_DEMO`).
 *
 * `ConfigurationError` lets the API tell "the deploy is misconfigured" (503)
 * apart from "the code failed" (500).
 */

import "dotenv/config";
import { z } from "zod";
import { modoDemo } from "@/demo/activo";

/**
 * Thrown by `src/lib/env.ts` when the process environment is missing or
 * has invalid values for the keys declared in `EnvSchema`.
 *
 * Carries every offending key in its message so a deployer can fix the
 * whole `.env` in one pass instead of redeploying after each individual
 * error.
 */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/**
 * Source of truth for every required process-env key.
 *
 * - `GOOGLE_GENERATIVE_AI_API_KEY`: key of the language model. Required
 *   because the API route streams from `@ai-sdk/google` on every request
 *   — a missing key would 503 mid-stream, which is far worse than
 *   failing to boot.
 * - `SUPABASE_URL` / `SUPABASE_ANON_KEY`: required for client + server
 *   Supabase clients.
 * - `SUPABASE_SERVICE_ROLE_KEY`: required by the seed script and the
 *   chat route, which saves the messages.
 * - `CRON_SECRET`: Vercel Cron bearer guard for the archive
 *   endpoint. `optional()` because only the cron route needs it — every
 *   other code path runs fine without. `min(32)` rejects short or
 *   empty secrets at boot so a misconfigured deploy fails loud instead
 *   of silently leaving the cron endpoint wide open. NEVER prefix with
 *   `PUBLIC_` — that ships the secret to the browser bundle.
 *
 * `.url()` on `SUPABASE_URL` catches typos like missing protocol, missing
 * host, or trailing whitespace that would otherwise produce a cryptic
 * `Invalid URL` from `@supabase/supabase-js` deeper in the stack.
 */
export const EnvSchema = z.object({
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  CRON_SECRET: z.string().min(32).optional(),
});

/**
 * Type of the validated env object — exported so consumers can write
 * `function handler(env: Env) { ... }` if they prefer an explicit
 * dependency to the global `env` import.
 */
export type Env = z.infer<typeof EnvSchema>;

/** La demo no usa servicios externos: estos valores solo cumplen la forma pedida. */
const ENV_DEMO = {
  GOOGLE_GENERATIVE_AI_API_KEY: "demo",
  SUPABASE_URL: "http://demo.invalid",
  SUPABASE_ANON_KEY: "demo",
  SUPABASE_SERVICE_ROLE_KEY: "demo",
};

const parsed = EnvSchema.safeParse(modoDemo() ? ENV_DEMO : process.env);
if (!parsed.success) {
  // Pull every offending key out of the ZodError. Zod emits one issue
  // per failing field, so a deploy missing three keys gets all three
  // names in the message.
  const offendingKeys = Array.from(
    new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "<unknown>"))),
  ).sort();

  throw new ConfigurationError(
    `Missing required env var(s): ${offendingKeys.join(", ")}. ` +
      `Copy .env.example to .env and fill in real values.`,
  );
}

/**
 * Validated env object — safe to import anywhere after the parse above
 * succeeds. Mutations on this object would be visible to every consumer
 * (it is module-level), so we freeze it to surface accidental writes
 * during dev.
 */
export const env: Readonly<Env> = Object.freeze(parsed.data);

// ----------------------------------------------------------------------------
// Individual key exports — convenience re-exports for callers that want a
// single import (`import { GOOGLE_GENERATIVE_AI_API_KEY } from "@/lib/env"`)
// instead of dotting through `env.X`. These mirror the `Env` shape exactly
// and are typed as the same readonly strings, so `tsc --strict` catches any
// drift between the schema and the named exports at compile time.
// ----------------------------------------------------------------------------

export const GOOGLE_GENERATIVE_AI_API_KEY: string = env.GOOGLE_GENERATIVE_AI_API_KEY;
export const SUPABASE_URL: string = env.SUPABASE_URL;
export const SUPABASE_ANON_KEY: string = env.SUPABASE_ANON_KEY;
export const SUPABASE_SERVICE_ROLE_KEY: string = env.SUPABASE_SERVICE_ROLE_KEY;

/**
 * Vercel Cron bearer secret.
 *
 * `undefined` when unset (the schema declares it optional). The cron
 * endpoint at `/api/cron/archive-sessions` validates presence at
 * runtime and returns 503 `configuration_error` if missing. Typed as
 * `string | undefined` so callers MUST handle the missing case — that
 * forces an explicit runtime check instead of a silent `"undefined"`
 * bearer compare.
 */
export const CRON_SECRET: string | undefined = env.CRON_SECRET;
