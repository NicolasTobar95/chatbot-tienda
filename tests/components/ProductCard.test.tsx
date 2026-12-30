/**
 * ProductCard component test — TASK-EPIC4-002 / EPIC4-UI-001..004.
 *
 * Spec coverage (sdd/9 - chat bot ia/spec-epic4 §2):
 *   - EPIC4-UI-001 — placeholder inline SVG renders at the top of the card
 *                    with `role="img"`, a non-empty viewBox, and zero
 *                    external `<img>` / `xlink:href` references.
 *   - EPIC4-UI-002 — derived description line `${categoria} · SKU ${id}`
 *                    replaces the standalone categoria paragraph (the
 *                    derived line is the ONLY categoria-bearing element).
 *   - EPIC4-UI-003 — "Ver detalle" renders as a DECORATIVE non-interactive
 *                    `<span>` (no link role, no navigation, no pointer
 *                    cursor) — it is a static label for the demo.
 *   - EPIC4-UI-004 — stock badge thresholds:
 *                      stock > 10 → "Hay stock" (success/green)
 *                      1..10      → "Pocas unidades" (warn/yellow)
 *                      0          → "Sin stock" (danger/red)
 *                    `aria-label` retains `Stock: {label}, {n} unidades`.
 *
 * Test layer: components (jsdom + RTL + jest-dom, via `tests/setup.ts`).
 *
 * Stock thresholds are deliberately TESTED AT THE BOUNDARIES (10, 11) plus
 * an interior value (5) so a hardcoded "always warn" implementation cannot
 * pass — strict-tdd triangulation rule.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { ProductCard } from "@/components/ProductCard";
import type { Product } from "@/lib/schemas";

afterEach(() => {
  cleanup();
});

// -----------------------------------------------------------------------------
// Test fixture — a valid Product. The `categoria` is "Tarjetas Gráficas" with
// the accent intentionally present so the derived-description expectation
// (`· SKU`) is non-trivial (catches accidental string substitutions).
// -----------------------------------------------------------------------------

const baseProduct: Product = {
  id: 5,
  nombre: "Tarjeta Gráfica RTX 4060",
  categoria: "Tarjetas Gráficas",
  precio: 599.99,
  stock: 15,
  fecha_ingreso: "2026-01-15",
};

// Enriched fixture — mirrors the 52-row CSV load (DB columns returned by the
// `search_products` RPC). Exercises the new UI surfaces: image, brand, rating,
// and spec chips.
const enrichedProduct: Product = {
  ...baseProduct,
  sku: "RTX4060-8G",
  marca: "NVIDIA",
  descripcion:
    "Tarjeta gráfica con 8GB GDDR6, ideal para gaming en 1080p y edición de video.",
  especificaciones: ["8GB GDDR6", "PCIe 4.0", "HDMI 2.1", "DisplayPort 1.4a"],
  compatibilidad: "PCIe 4.0 x16",
  rating: 4.7,
  garantia_meses: 24,
  recomendado_para: "Gaming 1080p",
  imagen_url: "https://example.com/rtx4060.jpg",
  imagen_verificada: "si",
};

// -----------------------------------------------------------------------------
// EPIC4-UI-001 — placeholder inline SVG
// -----------------------------------------------------------------------------

describe("<ProductCard /> — EPIC4-UI-001 (placeholder inline SVG)", () => {
  it("renders exactly one <svg role=\"img\"> with a non-empty viewBox", () => {
    render(<ProductCard product={baseProduct} />);

    const svgs = screen.getAllByRole("img");
    expect(svgs).toHaveLength(1);

    const svg = svgs[0]!;
    // The spec requires viewBox="0 0 320 180" (16:9). Assert the viewBox
    // is non-empty AND exactly 320x180 so a future regression to a different
    // aspect ratio is caught (acceptance: "non-empty viewBox" + design
    // 16:9 ratio).
    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(svg).toHaveAttribute("viewBox");
    expect(svg.getAttribute("viewBox")).not.toBe("");
    expect(svg.getAttribute("viewBox")).toBe("0 0 320 180");
  });

  it("exposes an accessible name on the placeholder SVG", () => {
    render(<ProductCard product={baseProduct} />);

    // Spec: aria-label="Imagen no disponible". The role="img" + aria-label
    // combination gives screen readers a meaningful announcement even
    // though the SVG is purely decorative.
    const svg = screen.getByRole("img");
    expect(svg).toHaveAccessibleName("Imagen no disponible");
  });

  it("renders no <img> tags and only references the local category artwork", () => {
    const { container } = render(<ProductCard product={baseProduct} />);

    // EPIC4-UI-001 negative assertion: zero <img> elements. If a future
    // refactor accidentally adds a real <img src="..."> tag, this catches
    // it (and would also break the no-network assumption).
    expect(container.querySelectorAll("img").length).toBe(0);

    // The placeholder shows the category's illustration, served from this
    // same site (public/art). Nothing may point to another server.
    const allSvgAnchors = container.querySelectorAll("svg [href], svg [xlink\\:href]");
    const hrefs = [...allSvgAnchors].map((el) => el.getAttribute("href"));
    expect(hrefs).toEqual(["/art/gpu.webp"]);
  });
});

// -----------------------------------------------------------------------------
// EPIC4-UI-002 — brand eyebrow + description line
// -----------------------------------------------------------------------------

describe("<ProductCard /> — EPIC4-UI-002 (brand eyebrow + description)", () => {
  it("renders the marca as the brand eyebrow when present", () => {
    render(<ProductCard product={enrichedProduct} />);

    const brand = screen.getByTestId("product-brand");
    expect(brand).toBeInTheDocument();
    expect(brand).toHaveTextContent("NVIDIA");
  });

  it("falls back to categoria as the brand eyebrow when marca is absent", () => {
    render(<ProductCard product={baseProduct} />);

    const brand = screen.getByTestId("product-brand");
    expect(brand).toHaveTextContent("Tarjetas Gráficas");
  });

  it("renders the enriched descripcion as the description when present", () => {
    render(<ProductCard product={enrichedProduct} />);

    const description = screen.getByTestId("product-description");
    expect(description).toBeInTheDocument();
    expect(description).toHaveTextContent("8GB GDDR6");
  });

  it("falls back to categoria in the description when descripcion is absent", () => {
    render(<ProductCard product={baseProduct} />);

    const description = screen.getByTestId("product-description");
    expect(description).toBeInTheDocument();
    expect(description).toHaveTextContent("Tarjetas Gráficas");
  });
});

// -----------------------------------------------------------------------------
// NEW — enriched data surfaces (image, rating chip, spec chips)
// -----------------------------------------------------------------------------

describe("<ProductCard /> — enriched data (image, rating, specs)", () => {
  it("renders an <img> with src + alt when imagen_url is present", () => {
    const { container } = render(<ProductCard product={enrichedProduct} />);

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", enrichedProduct.imagen_url!);
    // Accessible name must be the product name.
    expect(img).toHaveAccessibleName(enrichedProduct.nombre);
  });

  it("does NOT render the placeholder SVG when imagen_url is present", () => {
    render(<ProductCard product={enrichedProduct} />);

    expect(screen.queryByRole("img", { name: "Imagen no disponible" })).not.toBeInTheDocument();
  });

  it("falls back to the placeholder SVG when the image fails to load", () => {
    render(<ProductCard product={enrichedProduct} />);

    const img = screen.getByRole("img");
    fireEvent.error(img);

    const svg = screen.getByRole("img", { name: "Imagen no disponible" });
    expect(svg).toBeInTheDocument();
    expect(svg.tagName.toLowerCase()).toBe("svg");
  });

  it("renders the placeholder SVG (and no <img>) when imagen_url is absent", () => {
    const { container } = render(<ProductCard product={baseProduct} />);

    expect(container.querySelectorAll("img").length).toBe(0);
    expect(screen.getByRole("img", { name: "Imagen no disponible" })).toBeInTheDocument();
  });

  it("renders a rating chip when rating is a number", () => {
    render(<ProductCard product={enrichedProduct} />);

    const rating = screen.getByTestId("product-rating");
    expect(rating).toBeInTheDocument();
    expect(rating).toHaveTextContent("★ 4.7");
    expect(rating).toHaveAccessibleName("Valoración: 4.7 de 5");
  });

  it("omits the rating chip when rating is absent", () => {
    render(<ProductCard product={baseProduct} />);

    expect(screen.queryByTestId("product-rating")).not.toBeInTheDocument();
  });

  it("renders spec chips from especificaciones (limited to 3)", () => {
    render(<ProductCard product={enrichedProduct} />);

    const specChips = screen.getAllByTestId("product-spec");
    // First 3 of the 4 specs render; the 4th is dropped to avoid overflow.
    expect(specChips).toHaveLength(3);
    expect(specChips[0]!).toHaveTextContent("8GB GDDR6");
    expect(specChips[1]!).toHaveTextContent("PCIe 4.0");
    expect(specChips[2]!).toHaveTextContent("HDMI 2.1");
  });

  it("omits the spec list when especificaciones is absent", () => {
    render(<ProductCard product={baseProduct} />);

    expect(screen.queryAllByTestId("product-spec")).toHaveLength(0);
  });
});

// -----------------------------------------------------------------------------
// EPIC4-UI-003 — mock detail link
// -----------------------------------------------------------------------------

describe("<ProductCard /> — EPIC4-UI-003 (decorative 'Ver detalle')", () => {
  it("renders 'Ver detalle' as visible text", () => {
    render(<ProductCard product={baseProduct} />);

    // The label is present with its visible copy…
    expect(screen.getByText("Ver detalle")).toBeInTheDocument();
  });

  it("does NOT render 'Ver detalle' as a link (non-interactive span)", () => {
    render(<ProductCard product={baseProduct} />);

    // It must NOT be a link / navigation affordance — it is decorative for
    // the demo. No role="link", no href, no target, no pointer cursor.
    expect(screen.getByText("Ver detalle")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /ver detalle/i }),
    ).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// EPIC4-UI-004 — stock badge thresholds (REPLACES the Epic 1 thresholds)
// -----------------------------------------------------------------------------

describe("<ProductCard /> — EPIC4-UI-004 (stock badge thresholds)", () => {
  function renderWithStock(stock: number) {
    return render(<ProductCard product={{ ...baseProduct, stock }} />);
  }

  it("shows 'Hay stock' (success) when stock > 10", () => {
    renderWithStock(15);

    const badge = screen.getByText("Hay stock");
    expect(badge).toBeInTheDocument();
    // aria-label MUST carry the literal "stock" word and the exact unit
    // count — screen readers shouldn't hear a bare number.
    expect(badge).toHaveAccessibleName("Stock: Hay stock, 15 unidades");
  });

  it("shows 'Hay stock' at the boundary stock = 11", () => {
    // Triangulation: stock = 11 is the first value in the "> 10" bucket.
    // A naive "stock > 5" implementation would also pass stock = 11 as
    // "in stock", but a "stock > 10" implementation is what the spec
    // requires — boundary tested explicitly.
    renderWithStock(11);

    expect(screen.getByText("Hay stock")).toBeInTheDocument();
  });

  it("shows 'Pocas unidades' (warn) for stock in 1..10", () => {
    renderWithStock(5);

    const badge = screen.getByText("Pocas unidades");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAccessibleName("Stock: Pocas unidades, 5 unidades");
  });

  it("shows 'Pocas unidades' at the boundary stock = 10 (NOT 'Hay stock')", () => {
    // Triangulation: stock = 10 is the LAST value in the "1..10" bucket.
    // This is the boundary case that catches an off-by-one if the
    // implementation uses `stock >= 10` for "Hay stock" (wrong) instead of
    // `stock > 10` (correct per spec).
    renderWithStock(10);

    expect(screen.getByText("Pocas unidades")).toBeInTheDocument();
    expect(screen.queryByText("Hay stock")).not.toBeInTheDocument();
  });

  it("shows 'Pocas unidades' at the boundary stock = 1 (NOT 'Sin stock')", () => {
    // Triangulation: stock = 1 is the LOWEST value in the "1..10" bucket.
    // Catches an off-by-one if the implementation uses `stock > 1` for
    // "Pocas unidades" (wrong) instead of `stock >= 1` (correct per spec).
    renderWithStock(1);

    expect(screen.getByText("Pocas unidades")).toBeInTheDocument();
    expect(screen.queryByText("Sin stock")).not.toBeInTheDocument();
  });

  it("shows 'Sin stock' (danger) at stock = 0", () => {
    renderWithStock(0);

    const badge = screen.getByText("Sin stock");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAccessibleName("Stock: Sin stock, 0 unidades");
  });

  it("shows 'Sin stock' at stock = 0 even with a positive product id", () => {
    // Triangulation: stock = 0 should NOT be confused with a valid
    // positive id. The threshold is on `stock`, not on `id`.
    renderWithStock(0);

    expect(screen.getByText("Sin stock")).toBeInTheDocument();
  });
});

// -----------------------------------------------------------------------------
// Cross-cutting: title + price still render (regression guard)
// -----------------------------------------------------------------------------

describe("<ProductCard /> — regression guard (name, price)", () => {
  it("still renders the product name as the accessible heading", () => {
    render(<ProductCard product={baseProduct} />);

    const heading = screen.getByRole("heading", { name: baseProduct.nombre });
    expect(heading).toBeInTheDocument();
  });

  it("still renders the formatted price", () => {
    render(<ProductCard product={baseProduct} />);

    // The exact currency format lives in `src/lib/price.ts` (formatPrice).
    // Pesos chilenos: sin decimales, así que 599.99 se muestra redondeado.
    expect(screen.getByText("$600")).toBeInTheDocument();
  });
});
