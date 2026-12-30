import type { Product } from "@/lib/schemas";

/** Catálogo inventado. Las marcas Nébula y Órbita no existen. */
type Fila = [nombre: string, precio: number, stock: number, rating: number, detalle: string, specs: string[]];

const FILAS: Record<string, Fila[]> = {
  "Memorias RAM": [
    ["Nébula Rayo DDR5 32 GB 6000 MHz", 129990, 24, 4.8, "La más rápida, ideal para jugar y editar video.", ["DDR5", "32 GB", "6000 MHz"]],
    ["Órbita Base DDR5 16 GB 5600 MHz", 74500, 7, 4.6, "Buena relación entre precio y velocidad.", ["DDR5", "16 GB", "5600 MHz"]],
    ["Nébula Clásica DDR4 16 GB 3200 MHz", 42990, 31, 4.5, "Para renovar un equipo que ya tienes.", ["DDR4", "16 GB", "3200 MHz"]],
    ["Órbita Base DDR4 8 GB 3200 MHz", 23990, 40, 4.3, "Lo justo para oficina y estudio.", ["DDR4", "8 GB", "3200 MHz"]],
  ],
  "Tarjetas Gráficas": [
    ["Nébula Prisma X6 8 GB", 449990, 12, 4.7, "Juega en 1440p con detalles altos.", ["8 GB", "1440p"]],
    ["Órbita Vela 5 8 GB", 289990, 9, 4.5, "Muy buena para jugar en 1080p.", ["8 GB", "1080p"]],
    ["Nébula Prisma X8 16 GB", 789990, 4, 4.9, "Para 4K, video y modelado 3D.", ["16 GB", "4K"]],
    ["Órbita Vela 3 6 GB", 189990, 18, 4.2, "Económica, para juegos livianos.", ["6 GB", "1080p"]],
  ],
  Procesadores: [
    ["Órbita Núcleo 7 de 8 núcleos", 289990, 9, 4.7, "Rápido, con margen para crecer.", ["8 núcleos", "zócalo O5", "DDR5"]],
    ["Órbita Núcleo 5 de 6 núcleos", 169990, 21, 4.6, "El equilibrio ideal para jugar.", ["6 núcleos", "zócalo O5", "DDR5"]],
    ["Nébula Chispa 9 de 16 núcleos", 519990, 3, 4.9, "Para edición, render y varias tareas a la vez.", ["16 núcleos", "zócalo O5", "DDR5"]],
    ["Nébula Chispa 3 de 4 núcleos", 94990, 26, 4.3, "Para estudiar, navegar y trabajar.", ["4 núcleos", "zócalo O5", "DDR5"]],
  ],
  "Tarjetas Madre": [
    ["Nébula Base B650", 159990, 5, 4.5, "Lista para memoria DDR5 y dos discos M.2.", ["zócalo O5", "DDR5"]],
    ["Órbita Plano A620", 94990, 14, 4.3, "Sencilla y confiable, con memoria DDR5.", ["zócalo O5", "DDR5"]],
    ["Nébula Base X870 WiFi", 279990, 6, 4.8, "Con WiFi 7 y espacio para cuatro discos.", ["zócalo O5", "DDR5", "WiFi 7"]],
  ],
  Almacenamiento: [
    ["Nébula Cometa SSD NVMe 1 TB", 79990, 33, 4.8, "Abre programas y juegos en segundos.", ["SSD", "NVMe", "1 TB"]],
    ["Nébula Cometa SSD NVMe 2 TB", 139990, 11, 4.8, "Espacio de sobra para juegos y proyectos.", ["SSD", "NVMe", "2 TB"]],
    ["Órbita Archivo HDD 4 TB", 89990, 16, 4.4, "Para guardar fotos, videos y respaldos.", ["HDD", "4 TB"]],
    ["Órbita Liviano SSD 480 GB", 34990, 28, 4.3, "La forma más barata de acelerar un equipo.", ["SSD", "SATA", "480 GB"]],
  ],
  "Fuentes de Poder": [
    ["Órbita Pulso 650 W Bronce", 64990, 19, 4.5, "Alcanza para la mayoría de los equipos.", ["650 W", "80 Plus Bronce"]],
    ["Nébula Turbina 850 W Oro", 124990, 8, 4.8, "Silenciosa y con margen para gráficas grandes.", ["850 W", "80 Plus Oro"]],
  ],
  Gabinetes: [
    ["Nébula Cristal con luces", 89990, 10, 4.6, "Vidrio templado y tres ventiladores.", ["ATX", "vidrio templado"]],
    ["Órbita Compacto", 49990, 17, 4.4, "Pequeño y fácil de ubicar en el escritorio.", ["Micro ATX"]],
  ],
  Refrigeración: [
    ["Órbita Brisa de torre", 39990, 22, 4.6, "Silencioso, para procesadores de gama media.", ["aire", "120 mm"]],
    ["Nébula Marea líquida 240 mm", 99990, 7, 4.7, "Mantiene fríos los procesadores potentes.", ["líquida", "240 mm"]],
  ],
  Accesorios: [
    ["Órbita Teclado mecánico", 54990, 15, 4.6, "Teclas firmes y luz regulable.", ["teclado", "español"]],
    ["Nébula Mouse inalámbrico", 32990, 27, 4.5, "Liviano, con batería para 70 horas.", ["mouse", "inalámbrico"]],
    ["Nébula Audífonos con micrófono", 44990, 13, 4.4, "Cómodos para jugar y para reuniones.", ["audífonos", "micrófono"]],
  ],
};

let siguiente = 41;
export const CATALOGO: Product[] = Object.entries(FILAS).flatMap(([categoria, filas]) =>
  filas.map(([nombre, precio, stock, rating, descripcion, especificaciones]) => {
    const id = siguiente++;
    return {
      id,
      sku: `DEMO-${id}`,
      nombre,
      categoria,
      marca: nombre.split(" ")[0],
      precio,
      stock,
      rating,
      descripcion,
      especificaciones,
      garantia_meses: 24,
      fecha_ingreso: "2026-01-01",
      imagen_url: null,
    };
  }),
);

const regla = (id: number, clave: string, descripcion: string) => ({
  id,
  clave,
  valor_json: { texto: descripcion },
  descripcion,
  vigente_desde: "2026-01-01",
  vigente_hasta: null,
  active: true,
});

export const REGLAS = [
  regla(1, "envio", "Los envíos tardan de 2 a 4 días hábiles y son gratis desde $100.000. Por debajo de ese monto cuestan $4.990."),
  regla(2, "garantia", "Todos los productos tienen 24 meses de garantía por fallas de fábrica."),
  regla(3, "devolucion", "Puedes cambiar o devolver un producto sin uso dentro de los 30 días."),
];

const pedido = (id: number, estado: string, lineas: Array<[number, number]>) => {
  const items = lineas.map(([product_id, qty]) => {
    const p = CATALOGO.find((x) => x.id === product_id)!;
    return { product_id, nombre: p.nombre, precio: p.precio, qty };
  });
  return {
    id,
    session_id: "demo",
    estado,
    total: items.reduce((n, i) => n + i.precio * i.qty, 0),
    items_jsonb: items,
    created_at: "2026-12-01T12:00:00Z",
  };
};

export const PEDIDOS = [
  pedido(1024, "En camino", [[41, 1], [56, 1]]),
  pedido(1025, "En preparación", [[45, 1]]),
];
