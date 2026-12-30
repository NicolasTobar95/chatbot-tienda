/**
 * Unit tests for `src/lib/env.ts`.
 *
 * Spec coverage:
 *   - EPIC2-ENV-001 — Zod-validated env reader; missing keys throw
 *     `ConfigurationError` listing ALL missing keys; all keys present ⇒
 *     `env.GOOGLE_GENERATIVE_AI_API_KEY` is a non-empty string.
 *   - EPIC2-ENV-002 — `.env.example` documents `GOOGLE_GENERATIVE_AI_API_KEY=`
 *     (this test asserts the runtime side; the file-side coverage is checked
 *     via a separate static assertion in the verify phase).
 *
 * Strategy
 * --------
 * `src/lib/env.ts` runs `EnvSchema.parse(process.env)` at module top-level,
 * so the failure mode is "throws during import". Vitest's ESM module cache
 * normally freezes this after the first import — we use `vi.resetModules()`
 * + dynamic `await import("@/lib/env")` so each test re-evaluates the module
 * against the freshly-stubbed environment.
 *
 * `vi.stubEnv()` mutates `process.env` in place, which is exactly what the
 * top-level `EnvSchema.parse(process.env)` call reads — no special hook
 * required.
 *
 * We restore the original env after every test (including the keys we never
 * touched) so a later test in the same file never inherits a leaked stub.
 * The original snapshot is captured in `beforeAll` to keep `beforeEach`
 * idempotent across the file.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ----------------------------------------------------------------------------
// Env reset helpers — must run BEFORE the dynamic import so the module
// re-evaluates against the stubbed values.
// ----------------------------------------------------------------------------

const ORIGINAL_ENV = { ...process.env };

/**
 * Replace `process.env` with exactly the keys in `vars`. Anything in
 * `ORIGINAL_ENV` not listed in `vars` is restored; anything in `vars` set
 * to `undefined` is deleted. This keeps tests hermetic — a missing key in
 * `vars` is genuinely absent, not "inherited from a prior test".
 */
