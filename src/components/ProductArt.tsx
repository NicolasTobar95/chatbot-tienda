/**
 * ProductArt — ilustración 3D de la categoría, para los productos sin foto.
 * Es un SVG con `role="img"`: anuncia que la foto no está disponible y muestra
 * de qué tipo de producto se trata.
 */

interface Art {
  archivo: string;
  color: string;
}

const ARTES: Array<[RegExp, Art]> = [
  [/gr[aá]fica|gpu/i, { archivo: "gpu", color: "#a855f7" }],
  [/procesador|cpu/i, { archivo: "cpu", color: "#f97316" }],
  [/madre|motherboard/i, { archivo: "placa", color: "#6366f1" }],
  [/ram|memoria/i, { archivo: "ram", color: "#22d3ee" }],
  [/almacen|ssd|disco/i, { archivo: "ssd", color: "#10b981" }],
  [/gabinete/i, { archivo: "gabinete", color: "#ec4899" }],
  [/fuente/i, { archivo: "fuente", color: "#f59e0b" }],
];
const OTRO: Art = { archivo: "accesorio", color: "#3b82f6" };

export function artePara(categoria: string): Art {
  return ARTES.find(([patron]) => patron.test(categoria))?.[1] ?? OTRO;
}

/** Fondo de la imagen, con el color de la categoría. */
export function fondoArte(categoria: string): { background: string } {
  return {
    background: `radial-gradient(circle at 50% 42%, ${artePara(categoria).color}80, #0c1226 78%)`,
  };
}

export function ProductArt({
  categoria,
  viewBox = "0 0 320 180",
}: {
  categoria: string;
  viewBox?: string;
}) {
  const [, , ancho, alto] = viewBox.split(" ");
  return (
    <svg
      role="img"
      aria-label="Imagen no disponible"
      viewBox={viewBox}
      xmlns="http://www.w3.org/2000/svg"
      className="h-full w-full"
      style={fondoArte(categoria)}
    >
      <image href={`/art/${artePara(categoria).archivo}.webp`} width={ancho} height={alto} />
    </svg>
  );
}
