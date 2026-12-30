/**
 * ProductsPanel — productos sugeridos dentro de la conversación, en una
 * cuadrícula. Se usa cuando la respuesta trae productos pero el texto no los
 * presenta uno a uno (en ese caso van las `ProductRecommendationCard`).
 *
 * El `<aside aria-label="Productos sugeridos">` les da un nombre a los lectores
 * de pantalla.
 */

import type { Product } from "@/lib/schemas";
import { ProductCard } from "@/components/ProductCard";

interface ProductsPanelProps {
  products: Product[];
  /** Called when a card's "Añadir al carrito" button is pressed. */
  onAdd?: (productId: number) => void;
  /** Ids que ya están en el carrito. */
  enCarrito?: ReadonlySet<number>;
}

export function ProductsPanel({ products, onAdd, enCarrito }: ProductsPanelProps) {
  return (
    <aside
      aria-label="Productos sugeridos"
      className="flex w-full flex-col gap-3"
    >
      <h2 className="font-display text-base font-semibold text-(--color-ink)">
        Productos sugeridos
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {/* The products arrive most-recent-first (recommendation rules append
            the newest suggestions last). Render them REVERSED so the most
            recent recommendation appears at the TOP. */}
        {[...products].reverse().map((product) => (
          <li key={`products-panel-${product.id}`}>
            <ProductCard
              product={product}
              onAddToCart={onAdd ? () => onAdd(product.id) : undefined}
              enCarrito={enCarrito?.has(product.id)}
            />
          </li>
        ))}
      </ul>
    </aside>
  );
}

export default ProductsPanel;