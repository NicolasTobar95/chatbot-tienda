/**
 * Unit tests for `src/lib/context.ts` (Epic 3 rewrite).
 *
 * Spec coverage:
 *   - EPIC2-CTX-001 — `buildSystemPrompt` returns a string with all sections
 *     (base persona, datetime, business rules, preferences, history) and
 *     is deterministic.
 *   - EPIC2-CTX-002 — business rules filter by active date range
 *     (vigente_desde <= today <= vigente_hasta; NULL = open-ended).
 *   - EPIC2-CTX-003 — user preferences formatted as key-value pairs
 *     ("Preferencia: clave = valor").
 *   - EPIC2-CTX-004 — datetime in es-CL locale (America/Santiago),
 *     history capped at 20, oldest first.
 *   - EPIC3-RULES-001..005 — typed rules, 4 canonical entries, cap, sentinel,
 *     unknown-clave fallback, empty state (all covered by the loader in
 *     `tests/unit/rules-manifest.test.ts`; here we exercise the prompt-side
 *     assembly).
 *
 * Breaking change vs. Epic 2
 * --------------------------
 * `BuildSystemPromptInput.rules` is now `FormattedRule[]` (was
 * `BusinessRule[]`). The formatter uses the pre-rendered `formatted` field
 * from `loadActiveRules` instead of `JSON.stringify(valor_json)`. Tests
 * inject typed rules; the loader's behavior is covered separately in
 * `rules-manifest.test.ts`.
 *
 * TDD note (strict_tdd: true)
 * ----------------------------
 * The buildSystemPrompt tests inject `FormattedRule[]` directly so the
 * pure-function contract is decoupled from the DB loader. `assembleContext`
 * tests use an in-memory `MockSupabase` that simulates the PostgREST chain.
 */

import { describe, expect, it } from "vitest";
import type { UserPreference } from "@/lib/schemas";
import type { ChatMessageRow } from "@/lib/context";
import type { FormattedRule } from "@/lib/rules-manifest";

// ---------------------------------------------------------------------------
// RED-PHASE IMPORTS — context.ts and the loader below do NOT exist yet in
// their final shape. The new `rules` input is `FormattedRule[]`.
// ---------------------------------------------------------------------------

import {
  buildSystemPrompt,
  loadUserPreferences,
  loadRecentMessages,
  assembleContext,
} from "@/lib/context";
import {
  loadActiveRules,
} from "@/lib/rules-manifest";
import {
  BASE_SYSTEM_PROMPT,
} from "@/lib/prompts";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const SESSION_ID = "session-test-001";
const FIXED_DATETIME = new Date("2026-08-20T15:30:00.000Z");

/** Three canonical typed rules + one unknown clave, for prompt-side tests. */
const SAMPLE_TYPED_RULES: FormattedRule[] = [
  {
    clave: "descuento_porcentaje",
    label: "Descuento porcentual",
    formatted: "Descuento: 15% en Tarjetas Gráficas",
  },
  {
    clave: "envio_gratis_desde",
    label: "Envío gratis",
    formatted: "Envío gratis en compras > $50000",
  },
  {
    clave: "regla_nueva",
    label: "",
    formatted: '{"foo":1,"bar":"baz"}',
  },
];

const SAMPLE_USER_PREFS: UserPreference[] = [
  { id: 10, session_id: SESSION_ID, clave: "tema", valor: "oscuro" },
  { id: 11, session_id: SESSION_ID, clave: "presupuesto_max", valor: "1500000" },
];

function makeMessages(count: number): ChatMessageRow[] {
  const messages: ChatMessageRow[] = [];
  const start = new Date("2026-08-20T10:00:00.000Z").getTime();
  for (let i = 0; i < count; i++) {
    messages.push({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `mensaje ${i}`,
      created_at: new Date(start + i * 60_000).toISOString(),
    });
  }
  return messages;
}

// ===========================================================================
// EPIC2-CTX-001 — buildSystemPrompt structure & determinism
// ===========================================================================

