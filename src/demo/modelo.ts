/**
 * Asistente de demostración: responde con reglas, sin llamar a ningún servicio de IA.
 *
 * Tiene la forma de un modelo del AI SDK, así que pide las mismas herramientas que Gemini
 * (buscar, agregar al carrito, cotizar…) y la app las ejecuta igual que con la IA real.
 */
import type { LanguageModel } from "ai";
import type { Product } from "@/lib/schemas";
import { resolveCategory } from "@/lib/search-terms";
import { CATALOGO, PEDIDOS } from "./catalogo";

type Modelo = Exclude<LanguageModel, string>;
type Opciones = Parameters<Modelo["doStream"]>[0];
type Mensaje = Opciones["prompt"][number];
type Llamada = { toolName: string; input: Record<string, unknown> };
type Resultado = { toolName: string; value: unknown };
export type Decision = { texto: string } | { llamadas: Llamada[] };

const plano = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const pesos = (n: number) => `$${Math.round(n).toLocaleString("es-CL")}`;
const usar = (toolName: string, input: Record<string, unknown> = {}): Decision => ({ llamadas: [{ toolName, input }] });

const textoDe = (m: Mensaje): string =>
  typeof m.content === "string"
    ? m.content
    : m.content.map((p) => (p.type === "text" ? p.text : "")).join("");

const AYUDA =
  "Puedo mostrarte componentes, armar un PC con tu presupuesto, comparar productos y preparar el carrito. ¿Qué buscas: tarjetas gráficas, procesadores o memorias RAM?";

/** Pregunta de cierre por categoría. Sus opciones aparecen como respuestas rápidas. */
const CIERRE: Record<string, string> = {
  "Memorias RAM": "¿Tu placa madre usa DDR5 o DDR4?",
  "Tarjetas Gráficas": "¿Quieres jugar en 1080p, 1440p o 4K?",
  Procesadores: "¿Lo quieres de 6 núcleos u 8 núcleos?",
  Almacenamiento: "¿Prefieres SSD o HDD?",
};

/** Datos que distinguen a un producto y que la persona puede nombrar. */
const DETALLES =
  /\b(ddr[45]|1080p|1440p|4k|ssd|hdd|nvme|teclado|mouse|audifonos|(?:4|6|8|16) nucleos|(?:8|16|32) gb|[124] tb)\b/;

function presupuesto(t: string): number | undefined {
  const mil = t.match(/(\d[\d.]*)\s*mil\b/);
  if (mil) return Number(mil[1]!.replace(/\./g, "")) * 1000;
  const monto = t.match(/\$?\s*(\d{1,3}(?:\.\d{3})+|\d{5,})/);
  return monto ? Number(monto[1]!.replace(/\./g, "")) : undefined;
}

/** Productos nombrados en el mensaje: por posición, por precio o por nombre. */
function nombrados(t: string, vistos: number[]): number[] {
  const porNombre = CATALOGO.filter((p) => t.includes(plano(p.nombre))).map((p) => p.id);
  if (porNombre.length) return porNombre;
  const lista = vistos.flatMap((id) => CATALOGO.find((p) => p.id === id) ?? []);
  if (!lista.length) return [];
  if (/\b(todos|todas|ambos|ambas|los dos|las dos|los tres|las tres)\b/.test(t)) return vistos;
  const porPrecio = [...lista].sort((a, b) => a.precio - b.precio);
  if (/mas barat|mas economic/.test(t)) return [porPrecio[0]!.id];
  if (/mas car/.test(t)) return [porPrecio.at(-1)!.id];
  const posicion = [/\bprimer/, /\bsegund/, /\btercer/, /\bcuart/].findIndex((r) => r.test(t));
  if (posicion >= 0) return vistos[posicion] ? [vistos[posicion]!] : [];
  return lista.filter((p) => plano(p.nombre).split(" ").some((w) => w.length > 4 && t.includes(w))).map((p) => p.id);
}

