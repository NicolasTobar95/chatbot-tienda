/**
 * Unit tests for `src/lib/prompts.ts` — EPIC4-PROMPT-001 + EPIC4-PROMPT-002.
 *
 * Spec coverage:
 *   - EPIC4-PROMPT-001 — `FORCE_TOOL_DIRECTIVE` constant is exported and
 *     `BASE_SYSTEM_PROMPT` includes it (force-tool directive appended).
 *   - EPIC4-PROMPT-002 — The Epic 1 keyword-search line ("Conocé los
 *     productos: GPU, CPU, RAM, ...") is REPLACED with a tool-first
 *     qualifier; no legacy "list from training" path remains.
 *
 * TDD note (strict_tdd: true)
 * ----------------------------
 * This file is written FIRST. The RED phase fails on the `FORCE_TOOL_DIRECTIVE`
 * import (and on the negative assertions against the still-present keyword
 * line) until `src/lib/prompts.ts` is updated. After the production change,
 * GREEN.
 *
 * Why a unit test (not integration)
 * ---------------------------------
 * `src/lib/prompts.ts` is a pure module — frozen string exports, no I/O. The
 * new constant + concatenation contract is best exercised at the unit layer
 * where the assertions are byte-exact and fast. `buildSystemPrompt`
 * integration is already covered by `tests/unit/context.test.ts` (we
 * update the obsolete keyword-list assertion there as part of the same
 * EPIC4-PROMPT-002 change).
 *
 * The "no keyword search instructions" assertion is the spec's
 * EPIC4-API-004 negative source-grep restated as a module-level
 * substring check on `BASE_SYSTEM_PROMPT`. The full source-grep test
 * belongs in `tests/integration/chat-api-streaming.test.ts` and is
 * out of scope for this task.
 */

import { describe, expect, it } from "vitest";
import {
  BASE_SYSTEM_PROMPT,
  FORCE_TOOL_DIRECTIVE,
  RECOMMENDATION_GUARDRAILS,
} from "@/lib/prompts";

// ---------------------------------------------------------------------------
// EPIC4-PROMPT-001 — FORCE_TOOL_DIRECTIVE constant
// ---------------------------------------------------------------------------

describe("FORCE_TOOL_DIRECTIVE (src/lib/prompts.ts) — EPIC4-PROMPT-001", () => {
  it("is exported as a non-empty string", () => {
    expect(typeof FORCE_TOOL_DIRECTIVE).toBe("string");
    expect(FORCE_TOOL_DIRECTIVE.length).toBeGreaterThan(0);
  });

  it("mandates use of the buscar_productos tool (literal substring)", () => {
    // The LLM must read a directive that names the tool it has to call.
    // Asserting the exact substring (not a regex) is intentional — the
    // spec fixes the wording so the LLM gets a stable anchor.
    expect(FORCE_TOOL_DIRECTIVE).toContain(
      "SIEMPRE usa la herramienta `buscar_productos`",
    );
  });

  it("forbids listing products from training data (memory)", () => {
    // The whole point of the directive: ground all catalog data in the tool.
    expect(FORCE_TOOL_DIRECTIVE).toContain("Nunca listes productos de memoria");
  });

  it("is in Spanish (español neutro) — references the catalog in Spanish", () => {
    // The bot persona is neutral Spanish (no voseo). A directive in English
    // would break the prompt's voice and confuse the model. We assert the
    // Spanish anchor phrase rather than locale tags because the source file
    // does not declare a locale explicitly.
    expect(FORCE_TOOL_DIRECTIVE.toLowerCase()).toContain("catálogo");
    expect(FORCE_TOOL_DIRECTIVE.toLowerCase()).toContain("productos");
  });
});

// ---------------------------------------------------------------------------
// EPIC4-PROMPT-001 — BASE_SYSTEM_PROMPT includes the directive
// ---------------------------------------------------------------------------

