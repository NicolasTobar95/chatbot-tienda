import "dotenv/config";

/**
 * La app usa por defecto una base de datos y un modelo locales, sin cuentas ni claves.
 * Solo `MODO=real` la conecta a los servicios definidos en `.env`.
 * El resto del recorrido (intención, herramientas, carrito, historial) es el mismo código.
 */
export function modoDemo(): boolean {
  return process.env.MODO !== "real";
}