describe("buildSystemPrompt (EPIC2-CTX-001)", () => {
  it("returns a non-empty string", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
  });

  it("includes every required section header", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: SAMPLE_USER_PREFS,
      recentMessages: makeMessages(2),
    });
    expect(out).toContain("## Fecha y hora actual");
    expect(out).toContain("## Reglas de negocio vigentes");
    expect(out).toContain("## Preferencias del cliente");
    expect(out).toContain("## Historial reciente");
  });

  it("starts with the base persona from BASE_SYSTEM_PROMPT", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(out.startsWith(BASE_SYSTEM_PROMPT)).toBe(true);
  });

  it("is deterministic — identical inputs produce byte-identical output", () => {
    const input = {
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: SAMPLE_USER_PREFS,
      recentMessages: makeMessages(3),
    };
    const first = buildSystemPrompt(input);
    const second = buildSystemPrompt(input);
    expect(second).toBe(first);
  });

  it("does not perform I/O or call Date.now() — output is stable across calls", () => {
    const a = new Date("2026-08-20T15:30:00.000Z");
    const b = new Date("2026-08-20T15:30:00.000Z");
    const outA = buildSystemPrompt({
      datetime: a, rules: [], prefs: [], recentMessages: [],
    });
    const outB = buildSystemPrompt({
      datetime: b, rules: [], prefs: [], recentMessages: [],
    });
    expect(outA).toBe(outB);
  });
});

// ===========================================================================
// PC_BUILD — role line + step-by-step build directive
// ===========================================================================

describe("buildSystemPrompt PC_BUILD directive", () => {
  it("emits the PC_BUILD role line and the step-by-step build directive", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
      intent: "PC_BUILD",
    });
    expect(out).toContain("Esta consulta fue clasificada como: PC_BUILD");
    expect(out).toContain("PASO A PASO");
    expect(out).toContain("CPU");
    expect(out).toContain("motherboard");
    expect(out).toContain("compatibilidad");
    expect(out).toContain("view_cart");
    expect(out).toContain("add_to_cart");
    expect(out).toContain("[PROD:<id>]");
  });

  it("does NOT emit the PC_BUILD directive when intent is GENERAL", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
      intent: "GENERAL",
    });
    expect(out).toContain("Esta consulta fue clasificada como: GENERAL");
    expect(out).not.toContain("PASO A PASO");
  });
});

// ===========================================================================
// EPIC3-RULES-001..005 — typed rules formatting (EPIC2-CTX-002 MODIFIED)
// ===========================================================================

describe("buildSystemPrompt rules section (EPIC3-RULES)", () => {
  it("emits each known rule under ## Reglas de negocio vigentes as `- clave: <formatted>`", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: [],
      recentMessages: [],
    });
    // Known rules: line is "- {clave}: {formatted}" where formatted carries
    // the semantic label ("Descuento: 15% en ...").
    expect(out).toContain("- descuento_porcentaje: Descuento: 15% en Tarjetas Gráficas");
    expect(out).toContain("- envio_gratis_desde: Envío gratis en compras > $50000");
  });

  it("emits unknown clave as raw JSON (no label) — forward-compat fallback", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("- regla_nueva: {\"foo\":1,\"bar\":\"baz\"}");
  });

  it("places the empty-state message when no rules are provided", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("(ninguna activa en este momento)");
  });

  it("emits exactly one bullet per rule (no duplicates, no omissions)", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: [],
      recentMessages: [],
    });
    const ruleSection = out.split("## Reglas de negocio vigentes")[1]!.split("##")[0]!;
    const bullets = ruleSection.match(/^-\s+/gm) ?? [];
    expect(bullets).toHaveLength(SAMPLE_TYPED_RULES.length);
  });

  it("does NOT double-print the manifest label (label is metadata only)", () => {
    // `label` lives in FormattedRule for downstream consumers (analytics,
    // grouping); the prompt line carries the rendered `formatted` text, not
    // both `label` AND `formatted`. A naive implementation that joins both
    // would produce "- descuento_porcentaje: Descuento porcentual: Descuento:
    // 15% ..." — which we reject.
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: [],
      recentMessages: [],
    });
    expect(out).not.toContain("Descuento porcentual: Descuento:");
    expect(out).not.toContain("Envío gratis: Envío gratis en");
  });

  it("accepts a FormattedRule[] input (typed — not BusinessRule[])", () => {
    // Compile-time assertion: the input is typed FormattedRule[]. The
    // function's signature MUST reflect that — this test fails to compile
    // if `BuildSystemPromptInput.rules` regresses to `BusinessRule[]`.
    const rules: FormattedRule[] = SAMPLE_TYPED_RULES;
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules,
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("Descuento: 15%");
  });
});

