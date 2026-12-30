/**
 * Unit tests for `src/lib/gemini.ts` — the Google Generative AI provider
 * factory that powers every chat completion in Epic 2.
 *
 * Spec coverage:
 *   - EPIC2-LLM-001 — Provider created with Google AI SDK
 *     (`@ai-sdk/google`'s `createGoogleGenerativeAI`).
 *   - EPIC2-LLM-002 — Model id resolves to `gemini-3.5-flash-lite` (the older model was retired; see src/lib/gemini.ts).
 *   - EPIC2-LLM-003 — API key sourced from validated env
 *     (`@/lib/env`, NOT `process.env` directly).
 *   - EPIC2-LLM-004 — Missing key throws `ConfigurationError` at import
 *     (fail-fast, never reaches the first request).
 *   - EPIC2-LLM-005 — Streaming is exercised in TASK-EPIC2-005's
 *     integration test against the API route; the factory itself does
 *     not call `streamText` (composition lives one layer up). We only
 *     verify that the provider is USABLE for streaming — i.e. it returns
 *     a `LanguageModelV2` whose `specificationVersion` is `v2`
 *     (the version the AI SDK 5.x `streamText` consumer expects).
 *   - EPIC2-LLM-006 — Token-limit enforcement is a property of the
 *     `streamText` call (`maxTokens: 2048`); the factory does not own
 *     this knob. The acceptance criterion is satisfied transitively by
 *     TASK-EPIC2-005's chat-api integration test. We pin the constant
 *     as a re-export from this module so the API route can import it
 *     and we can assert it here.
 *
 * Strategy
 * --------
 * `src/lib/gemini.ts` performs `createGoogleGenerativeAI({...})` at module
 * top-level, and `createGoogleGenerativeAI` reads `process.env` via its
 * own default lookup unless `apiKey` is passed explicitly. We pass
 * `apiKey` explicitly from `@/lib/env`, so the test must:
 *
 * 1. Stub `process.env.GOOGLE_GENERATIVE_AI_API_KEY` + the three Supabase
 *    keys (because `@/lib/env` validates all four).
 * 2. `vi.resetModules()` + dynamic `await import("@/lib/gemini")` so the
 *    module re-evaluates against the freshly-stubbed environment.
 * 3. Assert on `geminiModel.modelId` and `googleProvider` properties.
 *
 * The "missing API key" test deletes `GOOGLE_GENERATIVE_AI_API_KEY` and
 * expects the dynamic import to REJECT with `ConfigurationError` — the
 * same error class `@/lib/env` throws. The factory itself does NOT throw
 * on missing key; the env layer does, and that's the contract: env.ts is
 * the single source of truth for boot-time validation (EPIC2-ENV-001).
 *
 * The provider / model objects returned by `@ai-sdk/google` carry
 * `specificationVersion: 'v2'` (the Vercel AI SDK 5.x model spec). We
 * assert that field to pin the consumer contract that `streamText` in
 * TASK-EPIC2-005 will rely on — without hitting the live API.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ----------------------------------------------------------------------------
// Env reset helpers — identical to `tests/unit/env.test.ts`. Re-declared here
// because the test files are isolated and there is no shared fixture file.
// ----------------------------------------------------------------------------

const ORIGINAL_ENV = { ...process.env };

function setEnv(vars: Record<string, string | undefined>): void {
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
 * Dynamic import after resetting the module cache — guarantees both
 * `gemini.ts` AND its transitive `@/lib/env` import re-evaluate against
 * the stubbed values.
 */
async function loadGeminiModule(): Promise<typeof import("@/lib/gemini")> {
  vi.resetModules();
  return await import("@/lib/gemini");
}

beforeAll(() => {
  // Snapshot captured once; `setEnv` reads ORIGINAL_ENV (frozen literal)
  // so test mutations never leak back into the snapshot.
});

beforeEach(() => {
  // Default to a fully-valid env; failure-path tests override below.
  setEnv({
    GOOGLE_GENERATIVE_AI_API_KEY: "test-google-key",
    SUPABASE_URL: "https://abcdefghijkl.supabase.co",
    SUPABASE_ANON_KEY: "test-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  });
});

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  setEnv({});
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value !== undefined) process.env[key] = value;
  }
});

