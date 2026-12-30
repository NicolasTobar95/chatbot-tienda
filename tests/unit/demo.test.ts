import { describe, expect, it } from "vitest";
import { crearBaseDemo } from "@/demo/base";
import { CATALOGO } from "@/demo/catalogo";
import { crearModeloDemo, decidir, type Decision } from "@/demo/modelo";
import { searchProducts } from "@/lib/products";
import { calculateQuote } from "@/lib/quoting";
import { ProductSchema } from "@/lib/schemas";
import {
  appendMessage,
  getOrCreateSession,
  listSessions,
  loadRecentMessages,
  renameSession,
} from "@/lib/sessions";

type Prompt = Parameters<typeof decidir>[0];
const persona = (text: string): Prompt[number] => ({ role: "user", content: [{ type: "text", text }] });
const bot = (text: string): Prompt[number] => ({ role: "assistant", content: [{ type: "text", text }] });
const llamadas = (d: Decision) => ("llamadas" in d ? d.llamadas : []);

describe("demo: base en memoria", () => {
  it("tiene un catálogo válido", () => {
    expect(() => CATALOGO.forEach((p) => ProductSchema.parse(p))).not.toThrow();
    expect(new Set(CATALOGO.map((p) => p.id)).size).toBe(CATALOGO.length);
  });

  it("busca por categoría, detalle y precio con el buscador real", async () => {
    const base = crearBaseDemo();
    const ddr4 = await searchProducts(base, { query: "ddr4", categoria: "ram" });
    expect(ddr4.map((p) => p.nombre).every((n) => n.includes("DDR4"))).toBe(true);
    const baratas = await searchProducts(base, { query: "tarjeta grafica", precio_max: 300000, sort: "price_asc" });
    expect(baratas.map((p) => p.precio)).toEqual([189990, 289990]);
  });

  it("guarda la conversación en orden y separa los equipos", async () => {
    const base = crearBaseDemo();
    const cookies = { get: () => undefined, set: () => undefined };
    const id = await getOrCreateSession(cookies as never, undefined, base, "equipo-a", "Primera");
    await appendMessage(base, id, "user", "hola");
    await appendMessage(base, id, "assistant", "qué tal");
    expect((await loadRecentMessages(base as never, id)).map((m) => m.content)).toEqual(["hola", "qué tal"]);
    expect(await renameSession(base as never, id, "equipo-b", "Ajena")).toBe(false);
    expect(await renameSession(base as never, id, "equipo-a", "Mi PC")).toBe(true);
    expect((await listSessions(base as never, "equipo-a")).map((s) => s.title)).toEqual(["Mi PC"]);
    expect(await listSessions(base as never, "equipo-b")).toEqual([]);
  });

  it("cotiza con IVA incluido y envío según el monto", async () => {
    const base = crearBaseDemo();
    const barato = CATALOGO.find((p) => p.precio < 30000)!;
    const q = await calculateQuote(base, { items: [{ product_id: barato.id, qty: 1 }] });
    expect(q.subtotal + q.tax).toBe(barato.precio);
    expect(q.total).toBe(barato.precio + 4990);
  });
});

describe("demo: asistente", () => {
  const vistos = bot("Encontré 2.\n[PROD:42] a\n[PROD:43] b\n[CIERRE] ¿Usa DDR5 o DDR4?");

  it("arma un PC sin pasarse del presupuesto", async () => {
    const pedidas = llamadas(decidir([persona("Ayúdame a armar un PC con $950.000")], true));
    expect(pedidas).toHaveLength(4);
    const base = crearBaseDemo();
    const piezas = await Promise.all(pedidas.map((l) => searchProducts(base, l.input as never)));
    expect(piezas.every((p) => p.length === 1)).toBe(true);
    expect(piezas.flat().reduce((n, p) => n + p.precio, 0)).toBeLessThanOrEqual(950000);
  });

  it("recuerda la categoría al elegir una respuesta rápida", () => {
    const [l] = llamadas(decidir([persona("Muéstrame memorias RAM"), vistos, persona("DDR4")], true));
    expect(l).toMatchObject({ toolName: "buscar_productos", input: { query: "ddr4", categoria: "Memorias RAM" } });
  });

  it.each([
    ["agrega el segundo", "add_to_cart", { product_id: 43, cantidad: 1 }],
    ["agrega 2 del más barato", "add_to_cart", { product_id: 43, cantidad: 2 }],
    ["quita el primero", "remove_from_cart", { product_id: 42 }],
    ["Quiero finalizar la compra de mi carrito", "view_cart", {}],
    ["¿cómo va mi pedido 1024?", "get_order_status", { order_id: "1024" }],
  ])("%s → %s", (texto, toolName, input) => {
    expect(llamadas(decidir([vistos, persona(texto)], true))[0]).toEqual({ toolName, input });
  });

  it("sin herramientas responde con ayuda y no pide ninguna", () => {
    expect(decidir([persona("hola")], false)).toHaveProperty("texto");
  });

  it("transmite el texto completo", async () => {
    const { stream } = await crearModeloDemo(0).doStream({ prompt: [persona("hola")] } as never);
    let texto = "";
    for await (const p of stream as unknown as AsyncIterable<{ type: string; delta?: string }>) texto += p.delta ?? "";
    expect(texto).toContain("¿Qué buscas: tarjetas gráficas");
  });
});
