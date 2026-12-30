/**
 * CartPanel — right-hand list of the per-conversation cart.
 *
 * The cart is a simulated shopping cart persisted in the conversation state
 * (`conversation_state.state.cart`). It is updated by the bot via the LLM
 * cart tools (`add_to_cart`, `remove_from_cart`, `clear_cart`, `view_cart`)
 * and by the client's fast-path `POST /api/cart` buttons (see
 * `src/pages/api/cart.ts`). The client refreshes this panel from the
 * `data-cart` data parts emitted on each tool call, or from the `{ cart }`
 * returned by the direct endpoint.
 *
 * Each item renders as a compact horizontal card: thumbnail image on the
 * left (or a placeholder when `imagen_url` is absent), and on the right the
 * name, category, and formatted price. A "Quitar" button removes the item;
 * a "Vaciar" button clears the whole cart. Both callbacks are optional so
 * the panel stays usable in read-only contexts.
 *
 * Accessibility: `<aside aria-label="Carrito">` provides a named landmark
 * (role "complementary"); the header is an `<h2>` so it participates in the
 * document outline. The header cart icon is decorative (`aria-hidden`).
 */

import { useEffect, useState } from "react";
import type { CartItem } from "@/lib/schemas";
import { formatPrice } from "@/lib/price";
import { Icon } from "@/components/Icon";
import { ProductArt, artePara } from "@/components/ProductArt";

interface CartPanelProps {
  cart: CartItem[];
  /** Removes a single product by id ("Quitar"). */
  removeFromCart?: (productId: number) => void;
  /** Empties the whole cart ("Vaciar"). */
  clearCart?: () => void;
  /** Increments the quantity of a product by one ("+"). */
  onIncrement?: (productId: number) => void;
  /** Decrements the quantity of a product by one ("−"). */
  onDecrement?: (productId: number, currentCantidad: number) => void;
  /** Le pide al asistente cerrar la compra. */
  onPagar?: () => void;
  /** En pantallas angostas el carrito se abre encima del chat. */
  abierto?: boolean;
  onCerrar?: () => void;
}

export function CartPanel({
  cart,
  removeFromCart,
  clearCart,
  onIncrement,
  onDecrement,
  onPagar,
  abierto = false,
  onCerrar,
}: CartPanelProps) {
  const total = cart.reduce(
    // `?? 1` guards against a legacy row that slips through without a
    // `cantidad`, so the Total never becomes NaN.
    (sum, item) => sum + item.precio * (item.cantidad ?? 1),
    0,
  );
  const unidades = cart.reduce((sum, item) => sum + (item.cantidad ?? 1), 0);

  useEffect(() => {
    if (!abierto || !onCerrar) return;
    const alPresionar = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCerrar();
    };
    document.addEventListener("keydown", alPresionar);
    return () => document.removeEventListener("keydown", alPresionar);
  }, [abierto, onCerrar]);

  return (
    <aside
      aria-label="Carrito"
      className={`${abierto ? "fixed inset-0 z-40 flex" : "hidden"} shrink-0 flex-col overflow-hidden border-l border-(--color-border) bg-(--color-surface) lg:static lg:flex lg:w-80`}
    >
      <header className="flex items-center gap-2 border-b border-(--color-border) px-4 py-3">
        <span className="marca inline-flex size-10 shrink-0 items-center justify-center rounded-(--radius-md) text-white">
          <Icon name="carrito" />
        </span>
        <div className="mr-auto">
          <h2 className="font-display text-lg font-semibold leading-tight text-(--color-ink)">
            Carrito
          </h2>
          {unidades > 0 ? (
            <p className="text-sm text-(--color-ink-muted)">
              {unidades === 1 ? "Una unidad" : `${unidades} unidades`}
            </p>
          ) : null}
        </div>
        {cart.length > 0 && clearCart ? (
          <button
            type="button"
            onClick={clearCart}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-(--radius-md) px-2.5 text-sm font-medium text-(--color-danger) transition hover:bg-(--color-danger)/15"
          >
            <Icon name="basura" className="size-4" /> Vaciar
          </button>
        ) : null}
        {onCerrar ? (
          <button
            type="button"
            onClick={onCerrar}
            aria-label="Volver al chat"
            className="inline-flex size-10 items-center justify-center rounded-(--radius-md) text-(--color-ink) hover:bg-(--color-surface-raised) lg:hidden"
          >
            <Icon name="cerrar" />
          </button>
        ) : null}
      </header>
      <ul className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        {cart.length === 0 ? (
          <li className="m-auto flex flex-col items-center gap-2 py-10 text-center text-(--color-ink-muted)">
            <img src="/art/gabinete.webp" alt="" className="h-32 w-auto opacity-90" />
            <span className="font-semibold text-(--color-ink)">Vacío</span>
            <span className="text-sm">Agrega productos desde el chat.</span>
          </li>
        ) : (
          cart.map((item) => (
            <CartItemCard
              key={`cart-item-${item.product_id}`}
              item={item}
              onRemove={removeFromCart}
              onIncrement={onIncrement}
              onDecrement={onDecrement}
            />
          ))
        )}
      </ul>
      {cart.length > 0 ? (
        <footer className="flex flex-col gap-3 border-t border-(--color-border) p-4">
          <div className="flex items-center justify-between">
            <span className="text-(--color-ink-muted)">Total</span>
            <span className="text-2xl font-bold tabular-nums text-(--color-ink)">
              {formatPrice(total)}
            </span>
          </div>
          {onPagar ? (
            <button
              type="button"
              onClick={onPagar}
              className="accion inline-flex min-h-12 items-center justify-center gap-2 rounded-(--radius-md) font-semibold text-(--color-accent-ink) hover:brightness-110"
            >
              Finalizar compra <Icon name="flecha" className="size-4.5" />
            </button>
          ) : null}
        </footer>
      ) : null}
    </aside>
  );
}