// ----------------------------------------------------------------------------
// EPIC2-LLM-001 + EPIC2-LLM-002 — happy path
// ----------------------------------------------------------------------------

describe("gemini.ts (EPIC2-LLM-001 + EPIC2-LLM-002 happy path)", () => {
  it("exports a googleProvider created with the @ai-sdk/google SDK", async () => {
    const mod = await loadGeminiModule();

    // The factory must be callable AND carry the Vercel ProviderV2 surface.
    // AI SDK 5.x `streamText` accepts any provider function with that shape.
    expect(mod.googleProvider).toBeDefined();
    expect(typeof mod.googleProvider).toBe("function");
    // ProviderV2 carries `languageModel` as a method on its prototype.
    expect(typeof mod.googleProvider.languageModel).toBe("function");
  });

  it("exports a geminiModel whose modelId is exactly 'gemini-3.5-flash-lite'", async () => {
    const mod = await loadGeminiModule();

    expect(mod.geminiModel).toBeDefined();
    expect(mod.geminiModel.modelId).toBe("gemini-3.5-flash-lite");
  });

  it("geminiModel is a Vercel AI SDK v2 language model (specificationVersion='v2')", async () => {
    const mod = await loadGeminiModule();

    // EPIC2-LLM-005 contract — the API route will feed `geminiModel` to
    // `streamText({model: geminiModel, ...})`. AI SDK 5.x `streamText`
    // requires `specificationVersion: 'v2'`. Pin the contract here so any
    // future bump is caught at the unit level, not mid-stream in prod.
    expect(mod.geminiModel.specificationVersion).toBe("v2");
  });

  it("googleProvider('gemini-2.0-flash') returns a fresh LanguageModelV2 with the same modelId", async () => {
    const mod = await loadGeminiModule();

    // The provider is a callable function. Calling it should produce an
    // independent model handle — useful for TASK-EPIC2-005 if the API
    // route ever wants to switch models per-request (e.g. for retry).
    const other = mod.googleProvider("gemini-2.0-flash");
    expect(other).toBeDefined();
    expect(other.modelId).toBe("gemini-2.0-flash");
    expect(other.specificationVersion).toBe("v2");
  });

  it("geminiModel and a freshly-built model are distinct objects (no shared mutation)", async () => {
    // Triangulation: prove `googleProvider(id)` returns a NEW model
    // handle each call, not a memoised singleton. Important if the
    // route ever wants per-request model settings.
    const mod = await loadGeminiModule();

    const a = mod.googleProvider("gemini-2.0-flash");
    const b = mod.googleProvider("gemini-2.0-flash");
    expect(a).not.toBe(b);
    expect(a.modelId).toBe(b.modelId);
  });
});

// ----------------------------------------------------------------------------
// EPIC2-LLM-003 — API key from validated env (NOT from process.env directly)
// ----------------------------------------------------------------------------

describe("gemini.ts (EPIC2-LLM-003 — API key from validated env)", () => {
  it("reads the API key through @/lib/env (so env validation gates the factory)", async () => {
    // Strongest possible proof: make the Google key VALID in process.env
    // but make SUPABASE_URL INVALID. If the factory bypasses env.ts and
    // reads `process.env.GOOGLE_GENERATIVE_AI_API_KEY` directly, the
    // import succeeds. If it routes through env.ts (which validates all
    // four keys), the import throws `ConfigurationError: SUPABASE_URL`.
    //
    // We use `vi.stubEnv` (NOT the `setEnv` helper) so we mutate only
    // the keys we care about without disturbing the others set up by
    // `beforeEach`. `vi.unstubAllEnvs()` in `afterEach` reverts.
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "would-suffice-if-read-directly");
    vi.stubEnv("SUPABASE_URL", "not-a-valid-url"); // forces env.ts to throw

    let caught: unknown;
    try {
      await loadGeminiModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("ConfigurationError");
    expect((caught as Error).message).toMatch(/SUPABASE_URL/);
    // Critically — the Google key was set, so if the factory had read
    // process.env directly, the import would NOT have thrown. The fact
    // that it threw on SUPABASE_URL proves env.ts is in the chain.
  });

  it("imports cleanly when all four env vars are valid (factory uses env.GOOGLE_GENERATIVE_AI_API_KEY)", async () => {
    // Companion to the test above — confirms the factory initialises
    // without throwing when env.ts validates successfully. Together,
    // these two tests pin EPIC2-LLM-003: the factory depends on the
    // validated env, never on raw process.env.
    const mod = await loadGeminiModule();

    expect(mod.geminiModel).toBeDefined();
    expect(mod.geminiModel.modelId).toBe("gemini-3.5-flash-lite");
  });
});

