/**
 * Context assembly — builds the instructions the model receives in each turn.
 *
 * Order of the sections:
 *   1. Persona and how to answer (`BASE_SYSTEM_PROMPT`)
 *   2. Detected intent
 *   3. Current date and time (Chile)
 *   4. Active business rules
 *   5. Saved customer preferences
 *   6. Recent messages, oldest first
 *   7. Conversation state
 *
 * `buildSystemPrompt` is pure: the same input always gives the same text, so
 * it is tested without network. `assembleContext` loads the data and calls it.
 */

import type {
  BusinessRule,
  UserPreference,
} from "@/lib/schemas";
import type { Intent } from "@/lib/intent";
import type { ConversationState } from "@/lib/conversation-state";
import {
  BASE_SYSTEM_PROMPT,
  DATETIME_LOCALE,
  DATETIME_TIMEZONE,
  EMPTY_HISTORY_NOTICE,
  EMPTY_PREFS_NOTICE,
  EMPTY_RULES_NOTICE,
  MAX_RECENT_MESSAGES,
} from "@/lib/prompts";
import {
  loadActiveRules,
  type FormattedRule,
  type RulesSupabaseLike,
} from "@/lib/rules-manifest";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Shape of a `chat_messages` DB row as returned by `loadRecentMessages`.
 * Mirrors the migration's columns (id, session_id, role, content, tokens,
 * created_at). All fields beyond `role` and `content` are optional so
 * partial mocks in tests can omit them — only the two used by the prompt
 * formatter are mandatory.
 *
 * This is intentionally separate from `Message` (the UI shape in
 * `schemas.ts`) because the loader is a server-side concern; the UI
 * formatter never sees the row's `tokens` or `session_id`.
 */
export interface ChatMessageRow {
  id?: number;
  session_id?: string;
  role: "user" | "assistant";
  content: string;
  tokens?: number | null;
  created_at?: string;
}

/**
 * Parameters accepted by `buildSystemPrompt`. All fields are required unless
 * explicitly noted — defaults would force a second code path through the
 * function and weaken the purity guarantee.
 *
 * `base` defaults to `BASE_SYSTEM_PROMPT` for ergonomics; tests can still
 * pass a custom base string to exercise the formatting logic in isolation.
 *
 * `rules` is `FormattedRule[]` — the rule has already
 * been rendered through `RULES_MANIFEST` by `loadActiveRules`. The
 * formatter just emits `- {clave}: {formatted}` per rule.
 *
 * `totalCount` is the UN-CAPPED count of active rules (from
 * `loadActiveRules.totalCount`). When it exceeds `rules.length`, the
 * formatter emits the cap sentinel
 * "(mostrando {shown} de {total}; las más relevantes primero)".
 * Defaults to `rules.length` for callers that bypass the loader (tests,
 * future callers that pre-trim rules themselves).
 */
export interface BuildSystemPromptInput {
  /** Persona prefix. Defaults to the literal `BASE_SYSTEM_PROMPT`. */
  base?: string;
  /** Current time. MUST be injected (no `Date.now()` inside). */
  datetime: Date;
  /**
   * Typed rules — already rendered through `RULES_MANIFEST` by the loader.
   * Each entry has `clave`, `label` (manifest label, metadata only), and
   * `formatted` (the rendered prompt line).
   */
  rules: FormattedRule[];
  /**
   * Total active rules before capping. Defaults to `rules.length`. When
   * `totalCount > rules.length`, the cap sentinel is emitted in the section.
   */
  totalCount?: number;
  /** User preferences for the active session. */
  prefs: UserPreference[];
  /**
   * Last N messages (the loader already applies the cap + DESC→ASC reversal).
   * Accepts either ASC or DESC; the formatter normalizes to ASC.
   */
  recentMessages: ChatMessageRow[];
  /**
   * Detected intent for the current turn (see `@/lib/intent`). When
   * provided, `buildSystemPrompt` injects a `## Rol / intención detectada`
   * section so the model stays inside the detected role. Optional so the
   * formatter remains backward-compatible with callers that don't classify.
   */
  intent?: Intent;
  /**
   * Saved conversation state (intent/state/stage). When provided,
   * `buildSystemPrompt` injects a `## Estado de la conversación` section so the
   * model sees the accumulated machine state without re-reading history.
   * Optional so existing 4-arg callers keep working unchanged.
   */
  conversationState?: ConversationState;
}

/**
 * Minimal subset of the Supabase client surface we depend on. Defined here
 * (instead of importing the full `@supabase/supabase-js` type) so the
 * loader functions can be exercised in tests with a 30-line mock that
 * implements just the chain we actually use.
 */
