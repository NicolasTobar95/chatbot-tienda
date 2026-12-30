/**
 * Respuestas rápidas para la pregunta con que el asistente cierra su mensaje.
 *
 * Se leen de la propia pregunta: "¿Buscas para 1080p o 1440p?" ofrece "1080p"
 * y "1440p". Si las opciones no son breves, no se ofrece ninguna y la persona
 * responde escribiendo.
 */

const MAX_LARGO = 26;
const MAX_OPCIONES = 4;
const NO_SE = "No lo sé";

/** Palabras de arranque que no forman parte de la primera opción. */
const ARRANQUE =
  /^.*\b(?:para|con|entre|usa|usas|usar|prefieres|preferís|buscas|buscás|quieres|querés|necesitas|necesitás|es|sea|de|tipo)\s+/i;

export function respuestasRapidas(texto: string): string[] {
  const preguntas = texto.replace(/\*\*/g, "").match(/¿[^¿?]+\?/g);
  const ultima = preguntas?.[preguntas.length - 1];
  if (!ultima) return [];
  const cuerpo = ultima.slice(1, -1).trim();
  const partes = cuerpo.split(/\s*,\s*(?:o\s+)?|\s+[ou]\s+/i);
  if (partes.length < 2 || partes.length > MAX_OPCIONES) return [];

  const opciones = partes.map((parte, i) => {
    const limpia = (i === 0 ? parte.replace(ARRANQUE, "") : parte)
      .replace(/^(?:para|con|un|una|el|la)\s+/i, "")
      .trim();
    return limpia.charAt(0).toUpperCase() + limpia.slice(1);
  });
  const sirven = opciones.every((o) => o.length > 0 && o.length <= MAX_LARGO);
  return sirven && new Set(opciones).size === opciones.length ? [...opciones, NO_SE] : [];
}