// ===========================================================================
// EPIC3-RULES-003 — cap sentinel rendering
// ===========================================================================
// The sentinel "(mostrando N de M; las más relevantes primero)" is rendered
// by `formatRulesSection` (in context.ts) when totalCount > shownCount.
// `buildSystemPrompt` takes `rules` + `totalCount` so the formatter can
// decide whether to emit the sentinel.

describe("buildSystemPrompt cap sentinel (EPIC3-RULES-003)", () => {
  it("emits the sentinel when totalCount exceeds rules.length", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES, // shown = 3
      totalCount: 25,             // capped from 25
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("(mostrando 3 de 25; las más relevantes primero)");
  });

  it("does NOT emit the sentinel when totalCount === rules.length", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES, // shown = 3
      totalCount: 3,              // exact match
      prefs: [],
      recentMessages: [],
    });
    expect(out).not.toContain("mostrando");
  });

  it("does NOT emit the sentinel when totalCount < rules.length (defensive)", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      totalCount: 1,
      prefs: [],
      recentMessages: [],
    });
    expect(out).not.toContain("mostrando");
  });

  it("places the sentinel inside ## Reglas de negocio vigentes section", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      totalCount: 25,
      prefs: [],
      recentMessages: [],
    });
    const section = out.split("## Reglas de negocio vigentes")[1]!.split("##")[0]!;
    expect(section).toContain("(mostrando 3 de 25; las más relevantes primero)");
  });
});

// ===========================================================================
// EPIC2-CTX-003 — user preferences formatting
// ===========================================================================

describe("buildSystemPrompt user preferences (EPIC2-CTX-003)", () => {
  it("emits each preference as `Preferencia: clave = valor`", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: SAMPLE_USER_PREFS,
      recentMessages: [],
    });
    expect(out).toContain("Preferencia: tema = oscuro");
    expect(out).toContain("Preferencia: presupuesto_max = 1500000");
  });

  it("places the empty-state message when no prefs are provided", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("(cliente nuevo, sin preferencias guardadas)");
  });

  it("emits exactly one line per preference (no duplicates, no omissions)", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: SAMPLE_USER_PREFS,
      recentMessages: [],
    });
    const prefSection = out.split("## Preferencias del cliente")[1]!.split("##")[0]!;
    const lines = prefSection.split("\n").filter((l) => l.startsWith("Preferencia:"));
    expect(lines).toHaveLength(SAMPLE_USER_PREFS.length);
  });
});

// ===========================================================================
// EPIC2-CTX-004 — datetime localization
// ===========================================================================

describe("buildSystemPrompt datetime (EPIC2-CTX-004)", () => {
  it("serializes the datetime in es-CL locale with America/Santiago timezone", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    const reference = FIXED_DATETIME.toLocaleString("es-CL", {
      timeZone: "America/Santiago",
      dateStyle: "full",
      timeStyle: "short",
    });
    expect(reference.length).toBeGreaterThan(0);
    expect(out).toContain(reference);
    expect(out).not.toContain("2026-08-20T15:30:00.000Z");
  });

  it("uses a different rendering for different Date inputs", () => {
    const morning = new Date("2026-08-20T08:00:00.000Z");
    const evening = new Date("2026-08-20T22:00:00.000Z");
    const outMorning = buildSystemPrompt({
      datetime: morning, rules: [], prefs: [], recentMessages: [],
    });
    const outEvening = buildSystemPrompt({
      datetime: evening, rules: [], prefs: [], recentMessages: [],
    });
    expect(outMorning).not.toBe(outEvening);
  });

  it("places the datetime under ## Fecha y hora actual", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    const section = out.split("## Fecha y hora actual")[1]!.split("##")[0]!;
    expect(section.trim().length).toBeGreaterThan(0);
  });
});

// ===========================================================================
// EPIC2-CTX-004 — history cap at 20 + chronological order
// ===========================================================================

