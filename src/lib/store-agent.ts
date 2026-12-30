/**
 * Store agent — the tools the model can use.
 *
 *   Products    buscar_productos, get_product, check_stock, compare_products
 *   Orders      get_order_status, get_order_details
 *   Store       search_store_policies, calculate_quote
 *   Customer    get_customer_context, guardar_preferencia
 *   Cart        add_to_cart, remove_from_cart, clear_cart, view_cart
 *   Human help  request_human_agent
 *
 * This file only connects the pieces: the queries and their rules live in each
 * `@/lib/*` module. Every result goes to two places: to the model, so it can
 * write the answer, and to the screen, as a `data-*` part drawn as a card.
 *
 * Identity (`sessionId`, `deviceId`) always comes from the server. The model
 * cannot choose whose data it reads or writes.
 *
 * Server-only: see the guard below.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { UIMessageStreamWriter } from "ai";
import {
  BuscarProductosInputSchema,
  GetProductInputSchema,
  CheckStockInputSchema,
  CompareProductsInputSchema,
  GetOrderStatusInputSchema,
  GetOrderDetailsInputSchema,
  SearchStorePoliciesInputSchema,
  GetCustomerContextInputSchema,
  CalculateQuoteInputSchema,
  GuardarPreferenciaInputSchema,
  RequestHumanAgentInputSchema,
  AddToCartInputSchema,
  RemoveFromCartInputSchema,
  ClearCartInputSchema,
  ViewCartInputSchema,
  type BuscarProductosInput,
  type GetProductInput,
  type CheckStockInput,
  type CompareProductsInput,
  type GetOrderStatusInput,
  type GetOrderDetailsInput,
  type SearchStorePoliciesInput,
  type GetCustomerContextInput,
  type CalculateQuoteInput,
  type GuardarPreferenciaInput,
  type RequestHumanAgentInput,
  type AddToCartInput,
  type RemoveFromCartInput,
  type ClearCartInput,
  type ViewCartInput,
  type CartItem,
} from "@/lib/schemas";
import {
  searchProducts,
  getProduct,
  checkStock,
  compareProducts,
} from "@/lib/products";
import { getOrderStatus, getOrderDetails } from "@/lib/orders";
import { searchStorePolicies } from "@/lib/knowledge";
import { getCustomerContext } from "@/lib/customers";
import { saveUserPreference } from "@/lib/preferences";
import { requestHumanAgent } from "@/lib/escalation";
import { calculateQuote } from "@/lib/quoting";

if (typeof window !== "undefined") {
  throw new Error(
    "@/lib/store-agent (server) must NEVER be imported from a browser-reachable " +
      "module. The service-role key would leak into the client bundle.",
  );
}

/** Per-request dependencies injected by the chat route. */
export interface StoreAgentDeps {
  supabase: SupabaseClient;
  sessionId: string;
  /** Stable browser identity, or null when the client did not send it. */
  deviceId: string | null;
  /** Prefix of the error logs, e.g. `[api/chat:0a47bb1d]`. */
  logPrefix: string;
  /**
   * Writer of the response stream. It is a getter because the tools are built
   * before the stream exists; when they run, it is already there.
   */
  getWriter: () => UIMessageStreamWriter | undefined;
  /** Cart of the conversation. The route saves it at the end of the turn. */
  getCart: () => CartItem[];
  setCart: (cart: CartItem[]) => void;
}

/**
 * Builds the tools for one request. Their names and descriptions are read by
 * the model, so changing them changes how the bot behaves.
 */