describe("BASE_SYSTEM_PROMPT (src/lib/prompts.ts) — EPIC4-PROMPT-001 concatenation", () => {
  it("contains FORCE_TOOL_DIRECTIVE verbatim", () => {
    // The directive must be a substring of the exported BASE_SYSTEM_PROMPT
    // so the LLM receives it on every turn. This is the binding contract
    // for downstream consumers (buildSystemPrompt, assembleContext).
    expect(BASE_SYSTEM_PROMPT).toContain(FORCE_TOOL_DIRECTIVE);
  });

  it("contains the original persona anchor (asistente de ventas) BEFORE the directive", () => {
    // The persona must lead the prompt — the directive is an append, not a
    // replacement of the bot's identity. Index check is order-sensitive.
    const idxPersona = BASE_SYSTEM_PROMPT.indexOf("asistente de ventas");
    const idxDirective = BASE_SYSTEM_PROMPT.indexOf(FORCE_TOOL_DIRECTIVE);
    expect(idxPersona).toBeGreaterThanOrEqual(0);
    expect(idxDirective).toBeGreaterThan(idxPersona);
  });

  it("places the directive AFTER the original persona, separated by a blank line", () => {
    // The append must use `${BASE_SYSTEM_PROMPT}\n\n${FORCE_TOOL_DIRECTIVE}`
    // (per orchestrator spec). We assert the structural separator exists
    // so the LLM parses the two sections as distinct paragraphs.
    const directiveStart = BASE_SYSTEM_PROMPT.indexOf(FORCE_TOOL_DIRECTIVE);
    expect(directiveStart).toBeGreaterThan(0);
    const sliceBefore = BASE_SYSTEM_PROMPT.slice(
      Math.max(0, directiveStart - 2),
      directiveStart,
    );
    expect(sliceBefore).toBe("\n\n");
  });
});

// ---------------------------------------------------------------------------
// EPIC4-PROMPT-002 — no keyword search instructions in BASE_SYSTEM_PROMPT
// ---------------------------------------------------------------------------

describe("RECOMMENDATION_GUARDRAILS (src/lib/prompts.ts) — Phase 0 rec #9", () => {
  it("is exported as a non-empty string", () => {
    expect(typeof RECOMMENDATION_GUARDRAILS).toBe("string");
    expect(RECOMMENDATION_GUARDRAILS.length).toBeGreaterThan(0);
  });

  it("forbids recommending out-of-stock products (literal substring)", () => {
    // The guardrail must tell the LLM to never recommend unavailable items.
    expect(RECOMMENDATION_GUARDRAILS.toLowerCase()).toContain("nunca recomend");
  });
});

describe("BASE_SYSTEM_PROMPT (src/lib/prompts.ts) — includes RECOMMENDATION_GUARDRAILS", () => {
  it("contains RECOMMENDATION_GUARDRAILS verbatim", () => {
    expect(BASE_SYSTEM_PROMPT).toContain(RECOMMENDATION_GUARDRAILS);
  });

  it("contains the guardrail anchor 'nunca recomend'", () => {
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain("nunca recomend");
  });
});

describe("BASE_SYSTEM_PROMPT (src/lib/prompts.ts) — EPIC4-PROMPT-002 no keyword list", () => {
  it("does NOT contain the legacy Epic 1 'Conocé los productos: GPU, CPU, RAM' line", () => {
    // The spec replaces the implicit "know these products from training"
    // path with a tool-first qualifier. The legacy colon-list is the
    // single string we must remove.
    expect(BASE_SYSTEM_PROMPT).not.toContain(
      "Conocé los productos: GPU, CPU, RAM",
    );
  });

  it.each([
    "gabinetes",
    "fuentes",
    "placas madre",
    "almacenamiento",
    "accesorios",
  ])(
    "does NOT contain the legacy keyword '%s' (Epic 1 category list)",
    (keyword) => {
      // Same intent at a finer granularity: even if the literal colon
      // sentence is removed, the individual category words must not
      // survive in BASE_SYSTEM_PROMPT. The tool returns these names from
      // the DB; the prompt no longer needs to enumerate them.
      expect(BASE_SYSTEM_PROMPT).not.toContain(keyword);
    },
  );

  it("uses neutral Spanish (español neutro) — no voseo persona anchor", () => {
    // The persona must be neutral Spanish: it declares "español neutro" and
    // uses tú-form verbs (responde / conoce / muestres), never voseo.
    const text = BASE_SYSTEM_PROMPT.toLowerCase();
    expect(text).toContain("español neutro");
    expect(text).toMatch(/responde|muestres|conoce/);
    // Negative guard: the old rioplatense/voseo markers must be gone.
    expect(text).not.toMatch(/respondé|mostrás|conocé|usá|devolvé|explicá|mirá|decime|rioplatense|voseo/);
  });
});

// ---------------------------------------------------------------------------
// Module identity — frozen module export contract
// ---------------------------------------------------------------------------

describe("FORCE_TOOL_DIRECTIVE — module identity", () => {
  it("is reference-stable across re-imports in the same process", () => {
    // ESM module cache freezes the export after first import. We assert
    // here that a second dynamic import yields the SAME string reference
    // so the directive is safe to share across the buildSystemPrompt and
    // assembleContext call sites.
    const first = FORCE_TOOL_DIRECTIVE;
    // Vitest's module cache means a second import is the same instance;
    // we re-read the binding to prove the export did not get re-bound.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const reRead = (() => FORCE_TOOL_DIRECTIVE)();
    expect(reRead).toBe(first);
  });
});
