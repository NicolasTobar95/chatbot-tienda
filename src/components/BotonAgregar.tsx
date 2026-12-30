import { Icon } from "@/components/Icon";

/** Botón para agregar un producto. Muestra si ya está en el carrito o agotado. */
export function BotonAgregar({
  onAdd,
  enCarrito = false,
  agotado = false,
}: {
  onAdd: () => void;
  enCarrito?: boolean;
  agotado?: boolean;
}) {
  const base =
    "mt-1.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-(--radius-md) px-3 text-[0.9375rem] font-semibold transition";
  if (enCarrito) {
    return (
      <span className={`${base} border border-(--color-success)/60 text-(--color-success)`}>
        <Icon name="listo" className="size-4.5" /> En el carrito
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onAdd}
      disabled={agotado}
      className={`${base} accion text-(--color-accent-ink) hover:brightness-110 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50`}
    >
      <Icon name="mas" className="size-4.5" /> Añadir al carrito
    </button>
  );
}