/** Qué hacer con el último mensaje: responder o pedir herramientas. */
export function decidir(prompt: Mensaje[], hayHerramientas: boolean): Decision {
  let ultimo = prompt.length - 1;
  while (ultimo >= 0 && prompt[ultimo]!.role !== "user") ultimo--;
  const original = ultimo >= 0 ? textoDe(prompt[ultimo]!) : "";
  const t = plano(original);

  const resultados: Resultado[] = prompt.slice(ultimo + 1).flatMap((m) =>
    m.role === "tool"
      ? m.content.map((p) => ({ toolName: p.toolName, value: (p.output as { value: unknown }).value }))
      : [],
  );
  if (resultados.length) return { texto: redactar(resultados, t) };
  if (!hayHerramientas) {
    if (/\bgracias\b/.test(t)) return { texto: "¡De nada! Si necesitas otra cosa, aquí estoy." };
    if (/que (?:es|son)|para que sirve|explica/.test(t))
      return { texto: "Esta es una demo sin IA conectada, así que no puedo explicar conceptos. " + AYUDA };
    return { texto: /\bhola|buen[oa]s\b/.test(t) ? `¡Hola! ${AYUDA}` : AYUDA };
  }

  const anteriores = prompt.slice(0, ultimo);
  const vistos = (() => {
    for (const m of [...anteriores].reverse()) {
      if (m.role !== "assistant") continue;
      const ids = [...textoDe(m).matchAll(/\[PROD:(\d+)\]/g)].map((x) => Number(x[1]));
      if (ids.length) return [...new Set(ids)];
    }
    return [];
  })();

  if (/humano|persona real|agente|queja|reclamo|enojad|frustrad/.test(t))
    return usar("request_human_agent", { intent: "Atención humana", summary: original, actions_already_taken: [] });

  const numero = t.match(/(?:pedido|ord)\D{0,12}(\d{3,})/)?.[1];
  if (numero) return usar(/detalle|incluye|trae|contiene/.test(t) ? "get_order_details" : "get_order_status", { order_id: numero });
  if (/\bpedido\b|seguimiento/.test(t))
    return { texto: "Dime el número de tu pedido y lo reviso. En esta demo puedes probar con el pedido 1024 o el 1025." };
  if (/envio|garantia|devol|reembols|politica|cambiar (?:un|el|mi)/.test(t))
    return usar("search_store_policies", { query: original });

  if (/vaci/.test(t)) return usar("clear_cart");
  if (/finalizar|pagar|terminar la compra/.test(t)) return usar("view_cart");
  if (/\b(quita|saca|elimina)/.test(t)) {
    const ids = nombrados(t, vistos);
    return ids.length
      ? { llamadas: ids.map((product_id) => ({ toolName: "remove_from_cart", input: { product_id } })) }
      : { texto: "¿Qué producto quito? Escribe su nombre, o usa el botón «Quitar» del carrito." };
  }
  if (/\b(agrega|anade|anadir|agregar|suma|pon|me llevo)/.test(t)) {
    const ids = nombrados(t, vistos);
    const cantidad = Number(t.match(/\b([2-9])\b(?!\s*(?:gb|tb|nucleos))/)?.[1] ?? 1);
    return ids.length
      ? { llamadas: ids.map((product_id) => ({ toolName: "add_to_cart", input: { product_id, cantidad } })) }
      : { texto: "¿Cuál agrego? Puedes decir «el primero», «el más barato» o escribir su nombre." };
  }
  if (/carrito/.test(t)) return usar("view_cart");
  if (/compara/.test(t) && vistos.length > 1) {
    const ids = nombrados(t, vistos);
    return usar("compare_products", { product_ids: ids.length > 1 ? ids : vistos });
  }
  if (/cotiza|cuanto (?:es|sale|seria) (?:todo|el total)/.test(t) && vistos.length) {
    const ids = nombrados(t, vistos);
    return usar("calculate_quote", { items: (ids.length ? ids : vistos).map((product_id) => ({ product_id, qty: 1 })) });
  }

  const tope = presupuesto(t);
  if (/arma/.test(t) && !resolveCategory(original)) {
    // Reparte el presupuesto entre las piezas que más influyen al jugar.
    const total = tope ?? 950000;
    const partes = [["tarjeta grafica", 0.48], ["procesador", 0.2], ["placa madre", 0.17], ["ram", 0.14]] as const;
    return {
      llamadas: partes.map(([query, parte]) => ({
        toolName: "buscar_productos",
        input: { query, precio_max: Math.round(total * parte), sort: "price_desc", limit: 1 },
      })),
    };
  }

  const previa = [...anteriores].reverse().find((m) => m.role === "user" && resolveCategory(textoDe(m)));
  const categoria = (resolveCategory(original) ?? (previa && resolveCategory(textoDe(previa))))?.category;
  const detalle = t.match(DETALLES)?.[1];
  if (!categoria && !detalle && !/producto|catalogo/.test(t)) return { texto: AYUDA };
  const masBarato = /barat|economic/.test(t);
  const masCaro = /mas car|mejor|premium|tope de gama/.test(t);
  return usar("buscar_productos", {
    query: detalle ?? categoria ?? "nebula",
    ...(categoria ? { categoria } : {}),
    ...(tope ? { precio_max: tope } : {}),
    ...(masBarato ? { sort: "price_asc" } : masCaro ? { sort: "price_desc" } : {}),
    ...(/\b(?:el|la) mas (?:barat|car|economic)/.test(t) ? { limit: 1 } : { limit: 3 }),
  });
}

