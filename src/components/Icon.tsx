/** Íconos de línea del chat (decorativos: el texto vecino da el nombre). */

const TRAZOS = {
  carrito: "M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6 M9 21h.01 M20 21h.01",
  mas: "M12 5v14 M5 12h14",
  menos: "M5 12h14",
  listo: "M20 6 9 17l-5-5",
  flecha: "M5 12h14 M13 6l6 6-6 6",
  cerrar: "M18 6 6 18 M6 6l12 12",
  basura: "M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6",
  reiniciar: "M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5",
  bot: "M12 8V4 M8 4h8 M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z M2 14h2 M20 14h2 M9 13v2 M15 13v2",
  chispa: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z M19 16v4 M17 18h4",
} as const;

export type IconName = keyof typeof TRAZOS;

export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={TRAZOS[name]} />
    </svg>
  );
}