export interface SupabaseLike {
  from: (table: string) => {
    select: (cols: string) => unknown;
  };
}

// ---------------------------------------------------------------------------
// buildSystemPrompt — PURE
// ---------------------------------------------------------------------------

/**
 * Compose the final system prompt.
 *
 * Pure function: no I/O, no `Date.now()`, no module-level mutation. Same
 * input ⇒ byte-identical output. The persona prefix comes from the
 * imported `BASE_SYSTEM_PROMPT` constant unless overridden.
 */
export function buildSystemPrompt(input: BuildSystemPromptInput): string {
  const base = input.base ?? BASE_SYSTEM_PROMPT;
  const datetimeLine = formatDatetime(input.datetime);
  const rulesSection = formatRulesSection(
    input.rules,
    input.totalCount ?? input.rules.length,
  );
  const prefsSection = formatPrefsSection(input.prefs);
  const historySection = formatHistorySection(input.recentMessages);

  // When an intent was classified, inject the detected-role
  // section right after the persona block (before datetime) so the model
  // reads the role framing early. The section is omitted entirely when no
  // intent is supplied, keeping the formatter deterministic per call.
  const sections: string[] = [base];
  if (input.intent) {
    sections.push(
      "",
      "## Rol / intención detectada",
      `Esta consulta fue clasificada como: ${input.intent}. Actuá dentro de ese rol.`,
    );
    if (input.intent === "GENERAL") {
      sections.push(
        "Esta es una consulta GENERAL: respondé de forma clara y útil como asistente de la tienda (hardware de PC). Si es educativa, explicá y guiá; no busques en el catálogo salvo que el cliente pida un producto específico por nombre.",
      );
    } else if (input.intent === "PC_BUILD") {
      sections.push(
        "El cliente quiere armar una PC COMPLETA. Guialo PASO A PASO, un componente a la vez, en este orden: CPU → motherboard → RAM → almacenamiento → fuente → gabinete → GPU.\n" +
          "ACCIÓN OBLIGATORIA: para el componente del paso actual, llamá SIEMPRE a `buscar_productos` y mostrá los productos reales del catálogo con el marcador `[PROD:<id>]`. NUNCA digas que vas a mostrar opciones sin llamar la herramienta. Si el cliente ya dio (o no especificó) presupuesto y uso, empezá YA a buscar y mostrar; no prolongues las preguntas.\n" +
          "Para elegir, leé el campo `compatibilidad` de cada resultado y razoná la compatibilidad con lo ya elegido (socket de CPU vs. motherboard, tipo de RAM DDR4/DDR5, vatios de fuente vs. consumo, factor de forma del gabinete, largo de la GPU).\n" +
          "Revisa el carrito con `view_cart` para no repetir un componente ya agregado. Pide confirmación antes de `add_to_cart`; al confirmar, agregalo y pasá al siguiente slot compatible.\n" +
          "Después de usar `buscar_productos`, SIEMPRE terminá con texto presentando cada producto con `[PROD:<id>]` (1-2 frases por producto) y una pregunta de seguimiento con `[CIERRE]`. No termines sin texto.",
      );
    }
  }
  sections.push(
    "",
    "## Fecha y hora actual",
    datetimeLine,
    "",
    "## Reglas de negocio vigentes",
    rulesSection,
    "",
    "## Preferencias del cliente",
    prefsSection,
    "",
    "## Historial reciente",
    historySection,
    "",
  );

  // When a persisted conversation state is supplied, append a
  // compact "Estado de la conversación" section after the history so the
  // model reads the accumulated machine state (intent/stage/data) without
  // re-interpreting the whole transcript. Omitted when absent.
  if (input.conversationState) {
    sections.push(
      "",
      "## Estado de la conversación",
      formatConversationState(input.conversationState),
    );
  }

  return sections.join("\n");
}

/**
 * Format a Date in Chile full-date / short-time at the Santiago
 * timezone. Hoisted as a helper so the production call site reads cleanly
 * and the test for `toLocaleString` is local to one function.
 */
function formatDatetime(datetime: Date): string {
  return datetime.toLocaleString(DATETIME_LOCALE, {
    timeZone: DATETIME_TIMEZONE,
    dateStyle: "full",
    timeStyle: "short",
  });
}