/** Convierte lo que devolvieron las herramientas en la respuesta para la persona. */
function redactar(resultados: Resultado[], t: string): string {
  const { toolName, value } = resultados[0]!;
  const falla = resultados.find((r) => typeof r.value === "string" && /^No pude/.test(r.value));
  if (falla) return String(falla.value);

  switch (toolName) {
    case "buscar_productos": {
      const lista = resultados.flatMap((r) => (Array.isArray(r.value) ? (r.value as Product[]) : []));
      if (!lista.length) return "No encontré productos con esas características. ¿Subimos el presupuesto o buscamos otra categoría?";
      const fichas = lista.map((p) => `[PROD:${p.id}] ${p.descripcion}`).join("\n");
      if (resultados.length > 1) {
        const total = lista.reduce((n, p) => n + p.precio, 0);
        return `Con estas piezas armas la base de tu PC por ${pesos(total)}.\n${fichas}\n[CIERRE] Para completarlo faltan disco, fuente y gabinete. ¿Seguimos con almacenamiento, fuentes o gabinetes?`;
      }
      const intro = lista.length === 1 ? "Esta es la que mejor calza con lo que pides." : `Encontré ${lista.length} opciones para ti.`;
      const cierre = DETALLES.test(t) ? "¿Agrego alguno al carrito?" : (CIERRE[lista[0]!.categoria] ?? "¿Agrego alguno al carrito?");
      return `${intro}\n${fichas}\n[CIERRE] ${cierre}`;
    }
    case "compare_products": {
      const lista = value as Product[];
      const barato = [...lista].sort((a, b) => a.precio - b.precio)[0]!;
      const mejor = [...lista].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0]!;
      const filas = lista.map((p) => `- **${p.nombre}:** ${pesos(p.precio)}, nota ${p.rating}. ${p.descripcion}`).join("\n");
      const consejo =
        barato.id === mejor.id
          ? `Me quedaría con **${mejor.nombre}**: es el más barato y el mejor evaluado.`
          : `El más conveniente es **${barato.nombre}** y el mejor evaluado, **${mejor.nombre}**.`;
      return `${filas}\n\n${consejo}`;
    }
    case "calculate_quote": {
      const c = value as { items: Array<{ nombre: string; line_total: number }>; tax: number; shipping: number; total: number };
      const filas = c.items.map((i) => `- ${i.nombre}: ${pesos(i.line_total)}`).join("\n");
      return `${filas}\n\n**Total: ${pesos(c.total)}**, con ${pesos(c.tax)} de IVA incluido y envío ${c.shipping ? `de ${pesos(c.shipping)}` : "gratis"}.`;
    }
    case "get_order_status": {
      const p = value as { id: number; estado: string; total: number } | null;
      return p
        ? `Tu pedido ${p.id} está **${p.estado.toLowerCase()}**. El total es ${pesos(p.total)}.`
        : `No encontré ese pedido. En esta demo puedes probar con el ${PEDIDOS.map((x) => x.id).join(" o el ")}.`;
    }
    case "get_order_details": {
      const { order, items } = value as { order: { id: number; estado: string } | null; items: Array<{ nombre: string; qty: number }> };
      return order
        ? `Tu pedido ${order.id} está **${order.estado.toLowerCase()}** e incluye:\n${items.map((i) => `- ${i.qty} × ${i.nombre}`).join("\n")}`
        : "No encontré ese pedido. En esta demo puedes probar con el 1024.";
    }
    case "search_store_policies":
      return (value as Array<{ descripcion: string }>).map((r) => r.descripcion).join("\n\n");
    case "request_human_agent":
      return "Listo, dejé tu caso anotado para una persona del equipo. En esta demo no se contacta a nadie de verdad.";
    case "view_cart":
      return /finalizar|pagar|terminar/.test(t) && !/vacio/.test(String(value))
        ? `${value} Hasta aquí llega la demo: no se hacen pagos ni se guardan datos personales.`
        : String(value);
    default:
      return resultados.map((r) => String(r.value)).join("\n");
  }
}

const USO = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function crearModeloDemo(pausa = 18): Modelo {
  const preparar = ({ prompt, tools }: Opciones) => {
    const d = decidir(prompt, Boolean(tools?.length));
    return "texto" in d
      ? d
      : { llamadas: d.llamadas.map((l) => ({ type: "tool-call" as const, toolCallId: crypto.randomUUID(), toolName: l.toolName, input: JSON.stringify(l.input) })) };
  };
  return {
    specificationVersion: "v2",
    provider: "demo",
    modelId: "asistente-demo",
    supportedUrls: {},
    async doGenerate(opciones) {
      const d = preparar(opciones);
      return {
        content: "texto" in d ? [{ type: "text", text: d.texto }] : d.llamadas,
        finishReason: "texto" in d ? "stop" : "tool-calls",
        usage: USO,
        warnings: [],
      };
    },
    async doStream(opciones) {
      const d = preparar(opciones);
      type Parte = Awaited<ReturnType<Modelo["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
      return {
        stream: new ReadableStream<Parte>({
          async start(control) {
            control.enqueue({ type: "stream-start", warnings: [] });
            if ("texto" in d) {
              control.enqueue({ type: "text-start", id: "t" });
              for (const delta of d.texto.match(/\s*\S+/g) ?? []) {
                if (opciones.abortSignal?.aborted) break;
                control.enqueue({ type: "text-delta", id: "t", delta });
                if (pausa) await dormir(pausa);
              }
              control.enqueue({ type: "text-end", id: "t" });
            } else d.llamadas.forEach((l) => control.enqueue(l));
            control.enqueue({ type: "finish", finishReason: "texto" in d ? "stop" : "tool-calls", usage: USO });
            control.close();
          },
        }),
      };
    },
  };
}
