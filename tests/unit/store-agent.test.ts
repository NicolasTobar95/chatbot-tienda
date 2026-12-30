/**
 * Unit tests for the tools in `src/lib/store-agent.ts`: the cart, and how
 * results and failures reach the screen and the model.
 *
 * Strategy: mock `@/lib/products` (specifically `getProduct`, which the
 * `add_to_cart` executor resolves against) and a fake stream writer. The
 * cart is threaded through `deps.getCart` / `deps.setCart` backed by a local
 * array, mirroring how the chat route wires `turnState.state.cart`.
 *
 * Covers:
 *   - add_to_cart: appends via setCart, emits a `data-cart` part, rejects
 *     duplicates, and handles a product not found.
 *   - remove_from_cart: removes by id and emits a `data-cart` part.
 *   - clear_cart: empties the cart and emits a `data-cart` part.
 *   - view_cart: returns a summary and emits a `data-cart` part; "vacío" when
 *     empty.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildStoreAgentTools } from "@/lib/store-agent";
import { checkStock, getProduct, searchProducts } from "@/lib/products";
import type { CartItem } from "@/lib/schemas";

// Mock the whole products module so `getProduct` (used by add_to_cart) is a
// stub. The other product executors are unused by these tests.
vi.mock("@/lib/products", () => ({
  searchProducts: vi.fn(),
  getProduct: vi.fn(),
  checkStock: vi.fn(),
  compareProducts: vi.fn(),
}));

const productRow = {
  id: 18,
  nombre: "RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 10,
  fecha_ingreso: "2025-08-15",
  imagen_url: "https://example.com/rtx4060.jpg",
};

const itemA: CartItem = {
  product_id: 1,
  nombre: "Producto A",
  categoria: "GPU",
  precio: 10,
  cantidad: 1,
  imagen_url: null,
};
const itemB: CartItem = {
  product_id: 2,
  nombre: "Producto B",
  categoria: "CPU",
  precio: 20,
  cantidad: 1,
  imagen_url: null,
};

describe("store-agent cart tools", () => {
  let writer: { write: ReturnType<typeof vi.fn> };
  let cart: CartItem[];
  let tools: ReturnType<typeof buildStoreAgentTools>;

  beforeEach(() => {
    writer = { write: vi.fn() };
    cart = [];
    const getCart = () => cart;
    const setCart = (c: CartItem[]) => {
      cart = c;
    };
    vi.clearAllMocks();
    vi.mocked(getProduct).mockResolvedValue(productRow as never);
    tools = buildStoreAgentTools({
      supabase: {} as never,
      sessionId: "sess-1",
      deviceId: "dev-1",
      logPrefix: "[test]",
      getWriter: () => writer as never,
      getCart,
      setCart,
    });
  });

  it("buscar_productos sends the products to the screen and to the model", async () => {
    vi.mocked(searchProducts).mockResolvedValue([productRow] as never);
    const result = await tools.buscar_productos.execute({ query: "gpu" });
    expect(result).toEqual([productRow]);
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-products",
      data: { products: [productRow] },
    });
  });

  it("a failing tool gives the model a sentence and shows no card", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.mocked(checkStock).mockRejectedValue(new Error("db down"));
    const result = await tools.check_stock.execute({ product_id: 18 });
    expect(result).toBe(
      "No pude consultar el stock en este momento. Intenta de nuevo más tarde.",
    );
    expect(writer.write).not.toHaveBeenCalled();
  });

  it("add_to_cart appends via setCart with cantidad 1 and emits a data-cart part", async () => {
    const result = await tools.add_to_cart.execute({ product_id: 18 });

    expect(result).toContain("RTX 4060");
    expect(cart).toEqual([
      {
        product_id: 18,
        nombre: "RTX 4060",
        categoria: "Tarjetas Gráficas",
        precio: 599.99,
        cantidad: 1,
        imagen_url: "https://example.com/rtx4060.jpg",
      },
    ]);
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-cart",
      data: { cart },
    });
  });

  it("add_to_cart appends with an explicit cantidad", async () => {
    const result = await tools.add_to_cart.execute({
      product_id: 18,
      cantidad: 3,
    });

    expect(result).toContain("RTX 4060");
    expect(cart[0]!.cantidad).toBe(3);
  });

  it("add_to_cart includes a null imagen_url when the product has no image", async () => {
    vi.mocked(getProduct).mockResolvedValue({
      ...productRow,
      imagen_url: null,
    } as never);
    await tools.add_to_cart.execute({ product_id: 18 });

    expect(cart[0]!.imagen_url).toBeNull();
  });

  it("multiple add_to_cart calls accumulate distinct products in one turn", async () => {
    vi.mocked(getProduct)
      .mockResolvedValueOnce({
        id: 1,
        nombre: "Producto A",
        categoria: "GPU",
        precio: 10,
        stock: 5,
        fecha_ingreso: "2025-01-01",
        imagen_url: null,
      } as never)
      .mockResolvedValueOnce({
        id: 2,
        nombre: "Producto B",
        categoria: "CPU",
        precio: 20,
        stock: 5,
        fecha_ingreso: "2025-01-01",
        imagen_url: null,
      } as never);

    await tools.add_to_cart.execute({ product_id: 1 });
    await tools.add_to_cart.execute({ product_id: 2 });

    expect(cart).toHaveLength(2);
    expect(cart.map((i) => i.product_id)).toEqual([1, 2]);
  });

  it("add_to_cart increments the cantidad of an existing item", async () => {
    cart = [itemA];
    const result = await tools.add_to_cart.execute({ product_id: 1 });

    expect(result).toContain("Incrementé");
    expect(cart).toHaveLength(1);
    expect(cart[0]!.cantidad).toBe(2);
    expect(vi.mocked(getProduct)).not.toHaveBeenCalled();
  });

  it("add_to_cart increments an existing item by the given cantidad", async () => {
    cart = [{ ...itemA, cantidad: 2 }];
    await tools.add_to_cart.execute({ product_id: 1, cantidad: 4 });

    expect(cart).toHaveLength(1);
    expect(cart[0]!.cantidad).toBe(6);
  });

  it("add_to_cart handles a product not found without mutating the cart", async () => {
    vi.mocked(getProduct).mockResolvedValue(null as never);
    const result = await tools.add_to_cart.execute({ product_id: 999 });

    expect(result).toContain("No encontré");
    expect(cart).toEqual([]);
    expect(writer.write).not.toHaveBeenCalled();
  });

  it("remove_from_cart removes the item and emits a data-cart part", async () => {
    cart = [itemA, itemB];
    const result = await tools.remove_from_cart.execute({ product_id: 1 });

    expect(result).toContain("Quité");
    expect(cart).toEqual([itemB]);
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-cart",
      data: { cart },
    });
  });

  it("remove_from_cart reports when the item is absent", async () => {
    cart = [itemA];
    const result = await tools.remove_from_cart.execute({ product_id: 99 });

    expect(result).toContain("no estaba en el carrito");
    expect(cart).toEqual([itemA]);
  });

  it("clear_cart empties the cart and emits a data-cart part", async () => {
    cart = [itemA, itemB];
    const result = await tools.clear_cart.execute({});

    expect(result).toContain("Vaciamos");
    expect(cart).toEqual([]);
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-cart",
      data: { cart: [] },
    });
  });

  it("view_cart returns a summary and emits a data-cart part", async () => {
    cart = [itemA, itemB];
    const result = await tools.view_cart.execute({});

    expect(result).toContain("Producto A");
    expect(result).toContain("Producto B");
    expect(result).toContain("2");
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-cart",
      data: { cart },
    });
  });

  it("view_cart returns 'vacío' when the cart is empty", async () => {
    const result = await tools.view_cart.execute({});

    expect(result).toContain("vacío");
    expect(writer.write).toHaveBeenCalledWith({
      type: "data-cart",
      data: { cart: [] },
    });
  });
});

describe("store-agent cart — llamadas en paralelo", () => {
  it("conserva todos los productos cuando el modelo los agrega a la vez", async () => {
    let cart: CartItem[] = [];
    vi.mocked(getProduct).mockImplementation((async (_s: unknown, i: { product_id: number }) => ({
      ...productRow,
      id: i.product_id,
    })) as never);
    const tools = buildStoreAgentTools({
      supabase: {} as never,
      sessionId: "s",
      deviceId: "d",
      logPrefix: "[test]",
      getWriter: () => undefined,
      getCart: () => cart,
      setCart: (c) => {
        cart = c;
      },
    });
    await Promise.all([1, 2, 2].map((product_id) => tools.add_to_cart.execute({ product_id, cantidad: 1 })));
    expect(cart.map((i) => [i.product_id, i.cantidad])).toEqual([[1, 1], [2, 2]]);
  });
});

describe("get_customer_context", () => {
  const tool = (deviceId: string | null) => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    const tools = buildStoreAgentTools({
      supabase: { rpc } as never,
      sessionId: "sess-1",
      deviceId,
      logPrefix: "[test]",
      getWriter: () => undefined,
      getCart: () => [],
      setCart: () => undefined,
    });
    return { rpc, get: tools.get_customer_context };
  };

  it("usa el dispositivo de la petición aunque el modelo pida otro", async () => {
    const { rpc, get } = tool("dev-1");
    await get.execute({ device_id: "dev-ajeno" } as never);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("get_customer_context", { p_device_id: "dev-1" });
  });

  it("no ofrece al modelo ningún campo para elegir el dispositivo", () => {
    expect(Object.keys(tool("dev-1").get.inputSchema.shape)).toEqual([]);
  });

  it("sin dispositivo no consulta la base", async () => {
    const { rpc, get } = tool(null);
    expect(await get.execute({})).toEqual({ recent_orders: [], preferences: [] });
    expect(rpc).not.toHaveBeenCalled();
  });
});