/**
 * Serialize the typed rules as one `- clave: <formatted>` bullet per rule.
 *
 * Each `FormattedRule` has already been rendered through `RULES_MANIFEST`
 * by `loadActiveRules` — known claves carry their semantic format
 * (e.g. "Descuento: 15% en GPUs"); unknown claves fall through to raw
 * JSON (forward-compat). The formatter just emits `- {clave}: {formatted}`.
 *
 * When `totalCount > rules.length` (the loader capped the result at
 * `MAX_RULES_INJECTED = 20`), the cap sentinel
 * `(mostrando N de M; las más relevantes primero)` is appended so the LLM
 * has explicit context that more rules exist beyond the rendered window.
 *
 * Empty input ⇒ the sentinel `EMPTY_RULES_NOTICE` so the LLM has explicit
 * context ("none active right now") rather than a missing section.
 */
function formatRulesSection(rules: FormattedRule[], totalCount: number): string {
  if (rules.length === 0) return EMPTY_RULES_NOTICE;
  const lines = rules.map((rule) => `- ${rule.clave}: ${rule.formatted}`);
  if (totalCount > rules.length) {
    lines.push(
      `(mostrando ${rules.length} de ${totalCount}; las más relevantes primero)`,
    );
  }
  return lines.join("\n");
}

/**
 * Serialize the prefs as one `Preferencia: clave = valor` line per pref.
 * Empty input ⇒ the sentinel `EMPTY_PREFS_NOTICE`.
 */
function formatPrefsSection(prefs: UserPreference[]): string {
  if (prefs.length === 0) return EMPTY_PREFS_NOTICE;
  return prefs
    .map((pref) => `Preferencia: ${pref.clave} = ${pref.valor}`)
    .join("\n");
}

/**
 * Serialize history as `User: <content>` / `Assistant: <content>` lines,
 * oldest first, capped at `MAX_RECENT_MESSAGES`. The brief format reads
 * more naturally to the LLM than the spec's `[role] content` form, while
 * still preserving role identity and chronological order.
 *
 * The function accepts the input in either ASC or DESC order — callers
 * passing the natural PostgREST DESC shape (from `loadRecentMessages`'s
 * underlying `.order('created_at', { ascending: false })`) get the same
 * output as callers passing the already-reversed ASC shape. We detect the
 * direction by comparing the first and last timestamps; equal timestamps
 * fall back to a no-op (already in order, no-op wins for the tie).
 */
function formatHistorySection(messages: ChatMessageRow[]): string {
  const chronological = normalizeToAsc(messages);
  const window = chronological.slice(-MAX_RECENT_MESSAGES);
  if (window.length === 0) return EMPTY_HISTORY_NOTICE;
  return window
    .map((message) => {
      const roleLabel =
        message.role === "user"
          ? "User"
          : message.role === "assistant"
            ? "Assistant"
            : message.role;
      return `${roleLabel}: ${message.content}`;
    })
    .join("\n");
}

/**
 * Normalize the input to ASC order by `timestamp`. Accepts both ASC and
 * DESC inputs (the natural shapes the callers can produce). Single-element
 * and empty inputs are returned unchanged.
 */
function normalizeToAsc(messages: ChatMessageRow[]): ChatMessageRow[] {
  if (messages.length < 2) return messages.slice();
  const firstTs = String(messages[0]!.created_at ?? "");
  const lastTs = String(messages[messages.length - 1]!.created_at ?? "");
  return firstTs > lastTs ? messages.slice().reverse() : messages.slice();
}

/**
 * Serialize the conversation state into neutral-Spanish labels:
 * "Intención", "Etapa", "Datos". Intent renders as the enum value (or "—"
 * when null); stage renders as-is; the `state` record renders one
 * `clave = valor` line per key. Compact — no empty lines between fields.
 */
function formatConversationState(state: ConversationState): string {
  const intentLabel = state.intent ?? "—";
  const lines = [
    `Intención: ${intentLabel}`,
    `Etapa: ${state.stage}`,
    "Datos:",
  ];
  const entries = Object.entries(state.state);
  if (entries.length === 0) {
    lines.push("(sin datos acumulados)");
  } else {
    for (const [key, value] of entries) {
      lines.push(`- ${key} = ${formatStateValue(value)}`);
    }
  }
  return lines.join("\n");
}

/**
 * Render a single `state` value. Arrays print as comma-separated; objects
 * print as compact JSON; scalars print via String. Keeps the data block
 * readable for the LLM without dumping raw JSON by default.
 */
function formatStateValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((v) => String(v)).join(", ");
  }
  if (value !== null && typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// DB loaders — IMPURE
// ---------------------------------------------------------------------------

/**
 * Fetch the currently-active business rules.
 *
 * "Active" means: `active = true` AND `vigente_desde <= today` AND
 * (`vigente_hasta IS NULL` OR `vigente_hasta >= today`). The session_id
 * parameter is accepted for API symmetry with `loadUserPreferences`; rules
 * are global config, not per-session.
 *
 * `today` is injectable so tests can pin the date window without freezing
 * the clock. Defaults to today in Chile so a rule whose
 * `vigente_hasta = today` is treated as still active.
 */
export async function loadBusinessRules(
  supabase: SupabaseLike,
  _sessionId: string,
  today?: string,
): Promise<BusinessRule[]> {
  const todayArg = today ?? todayInChile();
  const query = supabase
    .from("business_rules")
    .select("*") as unknown as BusinessRuleFilterBuilder;
  const result = await query
    .eq("active", true)
    .lte("vigente_desde", todayArg)
    .or(`vigente_hasta.is.null,vigente_hasta.gte.${todayArg}`);
  return (result.data ?? []) as BusinessRule[];
}

/**
 * Fetch the user preferences for the given device.
 *
 * Preferences are keyed by `device_id` — a stable
 * browser identity — NOT the rotating `session_id`, so the bot can recall a
 * customer's durable prefs in later sessions on the same browser. Anonymous
 * requests with no `device_id` have no prefs; the loader returns `[]` in
 * that case.
 */
export async function loadUserPreferences(
  supabase: SupabaseLike,
  deviceId: string,
): Promise<UserPreference[]> {
  const query = supabase
    .from("user_preferences")
    .select("*") as unknown as UserPreferenceFilterBuilder;
  const result = await query.eq("device_id", deviceId);
  return (result.data ?? []) as UserPreference[];
}

/**
 * Fetch the most recent messages for the session, capped at `limit`
 * (default `MAX_RECENT_MESSAGES = 20`) and reversed to chronological order
 * (oldest first) so callers can hand the result straight to
 * `buildSystemPrompt`.
 */
export async function loadRecentMessages(
  supabase: SupabaseLike,
  sessionId: string,
  limit: number = MAX_RECENT_MESSAGES,
): Promise<ChatMessageRow[]> {
  const query = supabase
    .from("chat_messages")
    .select("*") as unknown as ChatMessageFilterBuilder;
  const result = await query
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(limit);
  const rows = (result.data ?? []) as ChatMessageRow[];
  // DESC → ASC for chronological rendering.
  return rows.slice().reverse();
}

// ---------------------------------------------------------------------------
// Internal Supabase-chain types — narrow enough to type-check against the
// real client AND to mock without dragging in `@supabase/supabase-js`'s
// generics. The cast happens at the boundary (`as unknown as XBuilder`)
// so the rest of each loader reads like normal typed code.
// ---------------------------------------------------------------------------

interface BuilderResponse<TData> {
  data: TData;
  error: null;
}

interface BusinessRuleFilterBuilder {
  eq: (col: string, val: unknown) => BusinessRuleFilterBuilder;
  lte: (col: string, val: unknown) => BusinessRuleFilterBuilder;
  or: (expr: string) => Promise<BuilderResponse<BusinessRule[]>>;
}
interface UserPreferenceFilterBuilder {
  eq: (col: string, val: unknown) => Promise<BuilderResponse<UserPreference[]>>;
}
interface ChatMessageFilterBuilder {
  eq: (col: string, val: unknown) => ChatMessageFilterBuilder;
  order: (
    col: string,
    opts?: { ascending?: boolean },
  ) => ChatMessageFilterBuilder;
  limit: (n: number) => Promise<BuilderResponse<ChatMessageRow[]>>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Today's date in Chile, formatted as `YYYY-MM-DD` to match the
 * `date` columns on `business_rules`. We deliberately compute the date in
 * Chilean time rather than UTC so a rule that expires "today" is
 * treated as still active until the local day ends.
 */
function todayInChile(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: DATETIME_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA yields `YYYY-MM-DD` natively.
  return formatter.format(new Date());
}

// ---------------------------------------------------------------------------
// Orchestration — the ONE impure entrypoint for downstream callers.
// ---------------------------------------------------------------------------

/**
 * Orchestrate the loaders and produce the final system prompt.
 *
 * `recentMessages` comes from the caller, which already loaded it to classify
 * the intent. The rules and the preferences are loaded in parallel.
 */
export async function assembleContext(
  supabase: SupabaseLike,
  deviceId: string | null,
  recentMessages: ChatMessageRow[],
  intent?: Intent,
  conversationState?: ConversationState,
): Promise<string> {
  const [{ rules, totalCount }, prefs] = await Promise.all([
    loadActiveRules(supabase as unknown as RulesSupabaseLike),
    loadUserPreferences(supabase, deviceId ?? ""),
  ]);

  return buildSystemPrompt({
    base: BASE_SYSTEM_PROMPT,
    datetime: new Date(),
    rules,
    totalCount,
    prefs,
    recentMessages,
    intent,
    conversationState,
  });
}