function setEnv(vars: Record<string, string | undefined>): void {
  // Start from a clean slate of test-controlled keys (delete anything we
  // previously stubbed that's not in this call's vars).
  for (const key of Object.keys(process.env)) {
    if (!(key in vars) && ORIGINAL_ENV[key] === undefined) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

/**
 * Dynamic import after resetting the module cache — guarantees the top-level
 * `EnvSchema.parse(process.env)` re-runs against the current `process.env`.
 */
async function loadEnvModule(): Promise<typeof import("@/lib/env")> {
  vi.resetModules();
  return await import("@/lib/env");
}

beforeAll(() => {
  // Snapshot is captured once. `process.env` mutations during tests never
  // leak back into the snapshot because we always read ORIGINAL_ENV (frozen
  // object literal) — see `afterEach` below.
});

beforeEach(() => {
  // Default to a fully-valid env; individual tests override what they need.
  setEnv({
    GOOGLE_GENERATIVE_AI_API_KEY: "test-google-key",
    SUPABASE_URL: "https://abcdefghijkl.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  });
});

afterEach(() => {
  // Reset module cache + restore the original env so the next test starts
  // from the same baseline we captured in `beforeAll`.
  vi.resetModules();
  vi.unstubAllEnvs();
  setEnv({});
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value !== undefined) process.env[key] = value;
  }
});

// ----------------------------------------------------------------------------
// EPIC2-ENV-001 happy path
// ----------------------------------------------------------------------------

describe("env (EPIC2-ENV-001 happy path)", () => {
  it("parses successfully when all four required keys are present", async () => {
    const mod = await loadEnvModule();

    expect(mod.env.GOOGLE_GENERATIVE_AI_API_KEY).toBe("test-google-key");
    expect(mod.env.SUPABASE_URL).toBe("https://abcdefghijkl.supabase.co");
    expect(mod.env.SUPABASE_ANON_KEY).toBe("test-anon-key");
    expect(mod.env.SUPABASE_SERVICE_ROLE_KEY).toBe("test-service-role-key");
  });

  it("exports individual key constants for convenience", async () => {
    const mod = await loadEnvModule();

    expect(mod.GOOGLE_GENERATIVE_AI_API_KEY).toBe(mod.env.GOOGLE_GENERATIVE_AI_API_KEY);
    expect(mod.SUPABASE_URL).toBe(mod.env.SUPABASE_URL);
    expect(mod.SUPABASE_ANON_KEY).toBe(mod.env.SUPABASE_ANON_KEY);
    expect(mod.SUPABASE_SERVICE_ROLE_KEY).toBe(mod.env.SUPABASE_SERVICE_ROLE_KEY);
  });

  it("re-exports the EnvSchema so consumers can introspect or compose it", async () => {
    const mod = await loadEnvModule();
    expect(mod.EnvSchema).toBeDefined();
    // Composing the schema with valid input yields the same object as `env`.
    expect(mod.EnvSchema.parse({
      GOOGLE_GENERATIVE_AI_API_KEY: "k",
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_ANON_KEY: "a",
      SUPABASE_SERVICE_ROLE_KEY: "s",
    })).toEqual({
      GOOGLE_GENERATIVE_AI_API_KEY: "k",
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_ANON_KEY: "a",
      SUPABASE_SERVICE_ROLE_KEY: "s",
    });
  });
});

// ----------------------------------------------------------------------------
// EPIC2-ENV-001 / EPIC2-ENV-002 — failure paths
// ----------------------------------------------------------------------------

describe("env (EPIC2-ENV-001 failure paths)", () => {
  it("throws ConfigurationError when GOOGLE_GENERATIVE_AI_API_KEY is missing", async () => {
    setEnv({ GOOGLE_GENERATIVE_AI_API_KEY: undefined });

    await expect(loadEnvModule()).rejects.toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);
  });

  it("throws ConfigurationError when SUPABASE_SERVICE_ROLE_KEY is missing", async () => {
    setEnv({ SUPABASE_SERVICE_ROLE_KEY: undefined });

    await expect(loadEnvModule()).rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("throws ConfigurationError when SUPABASE_URL is not a valid URL", async () => {
    setEnv({ SUPABASE_URL: "not-a-url" });

    await expect(loadEnvModule()).rejects.toThrow(/SUPABASE_URL/);
  });

  it("throws ConfigurationError when SUPABASE_ANON_KEY is empty", async () => {
    setEnv({ SUPABASE_ANON_KEY: "" });

    await expect(loadEnvModule()).rejects.toThrow(/SUPABASE_ANON_KEY/);
  });

  it("lists ALL missing keys in the error message (spec EPIC2-ENV-001)", async () => {
    // Strip three of the four keys — message must mention each by name.
    setEnv({
      GOOGLE_GENERATIVE_AI_API_KEY: undefined,
      SUPABASE_URL: undefined,
      SUPABASE_SERVICE_ROLE_KEY: undefined,
      SUPABASE_ANON_KEY: "kept-anon",
    });

    let caught: unknown;
    try {
      await loadEnvModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toMatch(/GOOGLE_GENERATIVE_AI_API_KEY/);
    expect(message).toMatch(/SUPABASE_URL/);
    expect(message).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    // The kept key must NOT appear in the missing list.
    expect(message).not.toMatch(/SUPABASE_ANON_KEY/);
  });

  it("the thrown error is a ConfigurationError instance with a clear name", async () => {
    setEnv({ GOOGLE_GENERATIVE_AI_API_KEY: undefined });

    let caught: unknown;
    try {
      await loadEnvModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("ConfigurationError");
  });
});

// ----------------------------------------------------------------------------
// Determinism — EPIC2-ENV-001 NFR: identical env ⇒ identical parsed object.
// ----------------------------------------------------------------------------

describe("env (determinism — EPIC2-ENV-001 NFR)", () => {
  it("two imports of the same env produce structurally equal env objects", async () => {
    const first = await loadEnvModule();
    const second = await loadEnvModule();
    expect(second.env).toEqual(first.env);
  });
});

// ----------------------------------------------------------------------------
// EPIC3-ENV-001 — CRON_SECRET optional at boot, min 32 chars when present.
// ----------------------------------------------------------------------------
//
// Spec coverage: EPIC3-ENV-001 ("EnvSchema extended with CRON_SECRET") and
// EPIC3-ENV-001 scenario "weak secret rejected at boot".
//
// Why `optional()` at boot: the cron endpoint (`/api/cron/archive-sessions`)
// does its own runtime check (EPIC3-CLEAN-003) so a missing secret only
// breaks the cron path, not the whole app. We still enforce min(32) WHEN
// the var is set — short or empty secrets are a deployment bug worth a
// fail-fast at boot, not a silent accept-and-crash-at-runtime.

describe("env (EPIC3-ENV-001 — CRON_SECRET)", () => {
  const VALID_CRON_SECRET = "a".repeat(32); // exactly 32 chars — the boundary
  // Required keys for the schema — we restate them here because the `setEnv`
  // helper only preserves keys that were in ORIGINAL_ENV at module load, and
  // the four required keys are NOT in ORIGINAL_ENV (test runner never sets
  // them). Each CRON_SECRET test re-asserts them so the failure (when it
  // comes) genuinely isolates CRON_SECRET validation.
  const REQUIRED_KEYS = {
    GOOGLE_GENERATIVE_AI_API_KEY: "test-google-key",
    SUPABASE_URL: "https://abcdefghijkl.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  } as const;

  it("parses successfully when CRON_SECRET is a 32+ char string", async () => {
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: VALID_CRON_SECRET });

    const mod = await loadEnvModule();
    expect(mod.env.CRON_SECRET).toBe(VALID_CRON_SECRET);
    // Mirror constant export — same convention as the four pre-existing keys.
    expect(mod.CRON_SECRET).toBe(VALID_CRON_SECRET);
    expect(mod.CRON_SECRET).toBe(mod.env.CRON_SECRET);
  });

  it("accepts CRON_SECRET longer than 32 chars (min is a floor, not a target)", async () => {
    const longer = "x".repeat(64);
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: longer });

    const mod = await loadEnvModule();
    expect(mod.env.CRON_SECRET).toBe(longer);
  });

  it("boot succeeds when CRON_SECRET is absent (optional at boot)", async () => {
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: undefined });

    const mod = await loadEnvModule();
    expect(mod.env.CRON_SECRET).toBeUndefined();
    // Convenience export mirrors the schema — undefined when unset.
    expect(mod.CRON_SECRET).toBeUndefined();
  });

  it("rejects CRON_SECRET shorter than 32 chars (spec: 'short' throws)", async () => {
    // 31 chars — one below the floor.
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: "a".repeat(31) });

    await expect(loadEnvModule()).rejects.toThrow(/CRON_SECRET/);
  });

  it("rejects empty CRON_SECRET (empty string is not 'absent')", async () => {
    // `.optional()` allows `undefined`; an empty string is still a value and
    // must fail the min(32) check. Without this assertion, a deployer who
    // sets `CRON_SECRET=` (empty) would silently boot with no cron guard.
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: "" });

    await expect(loadEnvModule()).rejects.toThrow(/CRON_SECRET/);
  });

  it("CRON_SECRET rejection does not leak the secret value into the error", async () => {
    const weakButMemorable = "hunter2hunter2hunter2hunte"; // 28 chars, recognizable
    setEnv({ ...REQUIRED_KEYS, CRON_SECRET: weakButMemorable });

    let caught: unknown;
    try {
      await loadEnvModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    // Spec NFR: "CRON_SECRET never logged". The error must mention the KEY
    // name so the operator can find it, but never the VALUE.
    expect((caught as Error).message).not.toContain(weakButMemorable);
  });
});
