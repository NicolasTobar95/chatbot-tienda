/**
 * Unit tests for `src/lib/intent.ts` (Phase 1 intent router).
 *
 * Spec coverage:
 *   - Phase 1 — `classifyIntent` maps a message to a constrained `Intent`
 *     plus extracted `requirements` slots, and falls back to `GENERAL` for
 *     anything it cannot confidently assign.
 *
 * Deterministic (no network)
 * --------------------------
 * Classification is a keyword/regex heuristic with no network/LLM dependency,
 * so these tests call `classifyIntent` directly and assert the mapped intent —
 * no mocks needed.
 */

import { describe, expect, it } from "vitest";
import {
  INTENTS,
  FALLBACK_INTENT,
  classifyIntent,
  type Intent,
} from "@/lib/intent";
import { BASE_SYSTEM_PROMPT } from "@/lib/prompts";

// ---------------------------------------------------------------------------
// 1. Every intent branch returns the expected intent (heuristic mapping).
// ---------------------------------------------------------------------------

describe("classifyIntent — every intent branch", () => {
  const expectations: Array<{ intent: Intent; message: string }> = [
    { intent: "PRODUCT_SEARCH", message: "Quiero buscar una GPU" },
    { intent: "PRODUCT_RECOMMENDATION", message: "Recomendame una laptop gamer" },
    { intent: "PC_BUILD", message: "Quiero armar un PC completo" },
    { intent: "ORDER_STATUS", message: "¿Dónde está mi pedido ORD-123?" },
    { intent: "ORDER_DETAILS", message: "Quiero el detalle del pedido ORD-123" },
    { intent: "RETURN_REQUEST", message: "Quiero devolver un producto" },
    { intent: "SHIPPING_INFO", message: "¿Cuánto tarda el envío?" },
    { intent: "POLICY", message: "¿Cuál es la política de garantía?" },
    { intent: "ESCALATION", message: "Quiero hablar con un humano" },
    { intent: "GENERAL", message: "Hola, ¿cómo estás?" },
  ];

  for (const { intent, message } of expectations) {
    it(`returns ${intent} for "${message}"`, async () => {
      const result = await classifyIntent(message);
      expect(result.intent).toBe(intent);
      // The detected intent MUST be a known member of INTENTS.
      expect(INTENTS).toContain(result.intent);
    });
  }

  it("loops over the full INTENTS enum without missing any branch", () => {
    // Compile-time/run-time guard: the expectation list above must cover every
    // enum member so a future intent addition forces a new test case.
    const covered = new Set(expectations.map((e) => e.intent));
    for (const intent of INTENTS) {
      expect(covered.has(intent)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 1b. Required heuristic cases — product queries never fall to GENERAL.
// ---------------------------------------------------------------------------

describe("classifyIntent — required heuristic cases", () => {
  it("maps a product query to PRODUCT_SEARCH", async () => {
    const result = await classifyIntent("¿Cuánto cuesta la RTX 4060?");
    expect(result.intent).toBe("PRODUCT_SEARCH");
  });

  it("maps a catalog browse to PRODUCT_SEARCH (category term)", async () => {
    const result = await classifyIntent("Tienen motherboards?");
    expect(result.intent).toBe("PRODUCT_SEARCH");
  });

  it("maps a recommendation query to PRODUCT_RECOMMENDATION", async () => {
    const result = await classifyIntent(
      "Recomendame una GPU para gaming hasta 500 dólares",
    );
    expect(result.intent).toBe("PRODUCT_RECOMMENDATION");
  });

  it("maps 'estado de mi pedido' to ORDER_STATUS", async () => {
    const result = await classifyIntent("¿Cuál es el estado de mi pedido?");
    expect(result.intent).toBe("ORDER_STATUS");
  });

  it("maps a return request to RETURN_REQUEST", async () => {
    const result = await classifyIntent("Quiero devolver un producto");
    expect(result.intent).toBe("RETURN_REQUEST");
  });

  it("maps an educational question to GENERAL", async () => {
    const result = await classifyIntent("¿Qué es una tarjeta gráfica?");
    expect(result.intent).toBe("GENERAL");
  });

  it("maps chitchat to GENERAL", async () => {
    const result = await classifyIntent("Hola, ¿cómo estás?");
    expect(result.intent).toBe("GENERAL");
    expect(result.intent).toBe(FALLBACK_INTENT);
  });

  it("maps a plural category term like 'rams' to PRODUCT_SEARCH", async () => {
    const result = await classifyIntent("Listame las rams que tienes");
    expect(result.intent).toBe("PRODUCT_SEARCH");
  });

  it("keeps a SHORT product-context follow-up as PRODUCT_SEARCH via history", async () => {
    // "gaming" alone would be GENERAL, but with product history it must stay a
    // product intent so the catalog tools remain wired.
    const result = await classifyIntent("gaming", [
      "Listame las rams que tienes",
      "Con gusto te muestro opciones de memoria RAM",
    ]);
    expect(result.intent).toBe("PRODUCT_SEARCH");
  });

  it("does NOT promote a short follow-up to PRODUCT_SEARCH without product history", async () => {
    const result = await classifyIntent("gaming", ["Hola, ¿cómo estás?"]);
    expect(result.intent).toBe("GENERAL");
  });
});

// ---------------------------------------------------------------------------
// 1c. PC-build requests map to PC_BUILD (NOT GENERAL / educational).
// ---------------------------------------------------------------------------

describe("classifyIntent — PC build requests map to PC_BUILD", () => {
  const buildQueries: Array<{ message: string }> = [
    { message: "quiero armar un pc" },
    { message: "ayudame a armar una pc" },
    { message: "armar pc completa" },
    { message: "necesito armar una pc gamer" },
  ];

  it("maps every PC-build phrasing to PC_BUILD", async () => {
    for (const { message } of buildQueries) {
      const result = await classifyIntent(message);
      expect(result.intent).toBe("PC_BUILD");
    }
  });

  it("still maps a pure educational question to GENERAL", async () => {
    const result = await classifyIntent("¿Qué es una GPU?");
    expect(result.intent).toBe("GENERAL");
  });

  it("still maps a normal product query to PRODUCT_SEARCH", async () => {
    const result = await classifyIntent("Tienen motherboards?");
    expect(result.intent).toBe("PRODUCT_SEARCH");
  });
});

// ---------------------------------------------------------------------------
// 2. Slot extraction.
// ---------------------------------------------------------------------------

describe("classifyIntent — slot extraction", () => {
  it("extracts category and budget_max for PRODUCT_RECOMMENDATION", async () => {
    const result = await classifyIntent(
      "Recomendame una GPU para gaming hasta 500 dólares",
    );
    expect(result.intent).toBe("PRODUCT_RECOMMENDATION");
    expect(result.requirements.category).toBe("Tarjetas Gráficas");
    expect(result.requirements.budget_max).toBe(500);
  });

  it("extracts budget_max from 'hasta X mil'", async () => {
    const result = await classifyIntent(
      "Necesito una laptop de hasta 30 mil",
    );
    expect(result.requirements.budget_max).toBe(30000);
  });

  it("extracts order_id for ORDER_STATUS", async () => {
    const result = await classifyIntent("Estado del pedido ORD-123");
    expect(result.intent).toBe("ORDER_STATUS");
    expect(result.requirements.order_id).toBe("ORD-123");
  });

  it("extracts policy_topic for POLICY", async () => {
    const result = await classifyIntent("¿Cuál es la política de garantía?");
    expect(result.intent).toBe("POLICY");
    expect(result.requirements.policy_topic).toBe("garantía");
  });

  it("returns an empty requirements object when nothing is extractable", async () => {
    const result = await classifyIntent("Hola");
    expect(result.intent).toBe("GENERAL");
    expect(result.requirements).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// 2b. Educational / how-to questions map to GENERAL (NOT product/recommend).
// ---------------------------------------------------------------------------

describe("classifyIntent — educational / how-to questions map to GENERAL", () => {
  const educationalQueries = [
    "¿Qué necesito para armar un PC completo?",
    "¿Qué componentes necesito para una PC gamer?",
    "¿Cómo elijo una fuente de poder?",
    "¿Qué es una tarjeta gráfica?",
    "Guíame para armar mi PC",
    "Explicame qué es la RAM",
  ];

  it("maps every educational phrasing to GENERAL", async () => {
    for (const query of educationalQueries) {
      const result = await classifyIntent(query);
      expect(result.intent).toBe("GENERAL");
    }
  });

  it("still returns PRODUCT_RECOMMENDATION for a real purchase query", async () => {
    const result = await classifyIntent(
      "Recomendame una GPU para gaming hasta 500 dólares",
    );
    expect(result.intent).toBe("PRODUCT_RECOMMENDATION");
    expect(result.requirements.category).toBe("Tarjetas Gráficas");
    expect(result.requirements.budget_max).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// 3. BASE_SYSTEM_PROMPT contains the role/responsibility framing.
// ---------------------------------------------------------------------------

describe("BASE_SYSTEM_PROMPT — role framing (Phase 1)", () => {
  it("contains the role/responsibility block text", () => {
    expect(BASE_SYSTEM_PROMPT).toContain("rol");
    // ROLE_BLOCK enumerates the four responsibilities; at least one of these
    // Spanish anchors must be present (soporte/ventas/pedidos/escalación).
    const lowered = BASE_SYSTEM_PROMPT.toLowerCase();
    const hasRoleAnchor =
      lowered.includes("soporte") ||
      lowered.includes("ventas") ||
      lowered.includes("pedidos") ||
      lowered.includes("escalación") ||
      lowered.includes("escalamiento");
    expect(hasRoleAnchor).toBe(true);
  });
});

describe("classifyIntent — pedidos de carrito en imperativo", () => {
  it.each(["agrega 2 Órbita Vela 5", "añádelo", "quita el segundo", "vacía todo"])(
    "%s conserva las herramientas de la tienda",
    async (texto) => {
      expect((await classifyIntent(texto)).intent).toBe("PRODUCT_SEARCH");
    },
  );
});
