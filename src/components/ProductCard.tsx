/**
 * ProductCard — single product tile rendered in the chat's products rail.
 *
 * Renders: product image (or placeholder SVG fallback), brand eyebrow,
 *          title, description, optional rating chip, spec chips, formatted
 *          price, stock badge, and a mock detail link.
 *
 * Stock is bucketed into three discrete states so the badge carries
 * information, not just decoration:
 *   - in stock      (stock > 10)  → "Hay stock"      accent success color
 *   - low stock     (1..10)       → "Pocas unidades" warn color
 *   - out of stock  (stock === 0) → "Sin stock"      danger color
 *
 * Accessibility:
 *   - The product image has a meaningful `alt` (product name). On load
 *     failure it falls back to the decorative placeholder SVG, which
 *     exposes role="img" + aria-label="Imagen no disponible".
 *   - The article has `aria-labelledby` pointing at the title element so
 *     screen readers announce the product name as the accessible name.
 *   - The rating chip and stock badge each carry aria-labels so they don't
 *     read as bare numbers to assistive tech.
 *   - "Ver detalle" is a DECORATIVE non-interactive `<span>` for this demo:
 *     it has no link role, no navigation, and no pointer cursor. It is
 *     intentionally not a focusable element, so no focus ring is needed.
 */

import { useState } from "react";
import type { Product } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";
import { ProductArt } from "@/components/ProductArt";
import { BotonAgregar } from "@/components/BotonAgregar";

interface ProductCardProps {
  product: Product;
  headingId?: string;
  /**
   * When provided, renders a small "Añadir al carrito" button to the right of
   * "Ver detalle" that calls this callback with the product id. Absent (cart
   * items / other uses) → no extra UI, no behavior change.
   */
  onAddToCart?: () => void;
  /** Ya está en el carrito: el botón se reemplaza por una confirmación. */
  enCarrito?: boolean;
}

type StockState = "in-stock" | "low-stock" | "out-of-stock";

/**
 * Resolve the stock state from the raw count.
 *
 * Boundary semantics:
 *   - stock > 10  → in-stock      (e.g. 11, 12, ...)
 *   - 1 <= stock <= 10 → low-stock (e.g. 1, 10)
 *   - stock <= 0  → out-of-stock   (0 and negative — DB has a CHECK
 *                                    constraint but defensive at the UI)
 *
 * Note: order matters. The first guard that matches wins.
 */
function resolveStockState(stock: number): StockState {
  if (stock <= 0) return "out-of-stock";
  if (stock <= 10) return "low-stock";
  return "in-stock";
}

const STOCK_COPY: Record<StockState, { label: string; tone: string }> = {
  "in-stock": {
    label: "Hay stock",
    tone: "bg-(--color-success)/15 text-(--color-success) ring-(--color-success)/30",
  },
  "low-stock": {
    label: "Pocas unidades",
    tone: "bg-(--color-warn)/15 text-(--color-warn) ring-(--color-warn)/30",
  },
  "out-of-stock": {
    label: "Sin stock",
    tone: "bg-(--color-danger)/15 text-(--color-danger) ring-(--color-danger)/30",
  },
};

export function ProductCard({ product, headingId, onAddToCart, enCarrito = false }: ProductCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const stockState = resolveStockState(product.stock);
  const stockVisual = STOCK_COPY[stockState];
  const titleId = headingId ?? `product-${product.id}-name`;

  // Brand eyebrow: prefer the explicit marca; fall back to categoria so the
  // tile always carries a category context when the brand is unknown.
  const brand = product.marca ?? product.categoria;
  // Description: prefer the enriched descripcion; fall back to categoria.
  const description = product.descripcion ?? product.categoria;
  // Spec chips: limit to the first 3 to avoid card overflow.
  const specs = product.especificaciones?.slice(0, 3) ?? [];
  const showImage = Boolean(product.imagen_url) && !imgFailed;

  return (
    <article
      aria-labelledby={titleId}
      className="group flex h-full w-full flex-col rounded-(--radius-xl) border border-(--color-border) bg-(--color-surface-raised) p-2 shadow-(--shadow-bubble) transition duration-200 hover:-translate-y-0.5 hover:border-(--color-accent-2)/70"
    >
      {/* Foto, o ilustración de la categoría. */}
      <div className="aspect-video w-full overflow-hidden rounded-(--radius-lg)">
        {showImage ? (
          <img
            src={product.imagen_url!}
            alt={product.nombre}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="h-full w-full rounded-(--radius-md) object-cover object-center"
          />
        ) : (
          <ProductArt categoria={product.categoria} />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-1.5 pb-1 pt-3">
        <header className="flex flex-col gap-1">
          <div className="flex items-start justify-between gap-2">
            <span
              data-testid="product-brand"
              className="text-[0.8125rem] font-medium text-(--color-accent)"
            >
              {brand}
            </span>
            {/* Decorative "Ver detalle" for the demo. Resolved decision: NOT
                interactive — no link role, no navigation, no pointer cursor.
                Intentionally a plain <span> so it reads as a static label. */}
            <span className="flex items-center gap-2">
              <span className="self-start shrink-0 text-[0.8125rem] text-(--color-ink-muted)">
                Ver detalle
              </span>
            </span>
          </div>
          <div className="flex items-start justify-between gap-3">
            <h3
              id={titleId}
              className="font-display text-base font-semibold leading-tight text-(--color-ink)"
            >
              {product.nombre}
            </h3>
            {typeof product.rating === "number" ? (
              <span
                data-testid="product-rating"
                className="shrink-0 rounded-full bg-(--color-warn)/10 px-2 py-0.5 text-[0.8125rem] font-medium text-(--color-warn) ring-1 ring-inset ring-(--color-warn)/40"
                aria-label={`Valoración: ${product.rating} de 5`}
              >
                ★ {product.rating}
              </span>
            ) : null}
          </div>
        </header>

        <p
          data-testid="product-description"
          className="line-clamp-2 text-sm text-(--color-ink-muted)"
        >
          {description}
        </p>

        {specs.length > 0 ? (
          <ul className="flex flex-wrap gap-1.5" aria-label="Especificaciones">
            {specs.map((spec, i) => (
              <li
                key={i}
                data-testid="product-spec"
                className="max-w-full truncate rounded-(--radius-sm) bg-(--color-surface) px-2 py-0.5 text-[0.8125rem] text-(--color-ink-muted) ring-1 ring-inset ring-(--color-border)"
              >
                {spec}
              </li>
            ))}
          </ul>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xl font-bold tabular-nums text-(--color-ink)">
            {formatPrice(product.precio)}
          </span>
          <span
            className={`shrink-0 rounded-full px-2.5 py-1 text-[0.8125rem] font-medium ring-1 ring-inset ${stockVisual.tone}`}
            aria-label={`Stock: ${stockVisual.label}, ${product.stock} unidades`}
          >
            {stockVisual.label}
          </span>
        </div>
        {onAddToCart ? (
          <BotonAgregar
            onAdd={onAddToCart}
            enCarrito={enCarrito}
            agotado={product.stock <= 0}
          />
        ) : null}
      </div>
    </article>
  );
}
