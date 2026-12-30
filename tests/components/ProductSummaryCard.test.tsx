/**
 * ProductSummaryCard test — two-tier display (TASK: card resumida).
 *
 * Asserts the compact summary bubble renders the expected minimal surface:
 *   - thumbnail `<img>` when `imagen_url` is present, placeholder SVG
 *     (role="img" + aria-label) otherwise;
 *   - brand eyebrow (marca → categoria);
 *   - formatted price via `formatPrice`;
 *   - rating chip only when `rating` is a number;
 *   - at most 2 spec chips.
 *
 * The detailed `ProductCard` surfaces (description, stock badge, "Ver
 * detalle" link) are intentionally NOT asserted here — they belong to the
 * bottom rail tier.
 */

import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ProductSummaryCard } from "@/components/ProductSummaryCard";
import type { Product } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";

const baseProduct: Product = {
  id: 1,
  nombre: "RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 10,
  fecha_ingreso: "2025-08-15",
};

describe("<ProductSummaryCard /> — compact summary surface", () => {
  it("renders the product thumbnail <img> when imagen_url is present", () => {
    const product: Product = { ...baseProduct, imagen_url: "https://x/y.jpg" };
    render(<ProductSummaryCard product={product} />);

    const img = screen.getByRole("img", { name: "RTX 4060" });
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute("src", "https://x/y.jpg");
    expect(img.getAttribute("alt")).toBe("RTX 4060");
  });

  it("falls back to the 'Imagen no disponible' placeholder when imagen_url is missing", () => {
    render(<ProductSummaryCard product={baseProduct} />);

    const placeholder = screen.getByRole("img", {
      name: "Imagen no disponible",
    });
    expect(placeholder).toBeInTheDocument();
    expect(placeholder.tagName.toLowerCase()).toBe("svg");
  });

  it("shows the marca eyebrow, falling back to categoria", () => {
    const branded: Product = { ...baseProduct, marca: "Acme" };
    const { rerender } = render(<ProductSummaryCard product={branded} />);
    expect(screen.getByText("Acme")).toBeInTheDocument();

    rerender(<ProductSummaryCard product={baseProduct} />);
    // No marca → eyebrow falls back to categoria.
    expect(screen.getByText("Tarjetas Gráficas")).toBeInTheDocument();
  });

  it("formats the price via formatPrice", () => {
    render(<ProductSummaryCard product={baseProduct} />);
    const expected = formatPrice(baseProduct.precio);
    const node = screen.getByText(
      (_content, element) =>
        element?.tagName === "SPAN" &&
        (element?.textContent ?? "").trim() === expected,
    );
    expect(node).toBeInTheDocument();
  });

  it("renders the rating chip only when rating is a number", () => {
    const rated: Product = { ...baseProduct, rating: 4.5 };
    const { rerender } = render(<ProductSummaryCard product={rated} />);

    const chip = screen.getByText("★ 4.5");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveAttribute("aria-label", "Valoración: 4.5 de 5");

    rerender(<ProductSummaryCard product={baseProduct} />);
    expect(screen.queryByText(/★/)).not.toBeInTheDocument();
  });

  it("renders at most 2 spec chips", () => {
    const withSpecs: Product = {
      ...baseProduct,
      especificaciones: ["8GB GDDR6", "PCIe 4.0", "Ray Tracing", "HDMI 2.1"],
    };
    render(<ProductSummaryCard product={withSpecs} />);

    const list = screen.getByRole("list", { name: "Especificaciones" });
    const chips = within(list).getAllByRole("listitem");
    expect(chips).toHaveLength(2);
    expect(within(list).getByText("8GB GDDR6")).toBeInTheDocument();
    expect(within(list).getByText("PCIe 4.0")).toBeInTheDocument();
    expect(within(list).queryByText("Ray Tracing")).not.toBeInTheDocument();
  });

  it("omits the spec list when there are no especificaciones", () => {
    render(<ProductSummaryCard product={baseProduct} />);
    expect(
      screen.queryByRole("list", { name: "Especificaciones" }),
    ).not.toBeInTheDocument();
  });

  it("does NOT render the detailed 'Ver detalle' link or stock badge", () => {
    render(<ProductSummaryCard product={baseProduct} />);
    expect(
      screen.queryByRole("link", { name: /ver detalle/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/hay stock|sin stock|pocas unidades/i)).not.toBeInTheDocument();
  });
});
