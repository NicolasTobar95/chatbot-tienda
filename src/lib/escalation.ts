/**
 * Human escalation — executor of `request_human_agent`.
 *
 * Saves a summary of the case in `public.escalations` and returns the message
 * for the customer. The server adds who is asking; the model only describes the
 * case.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  RequestHumanAgentInputSchema,
  type RequestHumanAgentInput,
} from "@/lib/schemas";

// Same guard as `src/lib/products.ts` / `src/lib/supabase.ts` — refuse to
// load in a browser bundle where the service-role key would leak.
if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/escalation (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

/** Lifecycle of an escalation row. Only 'open' is written by this MVP. */
export type EscalationStatus = "open" | "in_progress" | "resolved";

/**
 * The projected escalation record returned to callers. Mirrors the DB row
 * minus auto-generated internals (`id`, `created_at`) — same projection
 * discipline as `PreferenceRow` in `@/lib/preferences`.
 */
export interface EscalationRecord {
  session_id: string;
  device_id: string | null;
  customer: Record<string, unknown>;
  intent: string;
  summary: string;
  order_id: string | null;
  actions_already_taken: string[];
  status: EscalationStatus;
}

/**
 * Clean handoff message returned by the tool on success. Neutral Spanish
 * (no voseo): acknowledges the escalation and tells the customer a human
 * will follow up.
 */
export const HANDOFF_MESSAGE =
  "He registrado tu caso y lo he derivado a un agente humano de nuestro equipo. " +
  "Una persona revisará la conversación y se pondrá en contacto contigo para continuar " +
  "con la resolución. Gracias por tu paciencia.";

/**
 * Success result the tool returns to the LLM. The model relays `message`
 * (verbatim preferred); `escalated: true` lets downstream logic detect the
 * handoff deterministically.
 */
export interface HandoffResult {
  escalated: true;
  message: string;
}

/**
 * Narrow Supabase-like client — only the chain `createEscalation` uses.
 * The real `SupabaseClient` satisfies `.from('escalations').insert(payload)
 * .select().single()`, mirroring the mock-friendly pattern of
 * `PreferencesSupabaseLike` in `@/lib/preferences`.
 */
export interface EscalationsSupabaseLike {
  from: (table: string) => {
    insert: (payload: Record<string, unknown>) => {
      select: () => {
        single: () => Promise<{ data: EscalationRowLoose | null; error: unknown }>;
      };
    };
  };
}

/** Loose DB-row shape — may carry auto-generated columns beyond the DTO. */
interface EscalationRowLoose {
  session_id: string;
  device_id: string | null;
  customer: Record<string, unknown>;
  intent: string;
  summary: string;
  order_id: string | null;
  actions_already_taken: string[];
  status: string;
  id?: number;
  created_at?: string;
  [key: string]: unknown;
}

/**
 * Validate the input via `RequestHumanAgentInputSchema`, then INSERT one
 * row into `public.escalations` with status 'open'. Returns the projected
 * `EscalationRecord`.
 *
 * Validation runs BEFORE the DB call — invalid input produces zero writes
 * (same boundary discipline as `saveUserPreference`). Infrastructure
 * errors propagate so the chat route's tool `execute` can catch them and
 * return a clear message instead of breaking the SSE stream.
 */
export async function createEscalation(
  supabase: SupabaseClient,
  sessionId: string,
  deviceId: string | null,
  input: RequestHumanAgentInput,
): Promise<EscalationRecord> {
  // Defensive boundary — invalid input throws here, zero DB work happens.
  const parsed = RequestHumanAgentInputSchema.parse(input);

  const customer: Record<string, unknown> = {
    session_id: sessionId,
    device_id: deviceId,
  };
  if (parsed.customer_details != null) {
    customer.details = parsed.customer_details;
  }

  const payload = {
    session_id: sessionId,
    device_id: deviceId,
    customer,
    intent: parsed.intent,
    summary: parsed.summary,
    order_id: parsed.order_id ?? null,
    actions_already_taken: parsed.actions_already_taken,
    status: "open" satisfies EscalationStatus,
  };

  const response = await supabase.from("escalations").insert(payload).select().single();

  const row = response.data;
  if (!row) {
    throw new Error("createEscalation: insert returned no row");
  }

  return {
    session_id: row.session_id,
    device_id: row.device_id,
    customer: row.customer,
    intent: row.intent,
    summary: row.summary,
    order_id: row.order_id,
    actions_already_taken: row.actions_already_taken,
    status: row.status as EscalationStatus,
  };
}

/**
 * Full tool path: persist the escalation, then return the handoff result.
 * This is what the `request_human_agent` tool `execute` calls in
 * `src/pages/api/chat.ts` — keeping write + message in one function means
 * the integration test can exercise the exact production contract with a
 * mock Supabase client.
 */
export async function requestHumanAgent(
  supabase: SupabaseClient,
  sessionId: string,
  deviceId: string | null,
  input: RequestHumanAgentInput,
): Promise<HandoffResult> {
  await createEscalation(supabase, sessionId, deviceId, input);
  return { escalated: true, message: HANDOFF_MESSAGE };
}
