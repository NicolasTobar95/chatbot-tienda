/**
 * ProductRecommendationCard test — compact per-product recommendation card.
 *
 * Asserts the compact card renders the expected surface:
 *   - compact rank marker `${rank}#` (e.g. "1#");
 *   - product `nombre` as the title (truncated);
 *   - the bot's `recommendation` text inside a clearly separated
 *     "Recomendación" section (line breaks preserved);
 *   - small thumbnail `<img>` when `imagen_url` is present, otherwise the
 *     "Imagen no disponible" placeholder SVG (graceful fallback);
 *   - price via `formatPrice`, optional rating chip, and a tiny marca eyebrow.
 *
 * Test layer: components (jsdom + RTL + jest-dom, via `tests/setup.ts`).
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ProductRecommendationCard } from "@/components/ProductRecommendationCard";
import type { Product } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";

afterEach(() => {
  cleanup();
});

const baseProduct: Product = {
  id: 1,
  nombre: "RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 10,
  fecha_ingreso: "2025-08-15",
};

const enrichedProduct: Product = {
  ...baseProduct,
  marca: "NVIDIA",
  rating: 4.7,
  especificaciones: ["8GB GDDR6", "PCIe 4.0", "HDMI 2.1", "DisplayPort 1.4a"],
  imagen_url: "https://example.com/rtx4060.jpg",
};

describe("<ProductRecommendationCard /> — merged recommendation card", () => {
  it("renders the rank marker as `${rank}#`", () => {
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation="Buena opción para gaming."
      />,
    );

    expect(screen.getByTestId("rec-rank")).toHaveTextContent("1#");
  });

  it("renders the product nombre as the title", () => {
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={2}
        recommendation="Opción equilibrada."
      />,
    );

    const name = screen.getByTestId("rec-name");
    expect(name).toBeInTheDocument();
    expect(name).toHaveTextContent("RTX 4060");
  });

  it("renders the recommendation text in the 'Recomendación' section", () => {
    const recommendation = "Opción equilibrada para gaming 1080p.";
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation={recommendation}
      />,
    );

    const section = screen.getByTestId("rec-recommendation");
    expect(section).toHaveTextContent("Recomendación");
    expect(section).toHaveTextContent(recommendation);
  });

  it("preserves line breaks in the recommendation text (whitespace-pretty)", () => {
    const recommendation = "Línea uno.\nLínea dos.";
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation={recommendation}
      />,
    );

    const section = screen.getByTestId("rec-recommendation");
    // The newline must survive into the DOM text (whitespace-pre-wrap).
    expect(section.textContent).toContain("Línea uno.\nLínea dos.");
  });

  it("falls back to the 'Imagen no disponible' placeholder when imagen_url is missing", () => {
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation="Sin imagen."
      />,
    );

    const placeholder = screen.getByRole("img", {
      name: "Imagen no disponible",
    });
    expect(placeholder).toBeInTheDocument();
    expect(placeholder.tagName.toLowerCase()).toBe("svg");
  });

  it("renders an <img> with src + alt when imagen_url is present", () => {
    const { container } = render(
      <ProductRecommendationCard
        product={enrichedProduct}
        rank={1}
        recommendation="Con imagen."
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", enrichedProduct.imagen_url!);
    expect(img).toHaveAccessibleName(enrichedProduct.nombre);
    // No placeholder SVG when a real image is present.
    expect(
      screen.queryByRole("img", { name: "Imagen no disponible" }),
    ).not.toBeInTheDocument();
  });

  it("falls back to the placeholder when the image fails to load", () => {
    render(
      <ProductRecommendationCard
        product={enrichedProduct}
        rank={1}
        recommendation="Falla la imagen."
      />,
    );

    const img = screen.getByRole("img");
    fireEvent.error(img);

    const svg = screen.getByRole("img", { name: "Imagen no disponible" });
    expect(svg).toBeInTheDocument();
    expect(svg.tagName.toLowerCase()).toBe("svg");
  });

  it("formats the price via formatPrice", () => {
    render(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation="Precio formateado."
      />,
    );

    const expected = formatPrice(baseProduct.precio);
    const node = screen.getByText(
      (_content, element) =>
        element?.tagName === "SPAN" &&
        (element?.textContent ?? "").trim() === expected,
    );
    expect(node).toBeInTheDocument();
  });

  it("renders the rating chip only when rating is a number", () => {
    const { rerender } = render(
      <ProductRecommendationCard
        product={enrichedProduct}
        rank={1}
        recommendation="Con rating."
      />,
    );

    expect(screen.getByTestId("rec-rating")).toHaveTextContent("★ 4.7");

    rerender(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation="Sin rating."
      />,
    );
    expect(screen.queryByTestId("rec-rating")).not.toBeInTheDocument();
  });

  it("shows the marca eyebrow, falling back to categoria", () => {
    const { rerender } = render(
      <ProductRecommendationCard
        product={enrichedProduct}
        rank={1}
        recommendation="Marca."
      />,
    );
    expect(screen.getByTestId("rec-brand")).toHaveTextContent("NVIDIA");

    rerender(
      <ProductRecommendationCard
        product={baseProduct}
        rank={1}
        recommendation="Categoria."
      />,
    );
    expect(screen.getByTestId("rec-brand")).toHaveTextContent(
      "Tarjetas Gráficas",
    );
  });
});