export function buildStoreAgentTools({
  supabase,
  sessionId,
  deviceId,
  logPrefix,
  getWriter,
  getCart,
  setCart,
}: StoreAgentDeps) {
  /** Sends a result to the screen. */
  function show(type: `data-${string}`, data: unknown): void {
    getWriter()?.write({ type, data });
  }

  /**
   * Runs a tool. If it fails, the model receives a sentence it can pass on to
   * the customer, and the conversation continues. `goal` completes "No pude…".
   */
  async function run<T>(
    tool: string,
    goal: string,
    action: () => Promise<T>,
  ): Promise<T | string> {
    try {
      return await action();
    } catch (err) {
      console.error(`${logPrefix} [${tool}] failed:`, err);
      return `No pude ${goal} en este momento. Intenta de nuevo más tarde.`;
    }
  }

  function updateCart(cart: CartItem[]): void {
    setCart(cart);
    show("data-cart", { cart });
  }

  return {
    // ---- Products ---------------------------------------------------------

    buscar_productos: {
      description:
        "Busca productos en el catálogo por consulta y filtros. " +
        "Normaliza lo que pida el cliente al TÉRMINO CANÓNICO de la categoría " +
        "antes de llamar (NO uses la frase completa del cliente como query):\n" +
        "  RAM / memoria / memoria RAM / módulo de memoria → query 'ram'\n" +
        "  tarjeta gráfica / GPU / placa de video / video / gráfica → query 'tarjeta grafica'\n" +
        "  procesador / CPU / micro / Ryzen / Intel → query 'procesador'\n" +
        "  almacenamiento / SSD / disco solido / disco duro / HDD / NVMe → query 'ssd'\n" +
        "  fuente / fuente de poder / PSU → query 'fuente'\n" +
        "  gabinete / case / chasis / torre → query 'gabinete'\n" +
        "  tarjeta madre / motherboard / placa madre → query 'placa madre'\n" +
        "  refrigeración / ventilador / cooler → query 'refrigeracion'\n" +
        "  accesorios / periféricos / teclado / mouse → query 'accesorios'\n" +
        "Define `limit` según lo que pida el cliente (mín 1, máx 5): " +
        "usa `limit` = 1 cuando quiera un único producto (ej. 'el más barato', " +
        "'uno de', 'cuál es el más barato'), y hasta `limit` = 5 cuando quiera " +
        "varias opciones (ej. 'opciones', 'recomiéndame varias'). Si no queda " +
        "claro, omítelo y se devolverán hasta 5.\n" +
        "Usa `sort` cuando el cliente pida un orden por precio: " +
        "`sort` = 'price_asc' cuando quiera el MÁS BARATO / barato / barata / " +
        "económico / accesible, y `sort` = 'price_desc' cuando quiera el MÁS " +
        "CARO / caro / tope de gama / premium / de lujo. Combínalo con `limit`: " +
        "ej. `sort` = 'price_asc', `limit` = 1 para 'la más barata', y hasta " +
        "`limit` = 5 para 'las más baratas'.",
      inputSchema: BuscarProductosInputSchema,
      // The only tool that lets the error through: without products there is
      // nothing to recommend, and the SDK reports it to the model as an error.
      execute: async (input: BuscarProductosInput) => {
        const products = await searchProducts(supabase, input);
        show("data-products", { products });
        return products;
      },
    },

    get_product: {
      description: "Obtener un producto específico del catálogo por su ID",
      inputSchema: GetProductInputSchema,
      execute: (input: GetProductInput) =>
        run("get_product", "obtener el producto", async () => {
          const product = await getProduct(supabase, input);
          show("data-product", { product });
          return product;
        }),
    },

    check_stock: {
      description:
        "Consultar disponibilidad (stock) de un producto por ID o por nombre",
      inputSchema: CheckStockInputSchema,
      execute: (input: CheckStockInput) =>
        run("check_stock", "consultar el stock", async () => {
          const stock = await checkStock(supabase, input);
          show("data-stock", { stock });
          return stock;
        }),
    },

    compare_products: {
      description:
        "Comparar varios productos del catálogo por sus IDs (hasta 10)",
      inputSchema: CompareProductsInputSchema,
      execute: (input: CompareProductsInput) =>
        run("compare_products", "comparar los productos", async () => {
          const products = await compareProducts(supabase, input);
          show("data-compare", { products });
          return products;
        }),
    },

    // ---- Orders -----------------------------------------------------------

    get_order_status: {
      description:
        "Consultar el estado de un pedido por su ID. Usar SOLO si el cliente da un ID de pedido.",
      inputSchema: GetOrderStatusInputSchema,
      execute: (input: GetOrderStatusInput) =>
        run("get_order_status", "consultar el estado del pedido", async () => {
          const order = await getOrderStatus(supabase, input);
          show("data-order-status", { order });
          return order;
        }),
    },

    get_order_details: {
      description:
        "Consultar el detalle de un pedido (ítems) por su ID. Usar SOLO si el cliente da un ID de pedido.",
      inputSchema: GetOrderDetailsInputSchema,
      execute: (input: GetOrderDetailsInput) =>
        run("get_order_details", "consultar el detalle del pedido", async () => {
          const result = await getOrderDetails(supabase, input);
          show("data-order-details", { order: result.order, items: result.items });
          return result;
        }),
    },

    // ---- Store ------------------------------------------------------------

    search_store_policies: {
      description:
        "Buscar políticas de la tienda (envíos, garantías, devoluciones, preguntas frecuentes) por consulta de texto",
      inputSchema: SearchStorePoliciesInputSchema,
      execute: (input: SearchStorePoliciesInput) =>
        run("search_store_policies", "consultar las políticas de la tienda", async () => {
          const policies = await searchStorePolicies(supabase, input);
          show("data-policy", { policies });
          return policies;
        }),
    },

    calculate_quote: {
      description:
        "Calcular una cotización (subtotal, IVA, envío y total) a partir de una lista de productos y cantidades. Sin pago.",
      inputSchema: CalculateQuoteInputSchema,
      execute: (input: CalculateQuoteInput) =>
        run("calculate_quote", "calcular la cotización", async () => {
          const quote = await calculateQuote(supabase, input);
          show("data-quote", quote);
          return quote;
        }),
    },

    // ---- Customer ---------------------------------------------------------

    get_customer_context: {
      description:
        "Obtener el historial reciente de pedidos y las preferencias guardadas del cliente de esta conversación. No necesita datos.",
      inputSchema: GetCustomerContextInputSchema,
      execute: (_input: GetCustomerContextInput) =>
        run("get_customer_context", "obtener el historial del cliente", async () => {
          const context = await getCustomerContext(supabase, deviceId ?? "");
          show("data-customer", context);
          return context;
        }),
    },

    guardar_preferencia: {
      description:
        "Guarda una preferencia DURADERA del cliente (por ejemplo: talla, " +
        "presupuesto, categoría favorita, dirección de envío) para recordarla " +
        "en sesiones futuras. Usa SOLO datos estables y útiles. NO guardes " +
        "saludos, agradecimientos ni conversación trivial (ej. 'gracias', " +
        "'hola', 'perfecto'). Proporciona una clave corta (key) y su valor (value).",
      inputSchema: GuardarPreferenciaInputSchema,
      execute: (input: GuardarPreferenciaInput) =>
        run("guardar_preferencia", "guardar la preferencia", async () => {
          if (!deviceId) {
            return "No se pudo guardar la preferencia: falta el identificador del dispositivo.";
          }
          const saved = await saveUserPreference(supabase, deviceId, input.key, input.value);
          return { clave: saved.clave, valor: saved.valor, guardado: true };
        }),
    },

    // ---- Cart -------------------------------------------------------------

    add_to_cart: {
      description:
        "Agregar un producto al carrito de la conversación. " +
        "Úsala SOLO cuando el cliente CONFIRME que quiere agregar un producto. " +
        "Llámala UNA VEZ POR CADA producto confirmado: si el cliente confirmó " +
        "varios productos, invoca la herramienta una vez por cada uno (hasta " +
        "todos los confirmados), NO te limites a un único producto por turno. " +
        "Puedes indicar una cantidad (por ejemplo 'agrega 2 de este producto') " +
        "pasando `cantidad`. Si el producto ya está en el carrito, su cantidad " +
        "se incrementa en lugar de duplicar la línea.",
      inputSchema: AddToCartInputSchema,
      execute: (input: AddToCartInput) =>
        run("add_to_cart", "agregar el producto al carrito", async () => {
          const quantity = input.cantidad ?? 1;
          const inCart = getCart().find((item) => item.product_id === input.product_id);
          if (inCart) {
            const cantidad = inCart.cantidad + quantity;
            updateCart(
              getCart().map((item) => (item.product_id === inCart.product_id ? { ...item, cantidad } : item)),
            );
            return `Incrementé la cantidad de "${inCart.nombre}" a ${cantidad} en el carrito.`;
          }

          const product = await getProduct(supabase, { product_id: input.product_id });
          if (!product) return "No encontré ese producto en el catálogo.";

          // The model can add several products in parallel: read the cart again
          // after the wait, so this call does not erase what another one added.
          const latest = getCart();
          const previous = latest.find((item) => item.product_id === product.id);
          updateCart([
            ...latest.filter((item) => item !== previous),
            {
              product_id: product.id,
              nombre: product.nombre,
              categoria: product.categoria,
              precio: product.precio,
              cantidad: quantity + (previous?.cantidad ?? 0),
              imagen_url: product.imagen_url ?? null,
            },
          ]);
          return `Agregué "${product.nombre}" al carrito.`;
        }),
    },

    remove_from_cart: {
      description:
        "Quitar un producto del carrito de la conversación por su ID. " +
        "Úsala cuando el cliente pida quitar un producto.",
      inputSchema: RemoveFromCartInputSchema,
      execute: (input: RemoveFromCartInput) =>
        run("remove_from_cart", "quitar el producto del carrito", async () => {
          const before = getCart();
          const after = before.filter((item) => item.product_id !== input.product_id);
          updateCart(after);
          return after.length < before.length
            ? "Quité ese producto del carrito."
            : "Ese producto no estaba en el carrito.";
        }),
    },

    clear_cart: {
      description:
        "Vaciar todo el carrito de la conversación. " +
        "Úsala cuando el cliente pida vaciar el carrito.",
      inputSchema: ClearCartInputSchema,
      execute: (_input: ClearCartInput) =>
        run("clear_cart", "vaciar el carrito", async () => {
          updateCart([]);
          return "Vaciamos tu carrito.";
        }),
    },

    view_cart: {
      description:
        "Mostrar el contenido actual del carrito de la conversación. " +
        "Úsala cuando el cliente pregunte qué tiene en el carrito.",
      inputSchema: ViewCartInputSchema,
      execute: (_input: ViewCartInput) =>
        run("view_cart", "consultar el carrito", async () => {
          const cart = getCart();
          show("data-cart", { cart });
          if (cart.length === 0) return "El carrito está vacío.";
          const names = cart.map((item) => item.nombre).join(", ");
          return `Tu carrito tiene ${cart.length} producto(s): ${names}.`;
        }),
    },

    // ---- Human help -------------------------------------------------------

    request_human_agent: {
      description:
        "Deriva la conversación a un agente humano cuando NO puedes resolverla " +
        "por ti mismo. Úsala cuando: el cliente está enojado o muy frustrado; " +
        "hay un problema de pago; un pedido se perdió o no aparece en el sistema; " +
        "el cliente solicita una excepción a las políticas de la tienda; hay un " +
        "tema legal; o no tienes información suficiente para ayudar. Proporciona " +
        "el motivo (intent), un resumen objetivo del caso (summary), el ID del " +
        "pedido si aplica (order_id) y la lista de acciones que ya intentaste " +
        "(actions_already_taken).",
      inputSchema: RequestHumanAgentInputSchema,
      execute: (input: RequestHumanAgentInput) =>
        run("request_human_agent", "registrar la escalación", () =>
          requestHumanAgent(supabase, sessionId, deviceId, input),
        ),
    },
  };
}