describe("buildSystemPrompt history (EPIC2-CTX-004)", () => {
  it("emits each message as `User: contenido` / `Assistant: contenido`", () => {
    const messages: ChatMessageRow[] = [
      { role: "user", content: "hola", created_at: "2026-08-20T10:00:00.000Z" },
      { role: "assistant", content: "buenos días", created_at: "2026-08-20T10:00:05.000Z" },
    ];
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: messages,
    });
    expect(out).toContain("User: hola");
    expect(out).toContain("Assistant: buenos días");
  });

  it("caps the history at 20 lines, oldest first", () => {
    const messages = makeMessages(25);
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: messages,
    });
    const section = out.split("## Historial reciente")[1]!;
    const lines = section
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("User:") || l.startsWith("Assistant:"));
    expect(lines).toHaveLength(20);
    expect(lines[0]).toContain("mensaje 5");
    expect(lines[19]).toContain("mensaje 24");
  });

  it("preserves chronological order (oldest first) for any input order", () => {
    const messages = makeMessages(5);
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: messages,
    });
    const section = out.split("## Historial reciente")[1]!;
    const lines = section
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("User:") || l.startsWith("Assistant:"));
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain("mensaje 0");
    expect(lines[4]).toContain("mensaje 4");
  });

  it("places the empty-state message when there are no messages", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: [],
    });
    expect(out).toContain("(sin mensajes previos)");
  });

  it("reverses input passed in DESC order into chronological output", () => {
    const desc: ChatMessageRow[] = [
      { role: "assistant", content: "ultimo", created_at: "2026-08-20T10:00:30.000Z" },
      { role: "user", content: "penultimo", created_at: "2026-08-20T10:00:20.000Z" },
      { role: "assistant", content: "primero", created_at: "2026-08-20T10:00:10.000Z" },
    ];
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: [],
      prefs: [],
      recentMessages: desc,
    });
    const section = out.split("## Historial reciente")[1]!;
    const lines = section
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("User:") || l.startsWith("Assistant:"));
    expect(lines[0]).toContain("primero");
    expect(lines[2]).toContain("ultimo");
  });
});

// ===========================================================================
// Section ordering — base, datetime, rules, prefs, history (top-to-bottom)
// ===========================================================================

describe("buildSystemPrompt section ordering", () => {
  it("lays out base → datetime → rules → prefs → history in that order", () => {
    const out = buildSystemPrompt({
      datetime: FIXED_DATETIME,
      rules: SAMPLE_TYPED_RULES,
      prefs: SAMPLE_USER_PREFS,
      recentMessages: makeMessages(2),
    });
    const idxBase = out.indexOf(BASE_SYSTEM_PROMPT);
    const idxDt = out.indexOf("## Fecha y hora actual");
    const idxRules = out.indexOf("## Reglas de negocio vigentes");
    const idxPrefs = out.indexOf("## Preferencias del cliente");
    const idxHist = out.indexOf("## Historial reciente");
    expect(idxBase).toBe(0);
    expect(idxDt).toBeGreaterThan(idxBase);
    expect(idxRules).toBeGreaterThan(idxDt);
    expect(idxPrefs).toBeGreaterThan(idxRules);
    expect(idxHist).toBeGreaterThan(idxPrefs);
  });
});

// ===========================================================================
// DB-loader tests — use an in-memory MockSupabase that simulates the
// PostgREST `.from().select().eq().lte().or()` chain. Mirrors the pattern
// from `tests/unit/rules-manifest.test.ts`.
// ===========================================================================

interface PostgrestFilterBuilder {
  eq: (col: string, val: unknown) => PostgrestFilterBuilder;
  lte: (col: string, val: unknown) => PostgrestFilterBuilder;
  gte: (col: string, val: unknown) => PostgrestFilterBuilder;
  is: (col: string, val: unknown) => PostgrestFilterBuilder;
  or: (expr: string) => PostgrestFilterBuilder;
  order: (
    col: string,
    opts?: { ascending?: boolean },
  ) => PostgrestFilterBuilder;
  limit: (n: number) => PostgrestFilterBuilder;
  then: <T>(
    resolve: (v: { data: unknown[]; error: null }) => T,
  ) => Promise<T>;
}

interface MockSupabase {
  from: (table: string) => { select: (_cols: string) => PostgrestFilterBuilder };
}

