/**
 * ProductRecommendationCard — tarjeta de producto dentro de la conversación
 * (`<ol role="log">` en `ChatShell`), una por producto recomendado.
 *
 * Imagen grande arriba (la foto o la ilustración de su categoría), marca,
 * nombre completo, disponibilidad, motivo de la recomendación, precio y botón
 * para agregarlo al carrito.
 *
 * Accesibilidad: el nombre del producto es el nombre accesible de la tarjeta;
 * el puesto y la valoración llevan `aria-label`.
 */

import { RichText } from "@/components/RichText";
import { useState } from "react";
import type { Product } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";
import { ProductArt } from "@/components/ProductArt";
import { BotonAgregar } from "@/components/BotonAgregar";

interface ProductRecommendationCardProps {
  product: Product;
  rank: number;
  recommendation: string;
  onAddToCart?: () => void;
  enCarrito?: boolean;
}

export function ProductRecommendationCard({
  product,
  rank,
  recommendation,
  onAddToCart,
  enCarrito = false,
}: ProductRecommendationCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const titleId = `rec-product-${product.id}-name`;
  const brand = product.marca ?? product.categoria;
  const showImage = Boolean(product.imagen_url) && !imgFailed;

  return (
    <article
      aria-labelledby={titleId}
      className="group flex w-full flex-col rounded-(--radius-xl) border border-(--color-border) bg-(--color-surface-raised) p-2 shadow-(--shadow-bubble) transition duration-200 hover:-translate-y-0.5 hover:border-(--color-accent-2)/70"
    >
      <div className="relative aspect-video w-full overflow-hidden rounded-(--radius-lg)">
        {showImage ? (
          <img
            src={product.imagen_url!}
            alt={product.nombre}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center"
          />
        ) : (
          <ProductArt categoria={product.categoria} />
        )}
        <span
          aria-label={`Recomendación ${rank}`}
          data-testid="rec-rank"
          className="absolute left-2 top-2 inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-(--color-canvas)/85 px-2 text-[0.8125rem] font-bold text-(--color-accent)"
        >
          {`${rank}#`}
        </span>
        {typeof product.rating === "number" ? (
          <span
            data-testid="rec-rating"
            className="absolute bottom-2 right-2 rounded-full bg-(--color-canvas)/85 px-2 py-0.5 text-[0.8125rem] font-semibold text-(--color-warn)"
            aria-label={`Valoración: ${product.rating} de 5`}
          >
            ★ {product.rating}
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-1.5 px-1.5 pb-1 pt-3">
        {brand ? (
          <span
            data-testid="rec-brand"
            className="text-[0.8125rem] font-medium text-(--color-accent)"
          >
            {brand}
          </span>
        ) : null}
        <h3
          id={titleId}
          data-testid="rec-name"
          className="font-display text-base font-semibold leading-snug text-(--color-ink)"
        >
          {product.nombre}
        </h3>
        <section data-testid="rec-recommendation" aria-label="Recomendación">
          <h4 className="sr-only">Recomendación</h4>
          <p className="whitespace-pre-wrap break-words text-sm leading-snug text-(--color-ink-muted)">
            <RichText text={recommendation} />
          </p>
        </section>
        <span
          className={`mt-auto pt-1 text-[0.8125rem] font-medium ${product.stock > 10 ? "text-(--color-success)" : product.stock > 0 ? "text-(--color-warn)" : "text-(--color-danger)"}`}
        >
          ● {product.stock > 10 ? "En stock" : product.stock > 0 ? "Últimas unidades" : "Agotado"}
        </span>
        <span className="text-xl font-bold tabular-nums text-(--color-ink)">
          {formatPrice(product.precio)}
        </span>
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

export default ProductRecommendationCard;
