import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ getServerSupabase: vi.fn() }));

import { dropUnknownProductMarkers, persistAssistantTurn } from "@/lib/gateway";

const texto = "Opciones:\n[PROD:23] Buena memoria.\n[PROD:45] Módulo RAM.\n[CIERRE] ¿Cuál?";

describe("dropUnknownProductMarkers", () => {
  it("quita los ids que ninguna herramienta devolvió y conserva los demás", () => {
    const parts = [{ type: "data-products", data: { products: [{ id: 23 }] } }];
    expect(dropUnknownProductMarkers(texto, parts)).toBe(
      "Opciones:\n[PROD:23] Buena memoria.\nMódulo RAM.\n[CIERRE] ¿Cuál?",
    );
  });

  it("acepta el producto consultado por id y no falla con uno no encontrado", () => {
    expect(dropUnknownProductMarkers("[PROD:7] Sí", [{ type: "data-product", data: { product: { id: 7 } } }])).toBe("[PROD:7] Sí");
    expect(dropUnknownProductMarkers("[PROD:7] Sí", [{ type: "data-product", data: { product: null } }])).toBe("Sí");
  });
});

describe("persistAssistantTurn — carrito", () => {
  const guardar = async (cartChanged: boolean) => {
    const update = vi.fn((_payload: { conversation_state: { state: { cart: unknown } } }) => ({ eq: async () => ({ data: null, error: null }) }));
    const enBase = { conversation_state: { state: { cart: [{ product_id: 9 }] }, stage: "BUSCANDO" } };
    await persistAssistantTurn({
      supabase: {
        from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: enBase, error: null }) }) }), update }),
      } as never,
      sessionId: "s",
      turnState: { intent: null, stage: "BUSCANDO", state: { cart: [{ product_id: 1 }] } },
      cartChanged,
      responseMessage: { parts: [] },
      logPrefix: "[test]",
    });
    return update.mock.calls[0]![0].conversation_state.state.cart;
  };

  it("no pisa los cambios hechos con los botones si el bot no tocó el carrito", async () => {
    expect(await guardar(false)).toEqual([{ product_id: 9 }]);
  });

  it("guarda el carrito cuando el bot lo cambió", async () => {
    expect(await guardar(true)).toEqual([{ product_id: 1 }]);
  });
});