// ----------------------------------------------------------------------------
// EPIC2-LLM-004 — missing API key throws ConfigurationError
// ----------------------------------------------------------------------------

describe("gemini.ts (EPIC2-LLM-004 — missing API key)", () => {
  it("throws ConfigurationError when GOOGLE_GENERATIVE_AI_API_KEY is missing", async () => {
    setEnv({ GOOGLE_GENERATIVE_AI_API_KEY: undefined });

    let caught: unknown;
    try {
      await loadGeminiModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("ConfigurationError");
    expect((caught as Error).message).toMatch(/GOOGLE_GENERATIVE_AI_API_KEY/);
  });

  it("throws ConfigurationError when GOOGLE_GENERATIVE_AI_API_KEY is the empty string", async () => {
    // Zod's `.min(1)` rejects empty strings — the SDK would otherwise
    // accept them and silently send `x-goog-api-key: ` to the network.
    setEnv({ GOOGLE_GENERATIVE_AI_API_KEY: "" });

    let caught: unknown;
    try {
      await loadGeminiModule();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).name).toBe("ConfigurationError");
  });

  it("the error message includes remediation guidance (no raw stack trace leak)", async () => {
    // EPIC2-LLM-004 acceptance: a missing key surfaces a STRUCTURED error,
    // not a Zod-internal stack trace that would leak secrets. Verify the
    // message names the offending key AND points at `.env`.
    setEnv({ GOOGLE_GENERATIVE_AI_API_KEY: undefined });

    let caught: unknown;
    try {
      await loadGeminiModule();
    } catch (err) {
      caught = err;
    }
    const message = (caught as Error).message;
    expect(message).toMatch(/GOOGLE_GENERATIVE_AI_API_KEY/);
    expect(message).toMatch(/\.env/);
    // The key VALUE must NEVER appear in the message (it was unset, but
    // this also guards against future regressions where an unset value
    // accidentally gets stringified into the error).
    expect(message).not.toMatch(/test-google-key/);
  });
});

// ----------------------------------------------------------------------------
// EPIC2-LLM-005 + EPIC2-LLM-006 — streaming + token-limit contract
// ----------------------------------------------------------------------------

describe("gemini.ts (EPIC2-LLM-005/006 — streaming + token-limit constants)", () => {
  it("re-exports MAX_TOKENS = 2048 as the streaming token budget (EPIC2-LLM-006)", async () => {
    const mod = await loadGeminiModule();

    // TASK-EPIC2-005's API route will import this constant and pass it to
    // `streamText({ model, maxTokens: MAX_TOKENS, ... })`. Pinning the
    // value here guarantees the spec budget (2048) is the single source
    // of truth — the API route cannot drift from it without a failing
    // unit test on this module.
    expect(mod.MAX_TOKENS).toBe(2048);
  });

  it("MAX_TOKENS is a number (so streamText's typed `number` parameter accepts it)", async () => {
    // Triangulation: pin the TYPE, not just the value. If someone refactors
    // the constant to a string (e.g. `MAX_TOKENS = '2048' as const`), the
    // API route's `streamText({ maxTokens: MAX_TOKENS })` would silently
    // accept a wrong type. This assertion catches that at the unit level.
    const mod = await loadGeminiModule();
    expect(typeof mod.MAX_TOKENS).toBe("number");
    expect(Number.isInteger(mod.MAX_TOKENS)).toBe(true);
    expect(mod.MAX_TOKENS).toBeGreaterThan(0);
  });
});