function createMockSupabase(
  tables: Record<string, Record<string, unknown>[]>,
): MockSupabase {
  function makeBuilder(initialRows: Record<string, unknown>[]): PostgrestFilterBuilder {
    let rows = initialRows.slice();
    const builder: PostgrestFilterBuilder = {
      eq(col, val) { rows = rows.filter((r) => r[col] === val); return builder; },
      lte(col, val) {
        rows = rows.filter((r) => String(r[col] ?? "") <= String(val ?? ""));
        return builder;
      },
      gte(col, val) {
        rows = rows.filter((r) => String(r[col] ?? "") >= String(val ?? ""));
        return builder;
      },
      is(col, val) {
        rows = rows.filter((r) =>
          val === null ? r[col] == null : r[col] === val,
        );
        return builder;
      },
      or(expr) {
        const parts = expr.split(",");
        rows = rows.filter((r) =>
          parts.some((p) => {
            const m = p.match(/^(\w+)\.(\w+)\.(.+)$/);
            if (!m) return false;
            const [, col, op, val] = m as unknown as [string, string, string, string];
            const cell = r[col] as string | null | undefined;
            switch (op) {
              case "is":  return val === "null" ? cell == null : String(cell) === val;
              case "gte": return cell != null && String(cell) >= val;
              case "lte": return cell != null && String(cell) <= val;
              case "eq":  return String(cell) === val;
              default:    return false;
            }
          }),
        );
        return builder;
      },
      order(col, opts) {
        const asc = opts?.ascending ?? true;
        rows = rows.slice().sort((a, b) => {
          const av = a[col] as string;
          const bv = b[col] as string;
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
        return builder;
      },
      limit(n) { rows = rows.slice(0, n); return builder; },
      then(resolve) { return Promise.resolve(resolve({ data: rows, error: null })); },
    };
    return builder;
  }
  return {
    from(table) {
      return { select: (_cols: string) => makeBuilder(tables[table] ?? []) };
    },
  };
}

// ===========================================================================
// EPIC3-RULES-004 — loadActiveRules filters by active date window
// (loader-level coverage; the prompt-side rendering is above)
// ===========================================================================

describe("loadActiveRules (EPIC3-RULES-004)", () => {
  it("returns only rules whose date window covers today", async () => {
    const tables = {
      business_rules: [
        { id: 1, clave: "inactiva", valor_json: {}, descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: null, active: false },
        { id: 2, clave: "futura", valor_json: {}, descripcion: null,
          vigente_desde: "2026-09-01", vigente_hasta: null, active: true },
        { id: 3, clave: "expirada", valor_json: {}, descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: "2026-07-31", active: true },
        { id: 4, clave: "descuento_porcentaje",
          valor_json: { porcentaje: 15, categoria: "GPU" }, descripcion: "vige",
          vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      ],
    };
    const result = await loadActiveRules(
      createMockSupabase(tables) as never,
      "2026-08-20",
    );
    const claves = result.rules.map((r) => r.clave);
    expect(claves).toEqual(["descuento_porcentaje"]);
    expect(result.totalCount).toBe(1);
    expect(result.shownCount).toBe(1);
  });

  it("returns FormattedRule[] with manifest label for known claves", async () => {
    const tables = {
      business_rules: [
        { id: 1, clave: "feriado",
          valor_json: { fecha: "2026-08-15", descripcion: "Independencia" },
          descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      ],
    };
    const result = await loadActiveRules(
      createMockSupabase(tables) as never,
      "2026-08-20",
    );
    expect(result.rules[0]).toEqual<FormattedRule>({
      clave: "feriado",
      label: "Feriado",
      formatted: "Feriado: 2026-08-15 - Independencia",
    });
  });

  it("returns empty array with totalCount=0 when nothing matches", async () => {
    const result = await loadActiveRules(
      createMockSupabase({ business_rules: [] }) as never,
      "2026-08-20",
    );
    expect(result).toEqual({ rules: [], totalCount: 0, shownCount: 0 });
  });
});

// ===========================================================================
// EPIC2-CTX-003 — loadUserPreferences filters by device_id (Phase 5)
// ===========================================================================

describe("loadUserPreferences (EPIC2-CTX-003)", () => {
  it("returns only preferences for the requested device_id", async () => {
    const tables = {
      user_preferences: [
        { id: 1, device_id: SESSION_ID, clave: "tema", valor: "oscuro" },
        { id: 2, device_id: SESSION_ID, clave: "idioma", valor: "es-CL" },
        { id: 3, device_id: "otro-device", clave: "tema", valor: "claro" },
      ],
    };
    const result = await loadUserPreferences(
      createMockSupabase(tables) as never,
      SESSION_ID,
    );
    expect(result).toHaveLength(2);
    expect(result.every((p) => p.device_id === SESSION_ID)).toBe(true);
  });

  it("returns an empty array when the device has no prefs", async () => {
    const tables = {
      user_preferences: [
        { id: 1, device_id: "other", clave: "tema", valor: "oscuro" },
      ],
    };
    const result = await loadUserPreferences(
      createMockSupabase(tables) as never,
      SESSION_ID,
    );
    expect(result).toEqual([]);
  });
});

// ===========================================================================
// EPIC2-CTX-004 — loadRecentMessages caps at 20, reverses order
// ===========================================================================

describe("loadRecentMessages (EPIC2-CTX-004)", () => {
  function seedMessages(count: number, sessionId: string) {
    const messages: Record<string, unknown>[] = [];
    const start = new Date("2026-08-20T10:00:00.000Z").getTime();
    for (let i = 0; i < count; i++) {
      messages.push({
        id: i + 1,
        session_id: sessionId,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `msg-${i}`,
        tokens: null,
        created_at: new Date(start + i * 60_000).toISOString(),
      });
    }
    return messages;
  }

  it("returns at most 20 messages", async () => {
    const result = await loadRecentMessages(
      createMockSupabase({ chat_messages: seedMessages(25, SESSION_ID) }) as never,
      SESSION_ID,
    );
    expect(result).toHaveLength(20);
  });

  it("returns the messages in chronological order (oldest first)", async () => {
    const result = await loadRecentMessages(
      createMockSupabase({ chat_messages: seedMessages(5, SESSION_ID) }) as never,
      SESSION_ID,
    );
    expect(result.map((m) => m.content)).toEqual([
      "msg-0", "msg-1", "msg-2", "msg-3", "msg-4",
    ]);
  });

  it("filters by session_id", async () => {
    const tables = {
      chat_messages: [
        ...seedMessages(3, SESSION_ID),
        ...seedMessages(3, "otra-session").map((m) => ({ ...m, id: (m.id as number) + 100 })),
      ],
    };
    const result = await loadRecentMessages(
      createMockSupabase(tables) as never,
      SESSION_ID,
    );
    expect(result).toHaveLength(3);
    expect(result.every((m) => m.session_id === SESSION_ID)).toBe(true);
  });

  it("returns an empty array when there are no messages", async () => {
    const result = await loadRecentMessages(
      createMockSupabase({ chat_messages: [] }) as never,
      SESSION_ID,
    );
    expect(result).toEqual([]);
  });

  it("honors a custom limit parameter — returns the N most recent chronologically", async () => {
    const result = await loadRecentMessages(
      createMockSupabase({ chat_messages: seedMessages(10, SESSION_ID) }) as never,
      SESSION_ID,
      3,
    );
    expect(result).toHaveLength(3);
    expect(result.map((m) => m.content)).toEqual(["msg-7", "msg-8", "msg-9"]);
  });
});

// ===========================================================================
// assembleContext — orchestration of the three loaders
// ===========================================================================

describe("assembleContext (EPIC3 orchestration)", () => {
  it("produces a complete prompt from rules + prefs + messages", async () => {
    const tables = {
      business_rules: [
        { id: 1, clave: "descuento_porcentaje",
          valor_json: { porcentaje: 20, categoria: "RAM" },
          descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      ],
      user_preferences: [
        { id: 10, device_id: SESSION_ID, clave: "tema", valor: "oscuro" },
      ],
      chat_messages: [],
    };
    const out = await assembleContext(
      createMockSupabase(tables) as never,
      SESSION_ID,
      [],
    );
    expect(typeof out).toBe("string");
    expect(out).toContain(BASE_SYSTEM_PROMPT);
    expect(out).toContain("## Reglas de negocio vigentes");
    expect(out).toContain("- descuento_porcentaje: Descuento: 20% en RAM");
    expect(out).toContain("Preferencia: tema = oscuro");
    // Rules present ⇒ no empty-state message for rules.
    expect(out).not.toContain("(ninguna activa en este momento)");
  });

  it("renders the cap sentinel when loadActiveRules returns more than MAX_RULES_INJECTED", async () => {
    // Seed 25 rules — loader will cap to 20; assembleContext must emit
    // the sentinel via formatRulesSection.
    const rules = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      clave: `regla_${String(i).padStart(3, "0")}`,
      valor_json: { idx: i },
      descripcion: null,
      vigente_desde: "2026-01-01",
      vigente_hasta: null,
      active: true,
    }));
    const tables = {
      business_rules: rules,
      user_preferences: [],
      chat_messages: [],
    };
    const out = await assembleContext(
      createMockSupabase(tables) as never,
      SESSION_ID,
      [],
    );
    expect(out).toContain("(mostrando 20 de 25; las más relevantes primero)");
  });

  it("does NOT render the sentinel when totalCount equals shownCount", async () => {
    const tables = {
      business_rules: [
        { id: 1, clave: "descuento_porcentaje",
          valor_json: { porcentaje: 5, categoria: "GPU" },
          descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      ],
      user_preferences: [],
      chat_messages: [],
    };
    const out = await assembleContext(
      createMockSupabase(tables) as never,
      SESSION_ID,
      [],
    );
    expect(out).not.toContain("mostrando");
  });

  it("emits empty-state messages for both rules and prefs and history on a fresh session", async () => {
    const out = await assembleContext(
      createMockSupabase({
        business_rules: [],
        user_preferences: [],
        chat_messages: [],
      }) as never,
      SESSION_ID,
      [],
    );
    expect(out).toContain("(ninguna activa en este momento)");
    expect(out).toContain("(cliente nuevo, sin preferencias guardadas)");
    expect(out).toContain("(sin mensajes previos)");
  });

  it("renders unknown-clave rules as raw JSON in the assembled prompt", async () => {
    const tables = {
      business_rules: [
        { id: 1, clave: "regla_nueva", valor_json: { x: 1, y: "z" },
          descripcion: null,
          vigente_desde: "2026-01-01", vigente_hasta: null, active: true },
      ],
      user_preferences: [],
      chat_messages: [],
    };
    const out = await assembleContext(
      createMockSupabase(tables) as never,
      SESSION_ID,
      [],
    );
    expect(out).toContain('- regla_nueva: {"x":1,"y":"z"}');
  });
});

// ===========================================================================
// BASE_SYSTEM_PROMPT contract — persona is the literal text from the brief.
//
// EPIC4-PROMPT-002 update (Epic 4, TASK-EPIC4-003): the legacy "Conocé los
// productos: GPU, CPU, RAM, gabinetes, fuentes, placas madre, almacenamiento,
// accesorios." line was REPLACED with a tool-first qualifier. The bot no
// longer enumerates catalog categories from training data — `buscar_productos`
// is the single source of truth. The "voseo persona" test still passes
// because the rest of the persona (Respondé, mostrás, Conocé) is intact.
// ===========================================================================

describe("BASE_SYSTEM_PROMPT (src/lib/prompts.ts)", () => {
  it("is a non-empty Spanish persona in voseo", () => {
    expect(typeof BASE_SYSTEM_PROMPT).toBe("string");
    expect(BASE_SYSTEM_PROMPT.length).toBeGreaterThan(50);
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toContain("asistente");
    expect(BASE_SYSTEM_PROMPT.toLowerCase()).toMatch(/respondé|ayud[áa]|mostr[áa]s|conoc[ée]/);
  });

  it("[EPIC4-PROMPT-002] does NOT enumerate catalog categories from training", () => {
    // The tool-first directive replaces the implicit "know these products"
    // list. Asserting each category is GONE catches both partial removals
    // and accidental re-introductions.
    const text = BASE_SYSTEM_PROMPT.toLowerCase();
    expect(text).not.toContain("gabinetes");
    expect(text).not.toContain("fuentes");
    expect(text).not.toContain("placas madre");
    expect(text).not.toContain("almacenamiento");
    expect(text).not.toContain("accesorios");
    // The original colon-list sentence must be gone as a single string.
    expect(BASE_SYSTEM_PROMPT).not.toContain(
      "Conocé los productos: GPU, CPU, RAM",
    );
  });

  it("[EPIC4-PROMPT-001] contains the FORCE_TOOL_DIRECTIVE anchor", () => {
    // The tool directive must be a substring of the final BASE_SYSTEM_PROMPT
    // (it is concatenated at module init in src/lib/prompts.ts).
    expect(BASE_SYSTEM_PROMPT).toContain(
      "SIEMPRE usa la herramienta `buscar_productos`",
    );
  });
});
