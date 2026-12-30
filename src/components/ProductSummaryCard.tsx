/**
 * ProductSummaryCard — compact horizontal summary of a single product,
 * rendered ONE PER PRODUCT as its own short message bubble INSIDE the chat
 * log (`<ol role="log">` in `ChatShell`).
 *
 * This is the "card resumida" tier: a quick-scan chip the user meets in the
 * conversation flow. It deliberately omits the long `descripcion`, the full
 * spec list, the stock badge, and the "Ver detalle" link — those live on the
 * detailed `ProductCard` in the bottom "Productos sugeridos" rail.
 *
 * Layout (Tailwind v4, CSS tokens only — no hardcoded hex):
 *   - Small thumbnail (~64×64) on the left; falls back to an inline SVG
 *     placeholder (role="img" + aria-label) on missing/broken images.
 *   - Right column: brand eyebrow (marca → categoria), bold name (clamped to
 *     2 lines), formatted price, optional rating chip, and up to 2 spec chips.
 *
 * Accessibility:
 *   - `<article aria-labelledby={titleId}>` so the product name is the
 *     accessible name of the card.
 *   - Thumbnail `<img alt={nombre}>`; placeholder carries role="img" +
 *     aria-label="Imagen no disponible".
 */

import { useState } from "react";
import type { Product } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";

interface ProductSummaryCardProps {
  product: Product;
}

/**
 * Inline SVG placeholder — 1:1 (64×64 viewBox), generic chip motif. No
 * network call, no `<img>`. Decorative but accessible via role + aria-label.
 */
function SummaryPlaceholder() {
  return (
    <svg
      role="img"
      aria-label="Imagen no disponible"
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
      className="h-16 w-16 shrink-0 rounded-(--radius-md) bg-(--color-surface) text-(--color-ink-muted)"
    >
      <rect
        x="8"
        y="8"
        width="48"
        height="48"
        rx="8"
        fill="currentColor"
        opacity="0.15"
      />
      <rect
        x="22"
        y="26"
        width="20"
        height="16"
        rx="3"
        fill="currentColor"
        opacity="0.4"
      />
    </svg>
  );
}

export function ProductSummaryCard({ product }: ProductSummaryCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const titleId = `product-${product.id}-summary-name`;
  // Brand eyebrow: prefer the explicit marca; fall back to categoria so the
  // bubble always carries category context when the brand is unknown.
  const brand = product.marca ?? product.categoria;
  // Cap spec chips at 2 for a compact footprint.
  const specs = product.especificaciones?.slice(0, 2) ?? [];
  const showImage = Boolean(product.imagen_url) && !imgFailed;

  return (
    <article
      aria-labelledby={titleId}
      className="flex items-center gap-3 rounded-(--radius-lg) border border-(--color-border) bg-(--color-surface-raised) p-3 transition hover:border-(--color-accent)/40 hover:ring-1 hover:ring-(--color-accent)/40"
    >
      {showImage ? (
        <img
          src={product.imagen_url!}
          alt={product.nombre}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-16 w-16 shrink-0 rounded-(--radius-md) bg-(--color-surface) object-cover"
        />
      ) : (
        <SummaryPlaceholder />
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {brand ? (
          <span className="text-[0.625rem] font-semibold uppercase tracking-wide text-(--color-ink-muted)">
            {brand}
          </span>
        ) : null}

        <h3
          id={titleId}
          className="line-clamp-2 text-sm font-semibold leading-tight text-(--color-ink)"
        >
          {product.nombre}
        </h3>

        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-(--color-ink)">
            {formatPrice(product.precio)}
          </span>
          {typeof product.rating === "number" ? (
            <span
              className="shrink-0 rounded-full bg-(--color-accent)/15 px-1.5 py-0.5 text-[0.6875rem] font-medium text-(--color-accent) ring-1 ring-inset ring-(--color-accent)/30"
              aria-label={`Valoración: ${product.rating} de 5`}
            >
              ★ {product.rating}
            </span>
          ) : null}
        </div>

        {specs.length > 0 ? (
          <ul className="flex flex-wrap gap-1" aria-label="Especificaciones">
            {specs.map((spec, i) => (
              <li
                key={i}
                className="max-w-full truncate rounded-(--radius-sm) bg-(--color-surface) px-1.5 py-0.5 text-[0.625rem] text-(--color-ink-muted) ring-1 ring-inset ring-(--color-border)"
              >
                {spec}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </article>
  );
}

export default ProductSummaryCard;