function CartItemCard({
  item,
  onRemove,
  onIncrement,
  onDecrement,
}: {
  item: CartItem;
  onRemove?: (productId: number) => void;
  onIncrement?: (productId: number) => void;
  onDecrement?: (productId: number, currentCantidad: number) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const showImage = Boolean(item.imagen_url) && !imgFailed;

  const cantidad = item.cantidad ?? 1;
  const boton =
    "inline-flex size-10 items-center justify-center rounded-(--radius-sm) text-(--color-ink) transition hover:bg-(--color-surface-raised) hover:text-(--color-accent)";

  return (
    <li className="rounded-(--radius-lg) border border-(--color-border) bg-(--color-surface-raised) p-2.5">
      <div className="flex gap-3">
        <div className="h-20 w-26 shrink-0 overflow-hidden rounded-(--radius-md)">
          {showImage ? (
            <img
              src={item.imagen_url!}
              alt={item.nombre}
              loading="lazy"
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover object-center"
            />
          ) : (
            <ProductArt categoria={item.categoria} viewBox="0 0 104 80" />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className="text-[0.8125rem] font-medium"
            style={{ color: `color-mix(in srgb, ${artePara(item.categoria).color} 60%, #fff)` }}
          >
            {item.categoria}
          </span>
          <span className="break-words font-semibold leading-snug text-(--color-ink)">
            {item.nombre}
          </span>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        {onIncrement || onDecrement ? (
          <div className="flex items-center rounded-(--radius-md) bg-(--color-canvas)">
            {onDecrement ? (
              <button
                type="button"
                data-testid="cart-decrement"
                aria-label={`Disminuir cantidad de ${item.nombre}`}
                onClick={() => onDecrement(item.product_id, item.cantidad)}
                className={boton}
              >
                <Icon name="menos" className="size-4" />
              </button>
            ) : null}
            <span
              aria-label={`Cantidad de ${item.nombre}`}
              className="min-w-6 text-center font-bold tabular-nums text-(--color-ink)"
            >
              {item.cantidad}
            </span>
            {onIncrement ? (
              <button
                type="button"
                data-testid="cart-increment"
                aria-label={`Aumentar cantidad de ${item.nombre}`}
                onClick={() => onIncrement(item.product_id)}
                className={boton}
              >
                <Icon name="mas" className="size-4" />
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="ml-auto text-right">
          <b className="block text-lg tabular-nums text-(--color-ink)">
            {formatPrice(item.precio * cantidad)}
          </b>
          {cantidad > 1 ? (
            <span className="text-[0.8125rem] text-(--color-ink-muted)">
              {formatPrice(item.precio)} cada una
            </span>
          ) : null}
        </div>
      </div>
      {onRemove ? (
        <button
          type="button"
          data-testid="cart-remove"
          onClick={() => onRemove(item.product_id)}
          className="mt-1 inline-flex min-h-9 items-center gap-1.5 rounded-(--radius-sm) px-1.5 text-sm text-(--color-ink-muted) transition hover:text-(--color-danger)"
        >
          <Icon name="basura" className="size-4" /> Quitar
        </button>
      ) : null}
    </li>
  );
}

export default CartPanel;
