/**
 * ProductsPanel component test — right-hand vertical product list (Feature 2).
 *
 * Covers:
 *   - header "Productos sugeridos" renders as an `<h2>`.
 *   - the panel is a named landmark (`aria-label="Productos sugeridos"`).
 *   - each product renders as a full-width detailed `ProductCard`.
 *   - the cards are stacked as a vertical list (one per `<li>`).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProductsPanel } from "@/components/ProductsPanel";
import type { Product } from "@/lib/schemas";

afterEach(() => {
  cleanup();
});

const products: Product[] = [
  {
    id: 1,
    nombre: "RTX 4060",
    categoria: "Tarjetas Gráficas",
    precio: 599.99,
    stock: 10,
    fecha_ingreso: "2025-08-15",
  },
  {
    id: 2,
    nombre: "Ryzen 7 7700X",
    categoria: "Procesadores",
    precio: 449.5,
    stock: 3,
    fecha_ingreso: "2025-09-01",
  },
];

describe("<ProductsPanel />", () => {
  it("renders a header with the label 'Productos sugeridos'", () => {
    render(<ProductsPanel products={products} />);

    expect(
      screen.getByRole("heading", { name: /productos sugeridos/i }),
    ).toBeInTheDocument();
  });

  it("exposes the panel as a named landmark", () => {
    render(<ProductsPanel products={products} />);

    expect(screen.getByLabelText("Productos sugeridos")).toBeInTheDocument();
  });

  it("renders one detailed ProductCard per product", () => {
    render(<ProductsPanel products={products} />);

    const panel = screen.getByLabelText("Productos sugeridos");
    expect(within(panel).getByText("RTX 4060")).toBeInTheDocument();
    expect(within(panel).getByText("Ryzen 7 7700X")).toBeInTheDocument();
  });

  it("stacks the cards as a vertical list (one <li> per product)", () => {
    const { container } = render(<ProductsPanel products={products} />);

    const list = container.querySelector("ul");
    expect(list).not.toBeNull();
    const items = container.querySelectorAll("li");
    expect(items).toHaveLength(products.length);
    // Each item is a direct child of the vertical scroll list.
    expect(items[0]!.parentElement).toBe(list);
  });

  it("renders products reversed so the most recent recommendation is at the top", () => {
    const { container } = render(<ProductsPanel products={products} />);

    // `products` is ordered oldest-first here ([1] RTX 4060, [2] Ryzen).
    // The panel reverses it, so the last-recommended product (Ryzen, id 2)
    // is the first card.
    const items = container.querySelectorAll("li");
    expect(items[0]).toHaveTextContent("Ryzen 7 7700X");
    expect(items[1]).toHaveTextContent("RTX 4060");
  });

  it("renders no cards when the list is empty", () => {
    render(<ProductsPanel products={[]} />);

    const panel = screen.getByLabelText("Productos sugeridos");
    expect(within(panel).queryAllByRole("article")).toHaveLength(0);
  });

  it("renders an 'Añadir al carrito' button per card when onAdd is provided", () => {
    render(<ProductsPanel products={products} onAdd={vi.fn()} />);

    const panel = screen.getByLabelText("Productos sugeridos");
    expect(
      within(panel).getAllByRole("button", { name: /añadir al carrito/i }),
    ).toHaveLength(products.length);
  });

  it("'Añadir al carrito' fires onAdd with the product id", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    render(<ProductsPanel products={products} onAdd={onAdd} />);

    const addButtons = screen.getAllByRole("button", {
      name: /añadir al carrito/i,
    });
    // Top card after reversal is the LAST-recommended product (Ryzen, id 2).
    await user.click(addButtons[0]!);

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith(2);
  });

  it("renders no 'Añadir al carrito' button when onAdd is absent", () => {
    render(<ProductsPanel products={products} />);

    const panel = screen.getByLabelText("Productos sugeridos");
    expect(
      within(panel).queryByRole("button", { name: /añadir al carrito/i }),
    ).not.toBeInTheDocument();
  });
});